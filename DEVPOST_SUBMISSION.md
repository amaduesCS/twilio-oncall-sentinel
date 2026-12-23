# Devpost Submission Packet — OnCall Sentinel (Track 1: The Voice AI Agent)

> **Event:** Twilio Voice AI Hackathon (`$30,000 USD` Cash · Deadline: Jan 25, 2027)
> **Track:** Track 1 — The Voice AI Agent
> **Status:** 100% Submission-Ready (Live HTTPS Deployment · 8/8 Tests Passing · Narrated `< 2.5 min` Demo Video)

---

## Quick Paste Metadata

- **Project Name:** `OnCall Sentinel — Real-Time Voice Incident & Smart-Contract War-Room Hotline`
- **Tagline (Elevator Pitch, ≤ 200 chars):**
  `Real-time Twilio ConversationRelay voice incident commander with 0-leak mid-sentence barge-in, live async Solidity audits & HTTP probes, DTMF shortcuts, and a synchronized War-Room HUD.`
- **Live Interactive Demo URL:** `https://ourano.us/mcp?app=oncall`
  - **Health Check:** `GET https://ourano.us/mcp?app=oncall&p=/health`
  - **Official Twilio TwiML Webhook:** `POST https://ourano.us/mcp?app=oncall&p=/twiml`
- **Public Open-Source GitHub Repository (MIT):** `https://github.com/Shah-Limon/twilio-oncall-sentinel`
- **Demo Video File (Upload to YouTube / Vimeo / Loom & paste link on Devpost):** `dist/oncall-sentinel-demo.mp4` (`1280×720`, 30fps H.264 + 48kHz stereo AAC, live call shown within first 10 seconds!)
- **Built With:**
  `twilio-voice`, `twilio-conversationrelay`, `elevenlabs`, `deepgram`, `node.js`, `websockets`, `javascript`, `html5`, `css3`, `solidity`, `canvas`, `http`

---

## Story (Ready to Paste into Devpost Markdown Editor)

### Inspiration

At 3:00 AM during a SEV-1 API outage or an active smart-contract vault drain, on-call engineers should not be typing paragraphs into a chat box while jumping across five browser tabs. Voice is the fastest human interface during high-stress triage — **if and only if** the voice agent feels genuinely real-time: zero dead air while running diagnostics, instant mid-sentence interruption when an engineer redirects priorities, and structured technical artifacts (diffs, latency tables, postmortems) appearing side-by-side in a synchronized War-Room HUD. We built **OnCall Sentinel** on **Twilio ConversationRelay** to deliver a production-grade voice incident commander that anyone can call from a PSTN phone or test live in a browser in under 10 seconds.

### What it does

**OnCall Sentinel** pairs an official **Twilio ConversationRelay** bidirectional voice server (`POST /twiml` + `WS /ws/conversation`) with a live **War-Room Web HUD** (`WS /ws/hud` + HTTP bridge fallback):

1. **Live Voice Triage & Zero-Dead-Air Async Tools** — When a caller asks Sentinel to inspect a contract or service, Sentinel streams an immediate verbal acknowledgment *before* awaiting diagnostics, then synthesizes concise spoken findings while rich visual cards populate on the HUD:
   - **`audit_solidity_snippet(target)`**: Runs static & invariant security analysis across built-in targets (`VaultWithdraw`, `BridgeRelayer`, `PriceOracleRouter`) or inline Solidity snippets — catching `SWC-107` reentrancy / CEI violations, `SWC-115` `tx.origin` phishing, `SWC-104` unchecked external calls, `SWC-112` arbitrary `delegatecall`, `SWC-121` signature replay, `DEFI-ORACLE-01` spot-oracle manipulation, `SWC-105` missing access control, and `SWC-101` pre-0.8 overflow — and generates a concrete **unified Solidity remediation patch diff**.
   - **`check_endpoint_health(url)`**: Executes a real live HTTP/HTTPS probe measuring status code, round-trip latency (`ms`), TLS posture, and security headers (`HSTS`, `X-Content-Type-Options`, `Cache-Control`).
   - **`escalate_status(severity, reason)`**: Drives real-time war-room severity transitions (`SEV-1` / `SEV-2` / `SEV-3` / `MITIGATED` / `RESOLVED`).
   - **`draft_incident_postmortem(incidentId)`**: Synthesizes a UTC timeline, root cause, PagerDuty 1-liner, and ready-to-paste GitHub Issue markdown.
