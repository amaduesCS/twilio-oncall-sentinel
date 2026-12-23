import crypto from "node:crypto";

export function escapeXml(value = "") {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Generates official Twilio ConversationRelay TwiML XML.
 * @see https://www.twilio.com/docs/voice/twiml/connect/conversationrelay
 */
export function buildConversationRelayTwiml({
  wsUrl,
  welcomeGreeting,
  ttsProvider = "ElevenLabs",
  ttsVoice = "",
  transcriptionProvider = "Deepgram",
  speechModel = "nova-2-general",
  interruptible = "true",
  dtmfDetection = "true",
  customParameters = null,
}) {
  const attrs = [
    `url="${escapeXml(wsUrl)}"`,
    `welcomeGreeting="${escapeXml(welcomeGreeting)}"`,
    `interruptible="${escapeXml(interruptible)}"`,
    `ttsProvider="${escapeXml(ttsProvider)}"`,
  ];

  if (ttsVoice) {
    attrs.push(`voice="${escapeXml(ttsVoice)}"`);
  }
  if (transcriptionProvider) {
    attrs.push(`transcriptionProvider="${escapeXml(transcriptionProvider)}"`);
  }
  if (speechModel) {
    attrs.push(`speechModel="${escapeXml(speechModel)}"`);
  }
  attrs.push(`dtmfDetection="${escapeXml(dtmfDetection)}"`);

  const paramEntries = customParameters ? Object.entries(customParameters) : [];
  if (paramEntries.length === 0) {
    return `<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Connect>\n    <ConversationRelay ${attrs.join(" ")} />\n  </Connect>\n</Response>`;
  }

  const paramsXml = paramEntries
    .map(
      ([name, value]) =>
        `      <Parameter name="${escapeXml(name)}" value="${escapeXml(value)}" />`
    )
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Connect>\n    <ConversationRelay ${attrs.join(" ")}>\n${paramsXml}\n    </ConversationRelay>\n  </Connect>\n</Response>`;
}

/**
 * Computes the official Twilio webhook X-Twilio-Signature (HMAC-SHA1 + base64).
 * Algorithm: URL + sorted(params.keys).map(k => k + params[k]).join("")
 */
export function computeTwilioSignature(authToken, url, params = {}) {
  let payload = String(url);
  if (params && typeof params === "object") {
    const sortedKeys = Object.keys(params).sort();
    for (const key of sortedKeys) {
      const value = params[key];
      if (Array.isArray(value)) {
        for (const item of value) {
          payload += key + String(item);
        }
      } else if (value !== undefined && value !== null) {
        payload += key + String(value);
      }
    }
  }
  return crypto
    .createHmac("sha1", authToken)
    .update(Buffer.from(payload, "utf8"))
    .digest("base64");
}

/**
 * Constant-time Twilio webhook signature verification.
 */
export function verifyTwilioSignature({ authToken, signature, url, params = {} }) {
  if (!authToken) {
    return { valid: true, skipped: true, reason: "TWILIO_AUTH_TOKEN not set" };
  }
  if (!signature || typeof signature !== "string") {
    return { valid: false, skipped: false, reason: "Missing X-Twilio-Signature header" };
  }
  const expected = computeTwilioSignature(authToken, url, params);
  const sigBuf = Buffer.from(signature.trim(), "utf8");
  const expBuf = Buffer.from(expected, "utf8");
  if (sigBuf.length !== expBuf.length) {
    return { valid: false, skipped: false, reason: "Signature mismatch" };
  }
  const valid = crypto.timingSafeEqual(sigBuf, expBuf);
  return {
    valid,
    skipped: false,
    reason: valid ? "Verified" : "Signature mismatch",
  };
}

/**
 * Resolves an optional reverse-proxy mount prefix (e.g. "/oncall").
 */
export function resolveBasePath(req, config) {
  const hdr =
    typeof req.headers["x-forwarded-prefix"] === "string"
      ? req.headers["x-forwarded-prefix"].split(",")[0].trim()
      : "";
  const raw = hdr || config.basePath || "";
  if (!raw || raw === "/") return "";
  const cleaned = "/" + raw.replace(/^\/+|\/+$/g, "");
  return /^\/[a-zA-Z0-9/_-]+$/.test(cleaned) ? cleaned : "";
}

/**
 * Resolves the public WebSocket URL for Twilio ConversationRelay based on
 * PUBLIC_WS_HOST, PUBLIC_HOST, or proxy headers (X-Forwarded-Host / Host / X-Forwarded-Prefix).
 */
export function resolveWebSocketUrl(req, config) {
  const isMcpProxy = req.headers["x-oncall-proxy"] === "mcp";
  if (isMcpProxy && config.publicWsHost) {
    return `wss://${config.publicWsHost}/ws/conversation`;
  }
  const basePath = resolveBasePath(req, config);
  const rawHost =
    config.publicHost ||
    (typeof req.headers["x-forwarded-host"] === "string"
      ? req.headers["x-forwarded-host"].split(",")[0].trim()
      : "") ||
    req.headers.host ||
    `localhost:${config.port}`;
  return `wss://${rawHost}${basePath}/ws/conversation`;
}

