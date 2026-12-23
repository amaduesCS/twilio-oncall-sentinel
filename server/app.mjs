import { EventEmitter } from "node:events";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { loadConfig } from "./config.mjs";
import { listContractTargets } from "./contracts.mjs";
import { WarRoomHud } from "./hud.mjs";
import { attachConversationRelay } from "./relay.mjs";
import {
  buildConversationRelayTwiml,
  resolveBasePath,
  resolveExternalRequestUrl,
  resolveWebSocketUrl,
  triggerOutboundCall,
  verifyTwilioSignature,
} from "./twiml.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, "../public");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function readBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

function stripRoutePrefix(rawPathname, config) {
  const prefixes = [];
  if (config.basePath) prefixes.push(config.basePath);
  if (!prefixes.includes("/oncall")) prefixes.push("/oncall");
  for (const prefix of prefixes) {
    if (rawPathname === prefix) return "/";
    if (rawPathname.startsWith(`${prefix}/`)) {
      return rawPathname.slice(prefix.length) || "/";
    }
  }
  return rawPathname;
}

function serveStatic(req, res, pathname, config) {
  const safePath = pathname === "/" ? "/index.html" : pathname;
  const resolved = path.resolve(PUBLIC_DIR, `.${safePath}`);
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  fs.readFile(resolved, (err, content) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    let payload = content;
    if (safePath === "/index.html" && req.headers["x-oncall-proxy"] === "mcp") {
      let html = content.toString("utf8");
      html = html
        .replace('href="./styles.css"', 'href="/mcp?app=oncall&amp;p=/styles.css"')
        .replace('src="./app.js"', 'src="/mcp?app=oncall&amp;p=/app.js"');
      if (config.publicWsHost) {
        const wsMeta = `<meta name="oncall-ws-base" content="wss://${config.publicWsHost}" />`;
        html = html.replace("</head>", `    ${wsMeta}\n  </head>`);
      }
      payload = Buffer.from(html, "utf8");
    }
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(payload);
  });
}

