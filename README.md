# OnCall Sentinel — Real-Time Voice Incident & Smart-Contract War-Room Hotline

> **Twilio Voice AI Hackathon — Track 1: The Voice AI Agent**
> Open-source (MIT) real-time **Twilio ConversationRelay** voice incident commander paired with a live **WebSocket War-Room HUD**, **true mid-sentence barge-in**, **zero-dead-air async diagnostics**, and an **in-browser ConversationRelay Protocol Simulator**.

---

## Why OnCall Sentinel?

When a production API goes dark or a smart-contract vault starts draining at 3:00 AM, on-call engineers don't want to type prompts into a chat box while scrambling across dashboards. **OnCall Sentinel** lets engineers dial a dedicated Twilio Voice hotline (or trigger an outbound incident call), speak naturally, **cut the agent off mid-sentence** whenever priorities change, and watch real async diagnostics, unified Solidity security patches, and ready-to-paste GitHub/PagerDuty postmortems materialize live on the War-Room HUD.

### Key Capabilities
- **Official Twilio ConversationRelay TwiML + WebSocket Protocol** (`POST /twiml` + `WS /ws/conversation`):
  - Returns spec-compliant `<Response><Connect><ConversationRelay url="wss://<HOST>/ws/conversation" ... interruptible="true" ttsProvider="ElevenLabs" dtmfDetection="true" /></Connect></Response>` XML.
  - Enforces official HMAC-SHA1 `X-Twilio-Signature` constant-time verification whenever `TWILIO_AUTH_TOKEN` is configured.
  - Speaks every Twilio ConversationRelay JSON frame natively: inbound `setup`, `prompt`, `interrupt`, `dtmf`, `error` and outbound streaming `{type: "text", token, last}` + `{type: "end", handoffData}`.
- **True Mid-Sentence Barge-In (`AbortController`)**:
  - On receiving `{type: "interrupt", utteranceUntilInterrupt}`, immediately aborts the active LLM / token-streaming `AbortController` so **zero stale tokens leak**, grounds conversation context to the exact words the caller heard, flashes the live HUD Barge-In indicator, and **keeps in-flight async background tools running** unless canceled.
- **Zero Dead Air Async War-Room Tools**:
  - Streams immediate concise verbal acknowledgments *before* awaiting network/analysis tools, then synthesizes grounded voice takeaways:
    1. `check_endpoint_health(url)` — Live HTTP/HTTPS probe measuring status code, latency (`ms`), TLS, and security headers (`HSTS`, `CSP`, `X-Content-Type-Options`).
    2. `audit_solidity_snippet(target)` — Static & invariant Solidity analyzer detecting reentrancy/CEI violations (`SWC-107`), `tx.origin` phishing (`SWC-115`), unchecked external calls (`SWC-104`), arbitrary `delegatecall` (`SWC-112`), signature replay (`SWC-121`), spot-reserve oracle manipulation (`DEFI-ORACLE-01`), missing access control (`SWC-105`), and pre-0.8 overflow risks (`SWC-101`) — outputting a concrete unified Solidity patch diff.
    3. `escalate_status(severity, reason)` — Live incident severity transitions (`SEV-1` / `SEV-2` / `SEV-3` / `MITIGATED` / `RESOLVED`) pushed instantaneously over `/ws/hud`.
    4. `draft_incident_postmortem(incidentId)` — Synthesizes a structured UTC timeline, root cause, blast radius, PagerDuty 1-liner, and ready-to-paste GitHub Issue markdown.
- **DTMF Touch-Tone War-Room Shortcuts (`dtmfDetection="true"`)**:
  - Press `1` to confirm **SEV-1 escalation**, `2` to hear the **Solidity remediation patch**, `3` to draft the **incident postmortem**, `4` to run a **live endpoint health probe**, or `0` for graceful **ConversationRelay `end` handoff**.
- **Flexible LLM Router + Zero-Key Simulation Mode**:
  - Works out of the box with OpenAI (`OPENAI_API_KEY`), OpenRouter (`OPENROUTER_API_KEY`), or any local OpenAI-compatible server (`LLM_BASE_URL` — e.g. vLLM/Ollama/MLX on `dgx1` or `m5`).
  - With **zero API keys configured**, automatically boots in **Zero-Key Deterministic Simulation Mode**, running the exact same real WebSocket ConversationRelay protocol, real `AbortController` barge-in, and real async tools so judges can evaluate everything in under 10 seconds!

---

## Architecture