2. **True Mid-Sentence Barge-In (`interrupt`) with Zero Stale Token Leakage** — Cutting Sentinel off mid-sentence immediately aborts its active `AbortController` stream so zero leftover tokens leak onto the wire, grounds follow-up context to Twilio's `utteranceUntilInterrupt`, flashes a crimson **`BARGE-IN CUT — STREAM ABORTED CLEANLY`** badge on the HUD, and preserves any in-flight async background tools.
3. **Native DTMF Touch-Tone War-Room Shortcuts (`dtmfDetection="true"`)** — Press **`1`** to confirm `SEV-1` escalation, **`2`** to hear the Solidity remediation patch, **`3`** to draft the postmortem, **`4`** to run an endpoint health probe, or **`0`** for a graceful ConversationRelay `end` handoff.
4. **Live Twilio Wire-Tap & Zero-Key Browser Simulator** — Judges can open `https://ourano.us/mcp?app=oncall`, click **Connect Voice Call**, run real diagnostics, trigger mid-sentence barge-in cuts, and inspect every raw ConversationRelay JSON frame (`setup`, `prompt`, `interrupt`, `dtmf`, `text`, `end`) in the **Twilio Wire-Tap** tab with zero API keys required.

### How we built it

- **Official Twilio ConversationRelay Backend (`server/twiml.mjs`, `server/relay.mjs`)**: Generates spec-compliant `<Response><Connect><ConversationRelay ... interruptible="true" ttsProvider="ElevenLabs" transcriptionProvider="Deepgram" dtmfDetection="true" /></Connect></Response>` XML and enforces constant-time HMAC-SHA1 `X-Twilio-Signature` validation whenever `TWILIO_AUTH_TOKEN` is configured.
- **Deterministic Barge-In Guard (`server/relay.mjs`)**: Every outbound TTS token stream runs under a dedicated `AbortController` paired with a monotonic turn generation counter. Receiving `{ type: "interrupt" }` cancels the controller immediately before the next token chunk can emit, guaranteeing 0 leaked tokens while letting detached Promises in `server/tools.mjs` finish cleanly.
- **Flexible LLM Router + Zero-Key Simulation Mode (`server/llm.mjs`)**: Streams SSE completions from OpenAI (`OPENAI_API_KEY`), OpenRouter (`OPENROUTER_API_KEY`), or any local OpenAI-compatible server (`LLM_BASE_URL`), and seamlessly boots in deterministic zero-key simulation mode when no API key is configured — using the exact same ConversationRelay WebSocket frames and real async diagnostic tools.
- **Dual-Transport War-Room HUD (`public/index.html`, `public/app.js`, `server/hud.mjs`)**: Uses native dual WebSockets (`/ws/conversation` + `/ws/hud`) when hosted directly over WSS, plus a lightweight virtual-socket HTTP bridge (`POST /api/sim/frame` + `GET /api/state`) so the interactive HUD works seamlessly even behind HTTP-only HTTPS reverse proxies like `https://ourano.us/mcp?app=oncall`.
- **Zero-Dependency Node Test Suite (`test/relay.test.mjs`)**: Uses Node's built-in `node:test` runner and real WebSocket clients to verify all 8 end-to-end protocol, security, barge-in, tool, and DTMF invariants.

### Challenges we ran into

- **Preventing Stale Token Races During Barge-In**: Even after calling `AbortController.abort()`, an already-scheduled microtask or stream chunk can accidentally emit a trailing `{ type: "text", last: true }` frame onto Twilio's socket, confusing TTS state. Adding a monotonic `turnGeneration` check right before every `ws.send()` completely eliminated stale token leaks (verified deterministically in Test #5).
- **Keeping Long-Running Diagnostics Alive Across Interruptions**: Naive agent loops couple tool execution to the LLM response abort signal, killing an active HTTP probe or contract audit when the caller says "Hold on, escalate to SEV-1 first." Decoupling tool Promises from the speech `AbortController` let callers interrupt spoken chatter without losing diagnostic work.
- **Seamless Live HTTPS Hosting Behind a Shared Proxy**: Exposing an interactive browser ConversationRelay simulator behind an HTTP-only reverse proxy required building a virtual `EventEmitter` WebSocket bridge (`POST /api/sim/frame`) that feeds the exact same `attachConversationRelay()` engine without duplicating a single line of protocol logic.

