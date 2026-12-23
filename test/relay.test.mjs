import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { createSentinelServer } from "../server/app.mjs";
import { computeTwilioSignature } from "../server/twiml.mjs";

function openWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const queue = [];
    const waiters = [];

    ws.on("message", (raw) => {
      const parsed = JSON.parse(raw.toString("utf8"));
      if (waiters.length > 0) {
        const next = waiters.shift();
        next.resolve(parsed);
      } else {
        queue.push(parsed);
      }
    });

    ws.on("open", () => {
      resolve({
        ws,
        sendJson(obj) {
          ws.send(JSON.stringify(obj));
        },
        nextMessage(timeoutMs = 5000) {
          if (queue.length > 0) return Promise.resolve(queue.shift());
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              const idx = waiters.findIndex((w) => w.resolve === wrappedResolve);
              if (idx !== -1) waiters.splice(idx, 1);
              rej(new Error(`Timed out waiting for WS message (${timeoutMs}ms)`));
            }, timeoutMs);
            const wrappedResolve = (val) => {
              clearTimeout(timer);
              res(val);
            };
            waiters.push({ resolve: wrappedResolve });
          });
        },
        drainQueue() {
          return queue.splice(0, queue.length);
        },
        async collectUntil(predicate, timeoutMs = 6000) {
          const collected = [];
          const deadline = Date.now() + timeoutMs;
          while (Date.now() < deadline) {
            const remaining = Math.max(50, deadline - Date.now());
            const msg = await this.nextMessage(remaining);
            collected.push(msg);
            if (predicate(msg, collected)) return collected;
          }
          throw new Error("Timed out in collectUntil");
        },
        close() {
          return new Promise((res) => {
            if (ws.readyState === WebSocket.CLOSED) return res();
            ws.once("close", res);
            ws.close();
          });
        },
      });
    });

    ws.on("error", reject);
  });
}