```mermaid
flowchart LR
    Caller["PSTN Caller / Browser Simulator"] -->|"Voice / DTMF"| Twilio["Twilio Voice + ConversationRelay"]
    Twilio -->|"POST /twiml (X-Twilio-Signature)"| HttpApi["OnCall Sentinel HTTP Server"]
    HttpApi -->|"TwiML: Connect -> ConversationRelay"| Twilio
    Twilio <-->|"WSS /ws/conversation (setup, prompt, interrupt, dtmf, text, end)"| Relay["ConversationRelay Session Engine"]
    Relay -->|"AbortController Stream"| Router["Flexible LLM Router (OpenAI / OpenRouter / Local / Zero-Key Sim)"]
    Relay -->|"Async Tools (Survive Barge-In)"| Tools["War-Room Tool Runner"]
    Tools --> Probe["check_endpoint_health (Live HTTP/TLS)"]
    Tools --> Audit["audit_solidity_snippet (Static + Unified Diff)"]
    Tools --> Escalate["escalate_status (SEV-1 / SEV-2 / RESOLVED)"]
    Tools --> Postmortem["draft_incident_postmortem (GitHub + PagerDuty)"]
    Relay -->|"Live State + Wire-Tap Events"| HudHub["War-Room HUD Broadcaster (/ws/hud)"]
    HudHub -->|"WSS /ws/hud"| WebHud["Live War-Room Web HUD (public/index.html)"]
    WebHud -.->|"Live Simulator WSS /ws/conversation"| Relay
```

---

## Quick Start (Live Demo in < 10 Seconds — Zero Keys Required)

```bash
git clone <your-repo-url> twilio-oncall-sentinel
cd twilio-oncall-sentinel
npm install
npm start
```

Open **http://127.0.0.1:3080/** in your browser:
1. Click **Connect Voice Call** (opens a live WebSocket to `/ws/conversation` and transmits a genuine Twilio `setup` frame).
2. Click **Audit VaultWithdraw** to trigger `audit_solidity_snippet` and inspect the SWC findings + unified Solidity patch diff.
3. Click **Probe Endpoint Health** to run a real live HTTP/latency probe against `/health`.
4. Send any prompt and click **⚡ Barge-In Interrupt** or **⚡ Cut In → SEV-1 + Patch** mid-stream to watch stale tokens abort cleanly while incident severity transitions to `SEV-1`.
5. Click the **Twilio Wire-Tap** tab to inspect every raw Twilio ConversationRelay JSON frame flowing across the socket in real time, and use the **DTMF Keypad** (`1`, `2`, `3`, `4`, `0`) to drive touch-tone shortcuts.

---

## Twilio Setup Guide (`$25` Hackathon Promo + Voice-Only US Number)

> **Important:** OnCall Sentinel is **100% Voice-only** (Twilio ConversationRelay + Voice Webhooks). You do **NOT** need SMS capabilities and do **NOT** need US A2P 10DLC campaign registration!