/**
 * Resolves the exact external request URL used by Twilio when signing webhooks.
 */
export function resolveExternalRequestUrl(req, config) {
  const protoHeader =
    typeof req.headers["x-forwarded-proto"] === "string"
      ? req.headers["x-forwarded-proto"].split(",")[0].trim()
      : "";
  const host =
    config.publicHost ||
    (typeof req.headers["x-forwarded-host"] === "string"
      ? req.headers["x-forwarded-host"].split(",")[0].trim()
      : "") ||
    req.headers.host ||
    `localhost:${config.port}`;
  const proto = protoHeader || (config.publicHost ? "https" : "http");
  const basePath = resolveBasePath(req, config);
  const reqPath = req.url || "/";
  if (req.headers["x-oncall-proxy"] === "mcp") {
    return `${proto}://${host}/mcp?app=oncall&p=${encodeURIComponent(reqPath)}`;
  }
  const fullPath = basePath && !reqPath.startsWith(basePath) ? `${basePath}${reqPath}` : reqPath;
  return `${proto}://${host}${fullPath}`;
}

/**
 * Triggers an outbound Twilio Voice call via REST API when configured,
 * or returns a clear sandbox response when Twilio credentials are unset.
 */
export async function triggerOutboundCall({ config, to, twimlUrl }) {
  const cleanedTo = String(to || "").trim();
  if (!cleanedTo) {
    return {
      ok: false,
      statusCode: 400,
      mode: config.twilioConfigured ? "live" : "sandbox",
      error: "Phone number (`to`) is required in E.164 format, e.g. +14155550199.",
    };
  }

  if (!/^\+[1-9]\d{6,14}$/.test(cleanedTo)) {
    return {
      ok: false,
      statusCode: 400,
      mode: config.twilioConfigured ? "live" : "sandbox",
      error: "Invalid E.164 phone number format. Expected + followed by 7-15 digits (e.g. +14155550199).",
    };
  }

  if (!config.twilioConfigured) {
    const simulatedCallSid = `CA_SANDBOX_${crypto.randomBytes(6).toString("hex").toUpperCase()}`;
    return {
      ok: true,
      statusCode: 200,
      mode: "sandbox",
      dispatched: false,
      callSid: simulatedCallSid,
      to: cleanedTo,
      from: "+15005550006",
      twimlUrl,
      message:
        "Sandbox mode active: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_PHONE_NUMBER are not set. Use the Browser ConversationRelay Simulator right here, or configure a Voice-only US Twilio number in .env to place real PSTN calls.",
    };
  }

  const endpoint = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(
    config.twilioAccountSid
  )}/Calls.json`;

  const body = new URLSearchParams({
    To: cleanedTo,
    From: config.twilioPhoneNumber,
    Url: twimlUrl,
    Method: "POST",
  });

  const authHeader = Buffer.from(
    `${config.twilioAccountSid}:${config.twilioAuthToken}`,
    "utf8"
  ).toString("base64");

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Basic ${authHeader}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: body.toString(),
      signal: AbortSignal.timeout(10_000),
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      return {
        ok: false,
        statusCode: response.status,
        mode: "live",
        dispatched: false,
        error: data.message || `Twilio API error (${response.status})`,
        twilioCode: data.code || null,
      };
    }

    return {
      ok: true,
      statusCode: 201,
      mode: "live",
      dispatched: true,
      callSid: data.sid,
      status: data.status,
      to: data.to,
      from: data.from,
      twimlUrl,
      message: `Outbound Twilio Voice call queued (${data.sid}).`,
    };
  } catch (err) {
    return {
      ok: false,
      statusCode: 502,
      mode: "live",
      dispatched: false,
      error: `Failed reaching Twilio REST API: ${err.message}`,
    };
  }
}