describe("OnCall Sentinel — Twilio ConversationRelay & War-Room HUD", () => {
  let app;
  let baseUrl;
  let wsBaseUrl;

  before(async () => {
    app = createSentinelServer({
      skipDotEnv: true,
      port: 0,
      host: "127.0.0.1",
      llmMode: "simulation",
      tokenStreamDelayMs: 28,
      twilioAccountSid: "",
      twilioAuthToken: "",
      twilioPhoneNumber: "",
    });
    const { port } = await app.listen(0, "127.0.0.1");
    baseUrl = `http://127.0.0.1:${port}`;
    wsBaseUrl = `ws://127.0.0.1:${port}`;
  });

  after(async () => {
    await app.close();
  });

  it("1. POST /twiml returns valid Twilio ConversationRelay TwiML XML", async () => {
    const res = await fetch(`${baseUrl}/twiml`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Forwarded-Host": "sentinel.ourano.us",
      },
      body: new URLSearchParams({
        CallSid: "CA1234567890",
        From: "+14155550199",
        To: "+18005550100",
      }),
    });

    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") || "", /text\/xml/);
    const xml = await res.text();
    assert.match(xml, /<\?xml version="1\.0" encoding="UTF-8"\?>/);
    assert.match(xml, /<Response>[\s\S]*<Connect>[\s\S]*<ConversationRelay /);
    assert.match(xml, /url="wss:\/\/sentinel\.ourano\.us\/ws\/conversation"/);
    assert.match(xml, /welcomeGreeting="[^"]+"/);
    assert.match(xml, /interruptible="true"/);
    assert.match(xml, /ttsProvider="ElevenLabs"/);
    assert.match(xml, /dtmfDetection="true"/);
  });

  it("2. POST /twiml enforces X-Twilio-Signature verification when TWILIO_AUTH_TOKEN is set", async () => {
    const authToken = "test_twilio_auth_secret_token_987654";
    const secured = createSentinelServer({
      skipDotEnv: true,
      port: 0,
      host: "127.0.0.1",
      publicHost: "sentinel.ourano.us",
      twilioAuthToken: authToken,
      llmMode: "simulation",
    });
    const { port } = await secured.listen(0, "127.0.0.1");
    const securedUrl = `http://127.0.0.1:${port}`;

    try {
      const form = { CallSid: "CA_SIG_TEST", From: "+14155550101", To: "+18005550199" };

      // Invalid / missing signature -> 403
      const badRes = await fetch(`${securedUrl}/twiml`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "X-Twilio-Signature": "forged_signature_value",
        },
        body: new URLSearchParams(form),
      });
      assert.equal(badRes.status, 403);

      // Valid HMAC-SHA1 signature -> 200
      const expectedUrl = "https://sentinel.ourano.us/twiml";
      const validSig = computeTwilioSignature(authToken, expectedUrl, form);
      const okRes = await fetch(`${securedUrl}/twiml`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "X-Forwarded-Proto": "https",
          "X-Twilio-Signature": validSig,
        },
        body: new URLSearchParams(form),
      });
      assert.equal(okRes.status, 200);
      const xml = await okRes.text();
      assert.match(xml, /<ConversationRelay /);
    } finally {
      await secured.close();
    }
  });

  it("3. WS /ws/conversation performs setup -> prompt -> streamed text tokens + last:true", async () => {
    const relay = await openWs(`${wsBaseUrl}/ws/conversation`);
    try {
      relay.sendJson({
        type: "setup",
        sessionId: "VX_TEST_01",
        callSid: "CA_TEST_01",
        from: "+14155550199",
        to: "+18005550100",
      });

      relay.sendJson({
        type: "prompt",
        voicePrompt: "Give me a quick war-room overview.",
        lang: "en-US",
        last: true,
      });

      const frames = await relay.collectUntil((msg) => msg.type === "text" && msg.last === true);
      assert.ok(frames.length >= 3, "Expected multiple streamed token chunks plus terminal frame");
      const tokenFrames = frames.filter((f) => f.type === "text");
      assert.equal(tokenFrames.at(-1).last, true);
      const fullText = tokenFrames.map((f) => f.token).join("");
      assert.match(fullText, /war-room sitrep/i);
      assert.match(fullText, /INC-/);
    } finally {
      await relay.close();
    }
  });

  it("4. Real async tools (audit_solidity_snippet & check_endpoint_health) execute and sync to /ws/hud", async () => {
    const hudClient = await openWs(`${wsBaseUrl}/ws/hud`);
    const relay = await openWs(`${wsBaseUrl}/ws/conversation`);

    try {
      const initialSnap = await hudClient.nextMessage();
      assert.equal(initialSnap.type, "snapshot");

      relay.sendJson({
        type: "setup",
        sessionId: "VX_TOOL_SYNC",
        callSid: "CA_TOOL_SYNC",
        from: "+14155550199",
        to: "+18005550100",
      });

      // 4a. Audit VaultWithdraw (static & invariant analyzer + Solidity diff patch)
      relay.sendJson({
        type: "prompt",
        voicePrompt: "Audit VaultWithdraw right now — it is draining ETH!",
      });

      const [relayAuditFrames, hudAuditEvents] = await Promise.all([
        relay.collectUntil((m) => m.type === "text" && m.last === true),
        hudClient.collectUntil((m) => m.type === "audit_ready"),
      ]);

      const auditSpoken = relayAuditFrames.map((f) => f.token).join("");
      assert.match(auditSpoken, /VaultWithdraw/i);
      assert.match(auditSpoken, /reentrancy/i);

      const auditEvent = hudAuditEvents.find((e) => e.type === "audit_ready");
      assert.ok(auditEvent, "Expected audit_ready event on /ws/hud");
      assert.equal(auditEvent.data.contractName, "VaultWithdraw.sol");
      assert.equal(auditEvent.data.overallSeverity, "CRITICAL");
      assert.ok(auditEvent.data.findings.some((f) => f.swc === "SWC-107"));
      assert.ok(auditEvent.data.findings.some((f) => f.swc === "SWC-115"));
      assert.match(auditEvent.data.patchDiff, /nonReentrant/);
      assert.match(auditEvent.data.patchDiff, /msg\.sender/);

      // 4b. Real live HTTP probe against our own running /health endpoint
      hudClient.drainQueue();
      relay.sendJson({
        type: "prompt",
        voicePrompt: `Check endpoint health on ${baseUrl}/health`,
      });

      const [relayProbeFrames, hudProbeEvents] = await Promise.all([
        relay.collectUntil((m) => m.type === "text" && m.last === true),
        hudClient.collectUntil((m) => m.type === "probe_ready"),
      ]);

      const probeSpoken = relayProbeFrames.map((f) => f.token).join("");
      assert.match(probeSpoken, /HTTP 200/i);

      const probeEvent = hudProbeEvents.find((e) => e.type === "probe_ready");
      assert.ok(probeEvent, "Expected probe_ready event on /ws/hud");
      assert.equal(probeEvent.data.statusCode, 200);
      assert.equal(probeEvent.data.ok, true);
      assert.equal(typeof probeEvent.data.latencyMs, "number");
      assert.equal(probeEvent.data.bodyHealthStatus, "ok");
    } finally {
      await relay.close();
      await hudClient.close();
    }
  });

  it("5. True mid-stream barge-in interrupt aborts stale stream cleanly and processes next utterance", async () => {
    const hudClient = await openWs(`${wsBaseUrl}/ws/hud`);
    const relay = await openWs(`${wsBaseUrl}/ws/conversation`);

    try {
      await hudClient.nextMessage(); // snapshot

      relay.sendJson({
        type: "setup",
        sessionId: "VX_BARGE_TEST",
        callSid: "CA_BARGE_TEST",
        from: "+14155550199",
      });

      // Trigger a multi-chunk voice explanation
      relay.sendJson({
        type: "prompt",
        voicePrompt: "Hello Sentinel, what can you help us with during an outage?",
      });

      // Wait for first two streaming text tokens (confirming mid-stream active speech)
      const firstToken = await relay.nextMessage();
      const secondToken = await relay.nextMessage();
      assert.equal(firstToken.type, "text");
      assert.equal(firstToken.last, false);
      assert.equal(secondToken.type, "text");
      assert.equal(secondToken.last, false);

      const spokenSoFar = firstToken.token + secondToken.token;

      // Immediately barge in mid-sentence!
      relay.sendJson({
        type: "interrupt",
        utteranceUntilInterrupt: spokenSoFar.trim(),
        durationUntilInterruptMs: 180,
      });

      const hudBargeEvents = await hudClient.collectUntil((m) => m.type === "barge_in");
      const bargeEvent = hudBargeEvents.find((e) => e.type === "barge_in");
      assert.ok(bargeEvent, "HUD should receive barge_in event");
      assert.ok(bargeEvent.activeCall.bargeInCount >= 1);

      // Pause briefly to verify NO stale tokens leak from the aborted turn
      await new Promise((r) => setTimeout(r, 140));
      const leaked = relay.drainQueue().filter((f) => f.type === "text");
      assert.equal(
        leaked.length,
        0,
        `Expected 0 stale tokens after barge-in interrupt, got ${leaked.length}`
      );

      // Now send interrupting pivot command and ensure clean completion
      relay.sendJson({
        type: "prompt",
        voicePrompt: "Skip that — escalate to SEV-1 and draft the incident postmortem!",
      });

      const [pivotFrames, postmortemEvents] = await Promise.all([
        relay.collectUntil((m) => m.type === "text" && m.last === true),
        hudClient.collectUntil((m) => m.type === "postmortem_ready"),
      ]);

      const pivotText = pivotFrames.map((f) => f.token).join("");
      assert.match(pivotText, /SEV-1/i);
      assert.match(pivotText, /postmortem/i);

      const pm = postmortemEvents.find((e) => e.type === "postmortem_ready");
      assert.ok(pm.data.githubIssueMarkdown.includes("SEV-1"));
      assert.ok(pm.data.pagerDutySummary.includes("SEV-1"));
    } finally {
      await relay.close();
      await hudClient.close();
    }
  });

  it("6. DTMF keypresses handle SEV-1 escalation (1), remediation diff (2), postmortem (3), and call end (0)", async () => {
    const relay = await openWs(`${wsBaseUrl}/ws/conversation`);
    try {
      relay.sendJson({
        type: "setup",
        sessionId: "VX_DTMF_TEST",
        callSid: "CA_DTMF_TEST",
      });

      // DTMF 1 -> Confirm SEV-1 escalation
      relay.sendJson({ type: "dtmf", digit: "1" });
      const d1Frames = await relay.collectUntil((m) => m.type === "text" && m.last === true);
      assert.match(d1Frames.map((f) => f.token).join(""), /SEV-1/i);

      // DTMF 2 -> Read Solidity remediation diff
      relay.sendJson({ type: "dtmf", digit: "2" });
      const d2Frames = await relay.collectUntil((m) => m.type === "text" && m.last === true);
      const d2Text = d2Frames.map((f) => f.token).join("");
      assert.match(d2Text, /remediation|ReentrancyGuard|nonReentrant/i);

      // DTMF 3 -> Draft incident postmortem
      relay.sendJson({ type: "dtmf", digit: "3" });
      const d3Frames = await relay.collectUntil((m) => m.type === "text" && m.last === true);
      assert.match(d3Frames.map((f) => f.token).join(""), /postmortem/i);

      // DTMF 0 -> Graceful sign-off (last:true text BEFORE Twilio ConversationRelay `end` frame)
      relay.sendJson({ type: "dtmf", digit: "0" });
      const d0Frames = await relay.collectUntil((m) => m.type === "end");
      const lastTextIdx = d0Frames.findIndex((f) => f.type === "text" && f.last === true);
      const endIdx = d0Frames.findIndex((f) => f.type === "end");
      assert.ok(lastTextIdx !== -1 && endIdx > lastTextIdx, "Final text frame must precede end frame");
      const endFrame = d0Frames[endIdx];
      const handoff = JSON.parse(endFrame.handoffData);
      assert.equal(handoff.reason, "caller_dtmf_end");
      assert.equal(handoff.severity, "SEV-1");
    } finally {
      await relay.close();
    }
  });

  it("7. POST /api/call reports sandbox mode gracefully without credentials and validates E.164", async () => {
    const validRes = await fetch(`${baseUrl}/api/call`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to: "+14155550199" }),
    });
    assert.equal(validRes.status, 200);
    const validBody = await validRes.json();
    assert.equal(validBody.ok, true);
    assert.equal(validBody.mode, "sandbox");
    assert.equal(validBody.dispatched, false);
    assert.match(validBody.callSid, /^CA_SANDBOX_/);

    const invalidRes = await fetch(`${baseUrl}/api/call`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to: "not-a-phone" }),
    });
    assert.equal(invalidRes.status, 400);
    const invalidBody = await invalidRes.json();
    assert.equal(invalidBody.ok, false);
  });

  it("8. Audits BridgeRelayer, PriceOracleRouter, and custom inline Solidity snippets accurately", async () => {
    const { auditSoliditySnippet } = await import("../server/tools.mjs");

    const bridge = await auditSoliditySnippet("BridgeRelayer");
    assert.equal(bridge.contractName, "BridgeRelayer.sol");
    assert.ok(bridge.findings.some((f) => f.swc === "SWC-121"), "Expected signature replay finding");
    assert.ok(bridge.findings.some((f) => f.swc === "SWC-112"), "Expected delegatecall finding");

    const oracle = await auditSoliditySnippet("PriceOracleRouter");
    assert.equal(oracle.contractName, "PriceOracleRouter.sol");
    assert.ok(oracle.findings.some((f) => f.swc === "DEFI-ORACLE-01"), "Expected spot-oracle finding");
    assert.ok(oracle.findings.some((f) => f.swc === "SWC-105"), "Expected missing access control finding");
    assert.ok(oracle.findings.some((f) => f.swc === "SWC-101"), "Expected pre-0.8 overflow finding");

    const custom = await auditSoliditySnippet(
      `pragma solidity ^0.8.20;
      contract FlashVault {
        mapping(address => uint256) balances;
        function drain(uint256 x) external {
          (bool ok,) = msg.sender.call{value: x}("");
          require(ok);
          balances[msg.sender] -= x;
        }
      }`
    );
    assert.equal(custom.contractName, "FlashVault.sol");
    assert.ok(custom.findings.some((f) => f.swc === "SWC-107"));
  });
});