1. **Create / Upgrade Your Twilio Account & Apply the Hackathon Promo Code**:
   - Sign in at [console.twilio.com](https://console.twilio.com/), open **Billing → Upgrade / Promo Code**, and redeem the Twilio Voice AI Hackathon `$25` credit code.
2. **Buy a Voice-Only US Phone Number (`~$1.15/mo`)**:
   - Go to **Phone Numbers → Manage → Buy a number**.
   - Select **United States (`+1`)**, check **Voice** only (leave SMS/MMS unchecked — zero A2P 10DLC paperwork!).
3. **Enable ConversationRelay & Configure Voice Webhook**:
   - In **Voice → Settings → General**, ensure **ConversationRelay** / **Predictive & AI Features** are enabled for your account.
   - Open your purchased number under **Phone Numbers → Manage → Active numbers**.
   - Under **Voice Configuration → A call comes in**:
     - Select **Webhook**
     - URL: `https://sentinel.ourano.us/twiml` (replace with your public domain)
     - Method: **`HTTP POST`**
   - Save changes.
4. **Configure `.env`**:
   ```bash
   cp .env.example .env
   ```
   Fill in:
   ```dotenv
   PUBLIC_HOST=sentinel.ourano.us
   TWILIO_ACCOUNT_SID=ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
   TWILIO_AUTH_TOKEN=your_auth_token_here
   TWILIO_PHONE_NUMBER=+1XXXXXXXXXX
   # Optional: add OPENAI_API_KEY, OPENROUTER_API_KEY, or local LLM_BASE_URL
   OPENAI_API_KEY=sk-...
   ```
5. **Dial your `+1` Twilio number** (or click **Dial** in the Web HUD's Outbound Twilio PSTN panel) — you will be live with OnCall Sentinel in under 3 seconds!

---

## Deploying Behind `ourano.us` Reverse Proxy (WSS + TLS)

Twilio ConversationRelay requires `wss://` (TLS) on `/ws/conversation`. Ensure your reverse proxy forwards `Upgrade`, `Connection`, `X-Forwarded-Proto`, and `X-Forwarded-Host` so both WebSockets and `X-Twilio-Signature` HMAC verification work seamlessly.

### Option A: Caddy (Automatic Let's Encrypt TLS — Recommended)

```caddyfile
sentinel.ourano.us {
    reverse_proxy 127.0.0.1:3080 {
        header_up Host {host}
        header_up X-Forwarded-Proto {scheme}
        header_up X-Forwarded-Host {host}
    }
}
```
*(Caddy proxies WebSocket upgrades on `/ws/conversation` and `/ws/hud` automatically.)*

### Option B: Nginx

```nginx
server {
    listen 443 ssl http2;
    server_name sentinel.ourano.us;

    ssl_certificate     /etc/letsencrypt/live/sentinel.ourano.us/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/sentinel.ourano.us/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:3080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;
    }

    location /ws/ {
        proxy_pass http://127.0.0.1:3080;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
```

---

## API & WebSocket Endpoints

| Endpoint | Method / Proto | Purpose |
| --- | --- | --- |
| `/` | `GET` | Live War-Room Web HUD + Interactive ConversationRelay Simulator |
| `/twiml` | `POST` / `GET` | Returns `<Response><Connect><ConversationRelay ... /></Connect></Response>` XML (`X-Twilio-Signature` verified when `TWILIO_AUTH_TOKEN` is set) |
| `/ws/conversation` | `WS` / `WSS` | Official Twilio ConversationRelay bidirectional JSON WebSocket endpoint |
| `/ws/hud` | `WS` / `WSS` | Live War-Room HUD state & telemetry broadcast stream |
| `/api/call` | `POST` | Triggers an outbound Twilio Voice call (`{ "to": "+1..." }`), with graceful Sandbox Mode when Twilio keys are unset |
| `/api/state` | `GET` | Current incident, transcript, tool runs, and artifacts JSON snapshot |
| `/api/contracts` | `GET` | Lists built-in smart-contract audit targets (`VaultWithdraw`, `BridgeRelayer`, `PriceOracleRouter`) |
| `/api/reset` | `POST` | Resets war-room state cleanly between sessions |
| `/health` | `GET` | Live JSON health telemetry (also usable as a self-probe target) |

---

## Automated Test Suite (`npm test`)

Run the end-to-end HTTP + WebSocket test suite (zero external API keys required):

```bash
npm test
```

Exact output:

```text
> twilio-oncall-sentinel@1.0.0 test
> node --test test/*.test.mjs

▶ OnCall Sentinel — Twilio ConversationRelay & War-Room HUD
  ✔ 1. POST /twiml returns valid Twilio ConversationRelay TwiML XML (9.563333ms)
  ✔ 2. POST /twiml enforces X-Twilio-Signature verification when TWILIO_AUTH_TOKEN is set (5.300916ms)
  ✔ 3. WS /ws/conversation performs setup -> prompt -> streamed text tokens + last:true (297.522417ms)
  ✔ 4. Real async tools (audit_solidity_snippet & check_endpoint_health) execute and sync to /ws/hud (706.561542ms)
  ✔ 5. True mid-stream barge-in interrupt aborts stale stream cleanly and processes next utterance (555.819209ms)
  ✔ 6. DTMF keypresses handle SEV-1 escalation (1), remediation diff (2), postmortem (3), and call end (0) (907.349875ms)
  ✔ 7. POST /api/call reports sandbox mode gracefully without credentials and validates E.164 (2.408ms)
  ✔ 8. Audits BridgeRelayer, PriceOracleRouter, and custom inline Solidity snippets accurately (0.561417ms)
✔ OnCall Sentinel — Twilio ConversationRelay & War-Room HUD (2490.31625ms)
ℹ tests 8
ℹ suites 1
ℹ pass 8
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 2545.176292
```

---

## Project Structure

```text
twilio-oncall-sentinel/
├── server/
│   ├── index.mjs        # Entrypoint & graceful shutdown
│   ├── app.mjs          # HTTP + WebSocket server factory (/twiml, /ws/conversation, /ws/hud, /api/*)
│   ├── config.mjs       # Zero-dependency .env loader & runtime config
│   ├── twiml.mjs        # ConversationRelay TwiML builder, HMAC-SHA1 X-Twilio-Signature verifier, Outbound Call client
│   ├── relay.mjs        # Twilio ConversationRelay protocol engine + AbortController mid-sentence barge-in + DTMF
│   ├── llm.mjs          # OpenAI-compatible SSE streaming router + Zero-Key Simulation Engine
│   ├── tools.mjs        # Real async tools: check_endpoint_health, audit_solidity_snippet, escalate_status, draft_incident_postmortem
│   ├── contracts.mjs    # Curated smart-contract audit targets + raw Solidity snippet resolver
│   └── hud.mjs          # War-Room state store & /ws/hud live broadcaster
├── public/
│   ├── index.html       # War-Room Web HUD + Interactive ConversationRelay Simulator
│   ├── styles.css       # Tactical dark-ops command deck styling
│   └── app.js           # Dual-WebSocket client (/ws/hud + /ws/conversation) & waveform canvas
├── test/
│   └── relay.test.mjs   # Automated node --test suite (8/8 passing)
├── .env.example
├── .gitignore
├── LICENSE              # MIT License
└── package.json
```

---

## License

Released under the [MIT License](./LICENSE).