### Accomplishments that we're proud of

- **8/8 Automated End-to-End Tests Passing (`0` Failures)** covering TwiML XML, constant-time HMAC-SHA1 `X-Twilio-Signature` enforcement, streaming token delivery, live HTTP health probing, Solidity SWC analysis & diff generation, deterministic 0-leak barge-in interrupts, DTMF `1/2/3/4/0` shortcuts, and E.164 outbound dial validation.
- **Sub-10-Second Judge Evaluation**: Anyone can visit `https://ourano.us/mcp?app=oncall`, click **Connect Voice Call**, run a real smart-contract audit, fire a mid-sentence barge-in cut, and inspect raw Twilio ConversationRelay JSON frames immediately.
- **True Voice-First Ergonomics**: Concise spoken updates paired with copyable unified Solidity diffs, security-header tables, and ready-to-paste GitHub/PagerDuty postmortems.

### What we learned

- Designing for **interruptibility from line one** transforms how a voice AI agent feels — shorter spoken chunks, immediate verbal acknowledgments before async tool calls, and clean `AbortController` teardown make voice triage dramatically faster than text chat.
- Combining spoken voice with **DTMF touch-tone shortcuts** gives engineers rock-solid deterministic hotkeys (`1` SEV-1, `2` Patch, `3` Postmortem, `4` Probe, `0` End) even in noisy environments.

### What's next for OnCall Sentinel

- Direct GitHub PR creation and PagerDuty / Slack incident bridge webhooks triggered via voice confirmation (`DTMF 1` to open a hotfix PR with the generated Solidity patch).
- Multi-party conference war-room support so multiple SREs can join the same Twilio ConversationRelay bridge while sharing one synchronized War-Room HUD.
- Foundry / Slither sandbox execution hooks for live mainnet-fork exploit reproduction during calls.

---

## Twilio `$25` Hackathon Promo & Voice-Only US Phone Number Guide

> **Zero A2P 10DLC Paperwork Required!** OnCall Sentinel is **100% Voice-only** (Twilio ConversationRelay + Voice Webhooks). Do **not** enable SMS on the number and you bypass US A2P 10DLC campaign registration completely.

1. **Redeem Your `$25` Hackathon Promo Credit**:
   - Log into [console.twilio.com](https://console.twilio.com/) → **Billing → Upgrade / Promo Code** and enter the Twilio Voice AI Hackathon `$25` promo code.
2. **Purchase a Voice-Only US Phone Number (`~$1.15/mo`)**:
   - Go to **Phone Numbers → Manage → Buy a number** → Country: **United States (`+1`)** → Check **Voice** ONLY (uncheck SMS/MMS).
3. **Enable ConversationRelay & Bind the Voice Webhook**:
   - Under **Voice → Settings → General**, enable **ConversationRelay** / **Predictive & AI Features**.
   - Under **Phone Numbers → Manage → Active numbers** → select your `+1` number → **Voice Configuration → A call comes in**:
     - Select **Webhook** (`HTTP POST`)
     - URL: `https://<your-wss-host>/twiml` (e.g., behind Caddy/Nginx with TLS for `wss://<your-wss-host>/ws/conversation`, or inspect live TwiML directly at `POST https://ourano.us/mcp?app=oncall&p=/twiml`).
4. **Configure `.env` and Dial In**:
   ```dotenv
   PUBLIC_HOST=sentinel.ourano.us
   TWILIO_ACCOUNT_SID=ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
   TWILIO_AUTH_TOKEN=your_auth_token_here
   TWILIO_PHONE_NUMBER=+1XXXXXXXXXX
   # Optional live LLM (leave blank for Zero-Key Simulation Mode):
   OPENAI_API_KEY=sk-...
   ```
   Run `npm start` and dial your `+1` Twilio number — or click **Dial** in the Web HUD's Outbound PSTN panel (`POST /api/call`).