export function createSentinelServer(configOverrides = {}) {
  const config = loadConfig(configOverrides);
  const hud = new WarRoomHud(config);
  const startedAt = Date.now();
  let activeConversationClients = 0;

  const wssConversation = new WebSocketServer({ noServer: true });
  const wssHud = new WebSocketServer({ noServer: true });

  // Lightweight virtual WebSocket bridge for HTTP-only reverse proxies (e.g. ourano.us/mcp?app=oncall)
  let httpSimSocket = null;
  function getOrCreateHttpSimSocket() {
    if (httpSimSocket && httpSimSocket.readyState === 1) return httpSimSocket;
    const sock = new EventEmitter();
    sock.readyState = 1;
    sock.outboundFrames = [];
    sock.send = (raw) => {
      try {
        sock.outboundFrames.push(JSON.parse(raw));
        if (sock.outboundFrames.length > 100) sock.outboundFrames.shift();
      } catch {}
    };
    sock.close = () => {
      if (sock.readyState !== 1) return;
      sock.readyState = 3;
      activeConversationClients = Math.max(0, activeConversationClients - 1);
      sock.emit("close");
    };
    activeConversationClients += 1;
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : config.port;
    const defaultHealthUrl = `http://127.0.0.1:${port}/health`;
    attachConversationRelay(sock, { config, hud, defaultHealthUrl });
    httpSimSocket = sock;
    return sock;
  }

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    if (reqUrl.pathname === "/oncall" && (req.method === "GET" || req.method === "HEAD")) {
      res.writeHead(301, { Location: "/oncall/" });
      res.end();
      return;
    }
    const pathname = stripRoutePrefix(reqUrl.pathname, config);

    // 1. Live Health Check Endpoint (also ideal self-probe target)
    if (pathname === "/health" && req.method === "GET") {
      return sendJson(res, 200, {
        status: "ok",
        service: "oncall-sentinel",
        uptimeSec: Math.round((Date.now() - startedAt) / 1000),
        llmMode: config.llmMode,
        twilioConfigured: config.twilioConfigured,
        activeCalls: activeConversationClients,
        hudClients: hud.clients.size,
      });
    }

    // 2. Official Twilio ConversationRelay TwiML Webhook
    if (pathname === "/twiml" && (req.method === "POST" || req.method === "GET")) {
      let formParams = {};
      if (req.method === "POST") {
        const rawBody = await readBody(req).catch(() => "");
        const contentType = req.headers["content-type"] || "";
        if (contentType.includes("application/json")) {
          try {
            formParams = JSON.parse(rawBody || "{}");
          } catch {
            formParams = {};
          }
        } else {
          const parsed = new URLSearchParams(rawBody);
          for (const [k, v] of parsed.entries()) {
            formParams[k] = v;
          }
        }

        // Enforce Twilio X-Twilio-Signature verification whenever TWILIO_AUTH_TOKEN is configured
        if (config.twilioAuthToken && !config.twilioSkipSignatureCheck) {
          const signature = req.headers["x-twilio-signature"];
          const fullUrl = resolveExternalRequestUrl(req, config);
          const check = verifyTwilioSignature({
            authToken: config.twilioAuthToken,
            signature,
            url: fullUrl,
            params: formParams,
          });
          if (!check.valid) {
            res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
            res.end(`Forbidden: ${check.reason}`);
            return;
          }
        }
      }

      const wsUrl = resolveWebSocketUrl(req, config);
      const xml = buildConversationRelayTwiml({
        wsUrl,
        welcomeGreeting: config.welcomeGreeting,
        ttsProvider: config.ttsProvider,
        ttsVoice: config.ttsVoice,
        transcriptionProvider: config.transcriptionProvider,
        speechModel: config.speechModel,
        interruptible: "true",
        dtmfDetection: "true",
      });

      res.writeHead(200, {
        "Content-Type": "text/xml; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(xml);
      return;
    }

    // 3. War-Room State & Contract Registry APIs
    if (pathname === "/api/state" && req.method === "GET") {
      return sendJson(res, 200, hud.getSnapshot());
    }

    if (pathname === "/api/contracts" && req.method === "GET") {
      return sendJson(res, 200, { contracts: listContractTargets() });
    }

    if (pathname === "/api/reset" && req.method === "POST") {
      if (httpSimSocket) {
        httpSimSocket.close();
        httpSimSocket = null;
      }
      return sendJson(res, 200, { ok: true, state: hud.reset() });
    }

    // 3b. HTTP ConversationRelay Bridge (for proxies without WS Upgrade)
    if (pathname === "/api/sim/frame" && req.method === "POST") {
      const rawBody = await readBody(req).catch(() => "{}");
      let frame = {};
      try {
        frame = JSON.parse(rawBody || "{}");
      } catch {
        return sendJson(res, 400, { ok: false, error: "Invalid JSON frame" });
      }
      if (frame.type === "disconnect") {
        if (httpSimSocket) {
          httpSimSocket.close();
          httpSimSocket = null;
        }
        return sendJson(res, 200, { ok: true, state: hud.getSnapshot() });
      }
      const sock = getOrCreateHttpSimSocket();
      sock.emit("message", Buffer.from(JSON.stringify(frame), "utf8"));
      return sendJson(res, 200, { ok: true, state: hud.getSnapshot() });
    }

    // 4. Outbound Twilio Voice Call Trigger
    if (pathname === "/api/call" && req.method === "POST") {
      const rawBody = await readBody(req).catch(() => "{}");
      let payload = {};
      try {
        payload = JSON.parse(rawBody || "{}");
      } catch {
        return sendJson(res, 400, { ok: false, error: "Invalid JSON payload" });
      }

      const proto =
        (typeof req.headers["x-forwarded-proto"] === "string"
          ? req.headers["x-forwarded-proto"].split(",")[0].trim()
          : "") || (config.publicHost ? "https" : "http");
      const host =
        config.publicHost ||
        (typeof req.headers["x-forwarded-host"] === "string"
          ? req.headers["x-forwarded-host"].split(",")[0].trim()
          : "") ||
        req.headers.host ||
        `localhost:${config.port}`;
      const basePath = resolveBasePath(req, config);
      const twimlUrl =
        req.headers["x-oncall-proxy"] === "mcp"
          ? `${proto}://${host}/mcp?app=oncall&p=/twiml`
          : `${proto}://${host}${basePath}/twiml`;

      const result = await triggerOutboundCall({
        config,
        to: payload.to,
        twimlUrl,
      });

      if (result.ok) {
        hud.addTimeline(
          result.mode === "live"
            ? `Outbound Twilio call placed to ${result.to} (${result.callSid})`
            : `Sandbox outbound dial simulated for ${result.to} (${result.callSid})`
        );
        hud.broadcast({ type: "incident_update", data: hud.state.incident });
      }

      return sendJson(res, result.statusCode || 200, result);
    }

    // 5. Static Web HUD Assets
    if (req.method === "GET" || req.method === "HEAD") {
      return serveStatic(req, res, pathname, config);
    }

    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
  });

  // WebSocket Upgrade Routing: /ws/conversation (Twilio ConversationRelay) & /ws/hud (Web HUD)
  server.on("upgrade", (req, socket, head) => {
    const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const wsPathname = stripRoutePrefix(reqUrl.pathname, config);
    if (wsPathname === "/ws/conversation") {
      wssConversation.handleUpgrade(req, socket, head, (ws) => {
        wssConversation.emit("connection", ws, req);
      });
    } else if (wsPathname === "/ws/hud") {
      wssHud.handleUpgrade(req, socket, head, (ws) => {
        wssHud.emit("connection", ws, req);
      });
    } else {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      socket.destroy();
    }
  });

  wssConversation.on("connection", (ws) => {
    activeConversationClients += 1;
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : config.port;
    const defaultHealthUrl = `http://127.0.0.1:${port}/health`;
    attachConversationRelay(ws, { config, hud, defaultHealthUrl });
    ws.on("close", () => {
      activeConversationClients = Math.max(0, activeConversationClients - 1);
    });
  });

  wssHud.on("connection", (ws) => {
    hud.addClient(ws);
  });

  function listen(port = config.port, host = config.host) {
    return new Promise((resolve) => {
      server.listen(port, host, () => {
        const address = server.address();
        resolve({
          port: typeof address === "object" && address ? address.port : port,
          host,
        });
      });
    });
  }

  function close() {
    return new Promise((resolve) => {
      for (const ws of wssConversation.clients) ws.terminate();
      for (const ws of wssHud.clients) ws.terminate();
      wssConversation.close(() => {
        wssHud.close(() => {
          server.close(() => resolve());
        });
      });
    });
  }

  return {
    server,
    wssConversation,
    wssHud,
    hud,
    config,
    listen,
    close,
  };
}
