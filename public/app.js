/**
 * OnCall Sentinel — Live War-Room HUD & Real Twilio ConversationRelay Simulator
 *
 * Connects two real WebSockets:
 *  1) /ws/hud          -> Receives real-time war-room telemetry, transcript deltas,
 *                         tool cards, audit patches, endpoint probes, and postmortems.
 *  2) /ws/conversation -> Speaks exact official Twilio ConversationRelay JSON frames
 *                         (setup, prompt, interrupt, dtmf) so engineers and judges can
 *                         test live streaming + mid-sentence barge-in straight in browser.
 */

const wsProto = location.protocol === "https:" ? "wss:" : "ws:";
const isMcpProxy = new URLSearchParams(location.search).get("app") === "oncall";
const basePath = isMcpProxy
  ? ""
  : location.pathname.replace(/\/index\.html$/i, "").replace(/\/+$/, "");
const wsBaseMeta = document.querySelector('meta[name="oncall-ws-base"]')?.getAttribute("content")?.replace(/\/+$/, "") || "";
const WS_BASE = wsBaseMeta || `${wsProto}//${location.host}${basePath}`;
const HUD_WS_URL = `${WS_BASE}/ws/hud`;
const RELAY_WS_URL = `${WS_BASE}/ws/conversation`;

function apiUrl(routePath) {
  if (isMcpProxy) {
    return `/mcp?app=oncall&p=${encodeURIComponent(routePath)}`;
  }
  return `${basePath}${routePath}`;
}

const $ = (id) => document.getElementById(id);

const ui = {
  hudWsDot: $("hud-ws-dot"),
  hudWsLabel: $("hud-ws-label"),
  incidentIdPill: $("incident-id-pill"),
  severityBadge: $("severity-badge"),
  bargeinCount: $("bargein-count"),
  llmModePill: $("llm-mode-pill"),
  twilioModeTag: $("twilio-mode-tag"),
  incidentTitleBar: $("incident-title-bar"),
  btnReset: $("btn-reset"),

  simStatusChip: $("sim-status-chip"),
  btnSimConnect: $("btn-sim-connect"),
  chkBrowserTts: $("chk-browser-tts"),
  waveformCanvas: $("voice-waveform"),
  waveformState: $("waveform-state"),
  activeCallSid: $("active-call-sid"),

  btnBargeIn: $("btn-barge-in"),
  btnBargePivot: $("btn-barge-pivot"),
  simPromptForm: $("sim-prompt-form"),
  simPromptInput: $("sim-prompt-input"),
  btnSimSend: $("btn-sim-send"),

  outboundForm: $("outbound-form"),
  outboundPhone: $("outbound-phone"),
  outboundStatus: $("outbound-status"),

  tabTranscript: $("tab-transcript"),
  tabWiretap: $("tab-wiretap"),
  wiretapCount: $("wiretap-count"),
  viewTranscript: $("view-transcript"),
  viewWiretap: $("view-wiretap"),
  transcriptFeed: $("transcript-feed"),
  wiretapFeed: $("wiretap-feed"),
  bargeBanner: $("barge-banner"),
  bargeBannerDetail: $("barge-banner-detail"),
  bargeBannerTools: $("barge-banner-tools"),

  toolsActiveChip: $("tools-active-chip"),
  toolsList: $("tools-list"),

  tabArtAudit: $("tab-art-audit"),
  tabArtProbe: $("tab-art-probe"),
  tabArtPostmortem: $("tab-art-postmortem"),
  btnCopyArtifact: $("btn-copy-artifact"),
  artifactAudit: $("artifact-audit"),
  artifactProbe: $("artifact-probe"),
  artifactPostmortem: $("artifact-postmortem"),
};

let hudWs = null;
let relayWs = null;
let httpRelayConnected = false;
let hudPollTimer = null;
let hudState = null;
let activeArtifactTab = "audit";
let currentStreamBuffer = "";
let streamStartedAt = 0;
let bargeFlashUntil = 0;

function escapeHtml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtTime(iso) {
  if (!iso) return "";
  return iso.slice(11, 19) + "Z";
}

// ============================================================================
// 1. LIVE WAR-ROOM HUD WEBSOCKET (/ws/hud)
// ============================================================================
function connectHudWs() {
  if (isMcpProxy && !wsBaseMeta) {
    // HTTP-only proxy mode (e.g. ourano.us/mcp?app=oncall): live poll /api/state
    const poll = async () => {
      try {
        const res = await fetch(apiUrl("/api/state"), { cache: "no-store" });
        if (res.ok) {
          hudState = await res.json();
          ui.hudWsDot.className = "dot dot-emerald";
          ui.hudWsLabel.textContent = "HUD: LIVE (HTTP BRIDGE)";
          renderAll();
        }
      } catch {
        ui.hudWsDot.className = "dot dot-amber";
        ui.hudWsLabel.textContent = "HUD: RECONNECTING";
      }
      const fast = Boolean(hudState?.activeCall?.speaking || (hudState?.activeCall?.activeToolsCount || 0) > 0);
      hudPollTimer = setTimeout(poll, fast ? 260 : 1200);
    };
    poll();
    return;
  }

  hudWs = new WebSocket(HUD_WS_URL);

  hudWs.addEventListener("open", () => {
    ui.hudWsDot.className = "dot dot-emerald";
    ui.hudWsLabel.textContent = "HUD WS: LIVE";
  });

  hudWs.addEventListener("close", () => {
    ui.hudWsDot.className = "dot dot-amber";
    ui.hudWsLabel.textContent = "HUD WS: RECONNECTING";
    setTimeout(connectHudWs, 1500);
  });

  hudWs.addEventListener("message", (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    handleHudEvent(msg);
  });
}

function handleHudEvent(msg) {
  if (msg.type === "snapshot") {
    hudState = msg.data;
    renderAll();
    return;
  }

  if (!hudState) return;

  switch (msg.type) {
    case "call_state":
      hudState.activeCall = msg.data;
      if (msg.incident) hudState.incident = msg.incident;
      renderHeader();
      renderCallControls();
      break;

    case "incident_update":
      hudState.incident = msg.data;
      renderHeader();
      break;

    case "transcript_add":
      hudState.transcript.push(msg.data);
      renderTranscript();
      break;

    case "transcript_delta": {
      const entry = hudState.transcript.find((t) => t.id === msg.data.id);
      if (entry) entry.text = msg.data.text;
      updateTranscriptBubble(msg.data.id, msg.data.text, true);
      break;
    }

    case "transcript_complete": {
      const idx = hudState.transcript.findIndex((t) => t.id === msg.data.id);
      if (idx !== -1) hudState.transcript[idx] = msg.data;
      renderTranscript();
      break;
    }

    case "barge_in":
      hudState.activeCall = msg.activeCall || hudState.activeCall;
      if (msg.incident) hudState.incident = msg.incident;
      bargeFlashUntil = performance.now() + 1200;
      showBargeBanner(msg.data);
      renderHeader();
      renderCallControls();
      break;

    case "tool_start":
      hudState.tools.unshift(msg.data);
      hudState.activeCall.activeToolsCount = msg.activeToolsCount;
      renderTools();
      break;

    case "tool_complete": {
      const idx = hudState.tools.findIndex((t) => t.id === msg.data.id);
      if (idx !== -1) hudState.tools[idx] = msg.data;
      hudState.activeCall.activeToolsCount = msg.activeToolsCount;
      if (msg.incident) hudState.incident = msg.incident;
      renderTools();
      renderHeader();
      break;
    }

    case "audit_ready":
      hudState.latestAudit = msg.data;
      if (msg.incident) hudState.incident = msg.incident;
      renderAudit();
      renderHeader();
      switchArtifactTab("audit");
      break;

    case "probe_ready":
      hudState.latestProbe = msg.data;
      if (msg.incident) hudState.incident = msg.incident;
      renderProbe();
      renderHeader();
      switchArtifactTab("probe");
      break;

    case "postmortem_ready":
      hudState.latestPostmortem = msg.data;
      renderPostmortem();
      switchArtifactTab("postmortem");
      break;

    case "protocol_frame":
      hudState.protocolLog.push(msg.data);
      if (hudState.protocolLog.length > 80) hudState.protocolLog.shift();
      renderWiretap();
      break;
  }
}

// ============================================================================
// 2. LIVE CONVERSATIONRELAY SIMULATOR (/ws/conversation)
// ============================================================================
function ensureRelayConnected() {
  if (isMcpProxy && !wsBaseMeta) {
    if (httpRelayConnected) return Promise.resolve({ httpBridge: true });
    const callSid = `CA_SIM_${Math.random().toString(16).slice(2, 10).toUpperCase()}`;
    const sessionId = `VX_SIM_${Math.random().toString(16).slice(2, 10).toUpperCase()}`;
    return fetch(apiUrl("/api/sim/frame"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "setup",
        sessionId,
        callSid,
        accountSid: "AC_SIMULATOR_DEMO",
        from: "+14155550199",
        to: "+18005550100",
        direction: "inbound",
        callStatus: "in-progress",
        customParameters: { source: "browser-warroom-http-bridge" },
      }),
    })
      .then((r) => r.json())
      .then((data) => {
        httpRelayConnected = true;
        if (data?.state) {
          hudState = data.state;
          renderAll();
        }
        ui.simStatusChip.textContent = "LIVE CALL";
        ui.simStatusChip.className = "status-chip chip-live";
        ui.btnSimConnect.textContent = "Hang Up Voice Call";
        ui.btnSimConnect.classList.add("connected");
        ui.waveformState.textContent = "ConversationRelay active (HTTP bridge) — listening for prompt";
        ui.activeCallSid.textContent = callSid;
        ui.btnBargeIn.disabled = false;
        ui.btnBargePivot.disabled = false;
        return { httpBridge: true };
      });
  }

  return new Promise((resolve, reject) => {
    if (relayWs && relayWs.readyState === WebSocket.OPEN) {
      resolve(relayWs);
      return;
    }

    const callSid = `CA_SIM_${Math.random().toString(16).slice(2, 10).toUpperCase()}`;
    const sessionId = `VX_SIM_${Math.random().toString(16).slice(2, 10).toUpperCase()}`;

    relayWs = new WebSocket(RELAY_WS_URL);

    relayWs.addEventListener("open", () => {
      // Emit genuine Twilio ConversationRelay `setup` frame immediately on connect
      relayWs.send(
        JSON.stringify({
          type: "setup",
          sessionId,
          callSid,
          accountSid: "AC_SIMULATOR_DEMO",
          from: "+14155550199",
          to: "+18005550100",
          direction: "inbound",
          callStatus: "in-progress",
          customParameters: { source: "browser-warroom-simulator" },
        })
      );
      ui.simStatusChip.textContent = "LIVE CALL";
      ui.simStatusChip.className = "status-chip chip-live";
      ui.btnSimConnect.textContent = "Hang Up Voice Call";
      ui.btnSimConnect.classList.add("connected");
      ui.waveformState.textContent = "ConversationRelay active — listening for prompt";
      ui.activeCallSid.textContent = callSid;
      ui.btnBargeIn.disabled = false;
      ui.btnBargePivot.disabled = false;
      resolve(relayWs);
    });

    relayWs.addEventListener("message", (event) => {
      let frame;
      try {
        frame = JSON.parse(event.data);
      } catch {
        return;
      }

      if (frame.type === "text") {
        if (!currentStreamBuffer) {
          streamStartedAt = Date.now();
        }
        if (frame.token) {
          currentStreamBuffer += frame.token;
          ui.waveformState.textContent = "Streaming ConversationRelay TTS tokens…";
        }
        if (frame.last) {
          if (ui.chkBrowserTts.checked && "speechSynthesis" in window && currentStreamBuffer.trim()) {
            window.speechSynthesis.cancel();
            window.speechSynthesis.speak(new SpeechSynthesisUtterance(currentStreamBuffer.trim()));
          }
          currentStreamBuffer = "";
          ui.waveformState.textContent = "Turn complete — awaiting caller speech or DTMF";
        }
      } else if (frame.type === "end") {
        ui.waveformState.textContent = "Agent sent ConversationRelay end frame";
        disconnectRelay();
      }
    });

    relayWs.addEventListener("close", () => {
      relayWs = null;
      currentStreamBuffer = "";
      ui.simStatusChip.textContent = "OFFLINE";
      ui.simStatusChip.className = "status-chip chip-idle";
      ui.btnSimConnect.textContent = "Connect Voice Call";
      ui.btnSimConnect.classList.remove("connected");
      ui.waveformState.textContent = "Awaiting Twilio setup handshake…";
      ui.btnBargeIn.disabled = true;
      ui.btnBargePivot.disabled = true;
    });

    relayWs.addEventListener("error", (err) => {
      reject(err);
    });
  });
}

function disconnectRelay() {
  if ("speechSynthesis" in window) {
    window.speechSynthesis.cancel();
  }
  if (isMcpProxy && !wsBaseMeta) {
    if (httpRelayConnected) {
      httpRelayConnected = false;
      fetch(apiUrl("/api/sim/frame"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "disconnect" }),
      }).catch(() => {});
    }
    ui.simStatusChip.textContent = "OFFLINE";
    ui.simStatusChip.className = "status-chip chip-idle";
    ui.btnSimConnect.textContent = "Connect Voice Call";
    ui.btnSimConnect.classList.remove("connected");
    ui.waveformState.textContent = "Awaiting Twilio setup handshake…";
    ui.btnBargeIn.disabled = true;
    ui.btnBargePivot.disabled = true;
    return;
  }
  if (relayWs) {
    relayWs.close();
    relayWs = null;
  }
}

async function sendRelayFrame(frame) {
  if (isMcpProxy && !wsBaseMeta) {
    const res = await fetch(apiUrl("/api/sim/frame"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(frame),
    });
    const data = await res.json().catch(() => null);
    if (data?.state) {
      hudState = data.state;
      renderAll();
    }
    return;
  }
  if (relayWs && relayWs.readyState === WebSocket.OPEN) {
    relayWs.send(JSON.stringify(frame));
  }
}

async function sendCallerPrompt(text) {
  const cleaned = String(text || "").trim();
  if (!cleaned) return;
  await ensureRelayConnected();
  currentStreamBuffer = "";
  streamStartedAt = Date.now();
  await sendRelayFrame({
    type: "prompt",
    voicePrompt: cleaned,
    lang: "en-US",
    last: true,
  });
}

async function sendBargeInInterrupt(followUpPrompt = null) {
  const active = (isMcpProxy && !wsBaseMeta) ? httpRelayConnected : (relayWs && relayWs.readyState === WebSocket.OPEN);
  if (!active) return;
  if ("speechSynthesis" in window) {
    window.speechSynthesis.cancel();
  }
  const heard =
    currentStreamBuffer.trim() ||
    hudState?.transcript?.slice().reverse().find((t) => t.role === "agent")?.text?.slice(0, 80) ||
    "Agent speech interrupted mid-stream";
  const durationMs = streamStartedAt ? Math.max(120, Date.now() - streamStartedAt) : 450;

  await sendRelayFrame({
    type: "interrupt",
    utteranceUntilInterrupt: heard,
    durationUntilInterruptMs: durationMs,
  });
  currentStreamBuffer = "";
  ui.waveformState.textContent = "⚡ Barge-in interrupt dispatched — stream aborted";

  if (followUpPrompt) {
    setTimeout(() => {
      sendCallerPrompt(followUpPrompt);
    }, 90);
  }
}

async function sendDtmfDigit(digit) {
  await ensureRelayConnected();
  currentStreamBuffer = "";
  await sendRelayFrame({
    type: "dtmf",
    digit: String(digit),
  });
}

// ============================================================================
// 3. RENDERERS
// ============================================================================
function renderAll() {
  renderHeader();
  renderCallControls();
  renderTranscript();
  renderWiretap();
  renderTools();
  renderAudit();
  renderProbe();
  renderPostmortem();
  if (hudState?.activeCall?.lastInterrupt) {
    showBargeBanner(hudState.activeCall.lastInterrupt);
  } else {
    ui.bargeBanner.classList.add("hidden");
  }
}

function renderHeader() {
  if (!hudState) return;
  const inc = hudState.incident;
  const call = hudState.activeCall;
  const caps = hudState.capabilities || {};

  ui.incidentIdPill.textContent = inc.id;
  ui.incidentTitleBar.textContent = inc.title || "War-Room Hotline Ready";
  ui.bargeinCount.textContent = String(call.bargeInCount || 0);

  const sev = inc.severity || "STANDBY";
  ui.severityBadge.textContent = sev;
  const sevClass =
    sev === "SEV-1"
      ? "sev-1"
      : sev === "SEV-2"
        ? "sev-2"
        : sev === "SEV-3"
          ? "sev-3"
          : sev === "RESOLVED" || sev === "MITIGATED"
            ? "sev-resolved"
            : "sev-standby";
  ui.severityBadge.className = `severity-badge ${sevClass}`;

  ui.llmModePill.textContent =
    caps.llmMode === "live"
      ? `ENGINE: LIVE (${caps.llmModel})`
      : "ENGINE: SIMULATION · ZERO-KEY";
  ui.twilioModeTag.textContent = caps.twilioConfigured ? "LIVE TWILIO" : "SANDBOX";
}

function renderCallControls() {
  if (!hudState) return;
  const call = hudState.activeCall;
  if (call.callSid) {
    ui.activeCallSid.textContent = call.callSid;
  }
}

function showBargeBanner(interruptInfo) {
  if (!interruptInfo) return;
  ui.bargeBanner.classList.remove("hidden");
  const excerpt = interruptInfo.utteranceUntilInterrupt
    ? `Cut off at: "${interruptInfo.utteranceUntilInterrupt.slice(0, 95)}"`
    : "Aborted stale agent speech stream immediately.";
  ui.bargeBannerDetail.textContent = excerpt;
  const bgCount = interruptInfo.activeBackgroundTools ?? 0;
  ui.bargeBannerTools.textContent =
    bgCount > 0 ? `${bgCount} async tool(s) kept running` : "zero stale tokens leaked";
}

function renderTranscript() {
  if (!hudState) return;
  const items = hudState.transcript || [];
  if (items.length === 0) {
    ui.transcriptFeed.innerHTML = `
      <div class="empty-state">
        <p class="empty-title">Hotline Ready for Live Voice Triage</p>
        <p class="empty-sub">
          Click <strong>Connect Voice Call</strong> or any scenario chip on the left to stream genuine
          Twilio ConversationRelay WebSocket frames, trigger real async diagnostics, and test mid-sentence
          barge-in interrupts.
        </p>
      </div>`;
    return;
  }

  ui.transcriptFeed.innerHTML = items
    .map((item) => {
      if (item.role === "system") {
        return `<div class="msg-card msg-system" data-id="${escapeHtml(item.id)}">[${fmtTime(
          item.timestamp
        )}] ${escapeHtml(item.text)}</div>`;
      }
      const roleLabel =
        item.role === "caller"
          ? "CALLER (STT)"
          : item.role === "dtmf"
            ? "DTMF KEYPAD"
            : "ONCALL SENTINEL (TTS)";
      const isBargeCut = item.interrupted && (item.interruptReason || "barge-in") === "barge-in";
      const cls =
        item.role === "caller"
          ? "msg-caller"
          : item.role === "dtmf"
            ? "msg-dtmf"
            : `msg-agent${isBargeCut ? " interrupted" : ""}`;
      const cursor = item.streaming ? `<span class="streaming-cursor"></span>` : "";
      const interruptedTag = isBargeCut
        ? `<div class="interrupted-tag">⚡ BARGE-IN CUT — STREAM ABORTED CLEANLY</div>`
        : item.interrupted
          ? `<div class="interrupted-tag" style="color:#fbbf24;background:rgba(245,158,11,0.14);border-color:rgba(245,158,11,0.35);">↷ PREEMPTED BY NEXT INPUT</div>`
          : "";
      return `
        <article class="msg-card ${cls}" data-id="${escapeHtml(item.id)}">
          <div class="msg-meta">
            <span class="msg-role">${roleLabel}</span>
            <span>${fmtTime(item.timestamp)}</span>
          </div>
          <div class="msg-text">${escapeHtml(item.text)}${cursor}</div>
          ${interruptedTag}
        </article>`;
    })
    .join("");

  ui.viewTranscript.scrollTop = ui.viewTranscript.scrollHeight;
}

function updateTranscriptBubble(id, fullText, streaming) {
  const el = ui.transcriptFeed.querySelector(`[data-id="${CSS.escape(id)}"] .msg-text`);
  if (!el) {
    renderTranscript();
    return;
  }
  el.innerHTML = `${escapeHtml(fullText)}${streaming ? '<span class="streaming-cursor"></span>' : ""}`;
  ui.viewTranscript.scrollTop = ui.viewTranscript.scrollHeight;
}

function renderWiretap() {
  if (!hudState) return;
  const frames = hudState.protocolLog || [];
  ui.wiretapCount.textContent = String(frames.length);
  if (frames.length === 0) return;

  ui.wiretapFeed.innerHTML = frames
    .slice(-50)
    .reverse()
    .map((entry) => {
      const dirArrow = entry.direction === "inbound" ? "IN ← TWILIO" : "OUT → TWILIO";
      const cls =
        entry.frameType === "interrupt"
          ? "interrupt"
          : entry.direction === "inbound"
            ? "in"
            : "out";
      return `
        <div class="wire-row ${cls}">
          <div class="wire-head">
            <span>${dirArrow} · <strong>${escapeHtml(entry.frameType)}</strong></span>
            <span>${fmtTime(entry.timestamp)}</span>
          </div>
          <pre class="wire-json">${escapeHtml(JSON.stringify(entry.frame))}</pre>
        </div>`;
    })
    .join("");
}

function renderTools() {
  if (!hudState) return;
  const tools = hudState.tools || [];
  const running = tools.filter((t) => t.status === "running").length;
  ui.toolsActiveChip.textContent = `${running} RUNNING`;
  ui.toolsActiveChip.className = `status-chip ${running > 0 ? "chip-busy" : "chip-idle"}`;

  if (tools.length === 0) {
    ui.toolsList.innerHTML = `<div class="empty-compact">No tool executions yet. Trigger a contract audit, endpoint health probe, or postmortem.</div>`;
    return;
  }

  ui.toolsList.innerHTML = tools
    .map((t) => {
      const dur =
        t.status === "running"
          ? "RUNNING…"
          : t.status === "error"
            ? `ERR (${t.durationMs ?? 0}ms)`
            : `✓ ${t.durationMs ?? 0}ms`;
      return `
        <div class="tool-card ${escapeHtml(t.status)}">
          <div class="tool-head">
            <span class="tool-name">${escapeHtml(t.name)}</span>
            <span class="tool-dur">${escapeHtml(dur)}</span>
          </div>
          <div class="tool-summary">${escapeHtml(t.summary)}</div>
        </div>`;
    })
    .join("");
}

function renderAudit() {
  const audit = hudState?.latestAudit;
  if (!audit) {
    ui.artifactAudit.innerHTML = `<div class="empty-compact">Run <code>audit_solidity_snippet</code> (e.g., VaultWithdraw, BridgeRelayer, or PriceOracleRouter) to inspect invariant violations and unified Solidity remediation diffs.</div>`;
    updateCopyButton();
    return;
  }

  const findingsHtml = audit.findings
    .map(
      (f) => `
      <div class="finding-card ${escapeHtml(f.severity)}">
        <div class="finding-head">
          <span class="finding-title">${escapeHtml(f.title)}</span>
          <span class="finding-swc">${escapeHtml(f.swc)} · L${f.line}</span>
        </div>
        <div class="finding-inv">${escapeHtml(f.invariantBroken)}</div>
      </div>`
    )
    .join("");

  const diffHtml = audit.patchDiff
    .split("\n")
    .map((line) => {
      const cls =
        line.startsWith("+") && !line.startsWith("+++")
          ? "diff-add"
          : line.startsWith("-") && !line.startsWith("---")
            ? "diff-del"
            : line.startsWith("@@")
              ? "diff-hunk"
              : "";
      return `<span class="diff-line ${cls}">${escapeHtml(line)}</span>`;
    })
    .join("");

  ui.artifactAudit.innerHTML = `
    <div class="audit-meta-bar">
      <div>
        <strong>${escapeHtml(audit.contractName)}</strong>
        <div class="mono-dim">${escapeHtml(audit.chain)} · TVL ${escapeHtml(audit.tvlAtRisk)}</div>
      </div>
      <span class="risk-pill risk-${escapeHtml(audit.overallSeverity)}">
        RISK ${audit.riskScore}/100 · ${escapeHtml(audit.overallSeverity)}
      </span>
    </div>
    ${findingsHtml}
    <div class="diff-block">${diffHtml}</div>
  `;
  updateCopyButton();
}

function renderProbe() {
  const probe = hudState?.latestProbe;
  if (!probe) {
    ui.artifactProbe.innerHTML = `<div class="empty-compact">Run <code>check_endpoint_health</code> to measure live HTTP status, latency, TLS, and security headers.</div>`;
    updateCopyButton();
    return;
  }

  const warningsHtml =
    probe.warnings && probe.warnings.length > 0
      ? `<div class="pagerduty-box">Warnings: ${escapeHtml(probe.warnings.join(" · "))}</div>`
      : "";

  ui.artifactProbe.innerHTML = `
    <div class="audit-meta-bar">
      <div style="min-width:0">
        <strong style="word-break:break-all">${escapeHtml(probe.url)}</strong>
        <div class="mono-dim">Checked ${fmtTime(probe.checkedAt)}</div>
      </div>
      <span class="risk-pill risk-${probe.health === "HEALTHY" ? "LOW" : probe.health === "CRITICAL" ? "CRITICAL" : "HIGH"}">
        ${escapeHtml(probe.health)}
      </span>
    </div>
    <div class="probe-grid">
      <div class="metric-box"><span>HTTP Status</span><strong>${probe.statusCode}</strong></div>
      <div class="metric-box"><span>Latency</span><strong>${probe.latencyMs} ms</strong></div>
      <div class="metric-box"><span>TLS / HTTPS</span><strong>${probe.tls ? "YES" : "NO"}</strong></div>
    </div>
    ${warningsHtml}
    <table class="header-table">
      <tr><td>Content-Type</td><td>${escapeHtml(probe.headers.contentType)}</td></tr>
      <tr><td>Server</td><td>${escapeHtml(probe.headers.server)}</td></tr>
      <tr><td>HSTS</td><td>${probe.headers.hsts ? "Present" : "Missing"}</td></tr>
      <tr><td>X-Content-Type-Options</td><td>${probe.headers.xContentTypeOptions ? "nosniff" : "Missing"}</td></tr>
      <tr><td>Cache-Control</td><td>${escapeHtml(probe.headers.cacheControl)}</td></tr>
    </table>
  `;
  updateCopyButton();
}

function renderPostmortem() {
  const pm = hudState?.latestPostmortem;
  if (!pm) {
    ui.artifactPostmortem.innerHTML = `<div class="empty-compact">Run <code>draft_incident_postmortem</code> (or press DTMF <code>3</code>) for ready-to-paste GitHub Issue and PagerDuty incident reports.</div>`;
    updateCopyButton();
    return;
  }

  ui.artifactPostmortem.innerHTML = `
    <div class="pagerduty-box"><strong>PagerDuty:</strong> ${escapeHtml(pm.pagerDutySummary)}</div>
    <pre class="postmortem-md">${escapeHtml(pm.githubIssueMarkdown)}</pre>
  `;
  updateCopyButton();
}

function switchArtifactTab(tab) {
  activeArtifactTab = tab;
  ui.tabArtAudit.classList.toggle("active", tab === "audit");
  ui.tabArtProbe.classList.toggle("active", tab === "probe");
  ui.tabArtPostmortem.classList.toggle("active", tab === "postmortem");

  ui.artifactAudit.classList.toggle("hidden", tab !== "audit");
  ui.artifactProbe.classList.toggle("hidden", tab !== "probe");
  ui.artifactPostmortem.classList.toggle("hidden", tab !== "postmortem");
  updateCopyButton();
}

function updateCopyButton() {
  const hasCopyable =
    (activeArtifactTab === "audit" && Boolean(hudState?.latestAudit)) ||
    (activeArtifactTab === "postmortem" && Boolean(hudState?.latestPostmortem));
  ui.btnCopyArtifact.classList.toggle("hidden", !hasCopyable);
  ui.btnCopyArtifact.textContent =
    activeArtifactTab === "audit" ? "Copy Diff" : "Copy MD";
}

// ============================================================================
// 4. AUDIO WAVEFORM VISUALIZER (CANVAS)
// ============================================================================
function startWaveformLoop() {
  const ctx = ui.waveformCanvas.getContext("2d");
  const bars = 38;
  let tick = 0;

  function draw() {
    tick += 0.14;
    const w = ui.waveformCanvas.width;
    const h = ui.waveformCanvas.height;
    ctx.clearRect(0, 0, w, h);

    const isSpeaking = Boolean(hudState?.activeCall?.speaking);
    const isConnected = Boolean(httpRelayConnected || (relayWs && relayWs.readyState === WebSocket.OPEN));
    const isFlashing = performance.now() < bargeFlashUntil;

    const barW = Math.floor((w - 16) / bars);
    for (let i = 0; i < bars; i++) {
      let amp = 0.08;
      if (isFlashing) {
        amp = 0.25 + Math.abs(Math.sin(tick * 2.5 + i * 0.45)) * 0.7;
      } else if (isSpeaking) {
        amp = 0.2 + Math.abs(Math.sin(tick + i * 0.35) * Math.cos(tick * 0.6 - i * 0.2)) * 0.78;
      } else if (isConnected) {
        amp = 0.09 + Math.abs(Math.sin(tick * 0.35 + i * 0.25)) * 0.12;
      }
      const bh = Math.max(3, Math.round(amp * (h - 8)));
      const x = 8 + i * barW;
      const y = Math.round((h - bh) / 2);

      ctx.fillStyle = isFlashing
        ? "#ef4444"
        : isSpeaking
          ? "#10b981"
          : isConnected
            ? "#22d3ee"
            : "#24344c";
      ctx.fillRect(x, y, Math.max(2, barW - 3), bh);
    }
    requestAnimationFrame(draw);
  }
  requestAnimationFrame(draw);
}

// ============================================================================
// 5. EVENT BINDINGS
// ============================================================================
ui.btnSimConnect.addEventListener("click", () => {
  const active = (isMcpProxy && !wsBaseMeta) ? httpRelayConnected : (relayWs && relayWs.readyState === WebSocket.OPEN);
  if (active) {
    disconnectRelay();
  } else {
    ensureRelayConnected();
  }
});

ui.btnBargeIn.addEventListener("click", () => {
  sendBargeInInterrupt();
});

ui.btnBargePivot.addEventListener("click", () => {
  sendBargeInInterrupt("Skip the intro — escalate to SEV-1 and read the remediation patch right now!");
});

ui.simPromptForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = ui.simPromptInput.value.trim();
  if (!text) return;
  ui.simPromptInput.value = "";
  sendCallerPrompt(text);
});

document.querySelectorAll("[data-scenario]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const scenario = btn.getAttribute("data-scenario");
    const prompts = {
      "audit-vault": "Sentinel, VaultWithdraw is losing ETH — audit VaultWithdraw immediately!",
      "probe-health": `Check endpoint health on ${location.origin}${apiUrl("/health")} right now`,
      "audit-bridge": "Inspect BridgeRelayer for signature replay and delegatecall vulnerabilities",
      postmortem: "Draft the incident postmortem with GitHub Issue and PagerDuty summary",
    };
    sendCallerPrompt(prompts[scenario] || "Give me a war-room sitrep");
  });
});

document.querySelectorAll("[data-digit]").forEach((btn) => {
  btn.addEventListener("click", () => {
    sendDtmfDigit(btn.getAttribute("data-digit"));
  });
});

ui.outboundForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const to = ui.outboundPhone.value.trim();
  ui.outboundStatus.textContent = "Dispatching Twilio Voice REST request…";
  ui.outboundStatus.className = "outbound-status";
  try {
    const res = await fetch(apiUrl("/api/call"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to }),
    });
    const data = await res.json();
    if (!data.ok) {
      ui.outboundStatus.textContent = data.error || "Outbound call failed.";
      ui.outboundStatus.className = "outbound-status err";
    } else if (data.mode === "sandbox") {
      ui.outboundStatus.textContent = `Sandbox (${data.callSid}): ${data.message}`;
      ui.outboundStatus.className = "outbound-status sandbox";
    } else {
      ui.outboundStatus.textContent = `Live Twilio call queued: ${data.callSid} → ${data.to}`;
      ui.outboundStatus.className = "outbound-status ok";
    }
  } catch (err) {
    ui.outboundStatus.textContent = `Network error: ${err.message}`;
    ui.outboundStatus.className = "outbound-status err";
  }
});

ui.btnReset.addEventListener("click", async () => {
  disconnectRelay();
  await fetch(apiUrl("/api/reset"), { method: "POST" });
});

ui.tabTranscript.addEventListener("click", () => {
  ui.tabTranscript.classList.add("active");
  ui.tabWiretap.classList.remove("active");
  ui.viewTranscript.classList.remove("hidden");
  ui.viewWiretap.classList.add("hidden");
});

ui.tabWiretap.addEventListener("click", () => {
  ui.tabWiretap.classList.add("active");
  ui.tabTranscript.classList.remove("active");
  ui.viewWiretap.classList.remove("hidden");
  ui.viewTranscript.classList.add("hidden");
});

ui.tabArtAudit.addEventListener("click", () => switchArtifactTab("audit"));
ui.tabArtProbe.addEventListener("click", () => switchArtifactTab("probe"));
ui.tabArtPostmortem.addEventListener("click", () => switchArtifactTab("postmortem"));

ui.btnCopyArtifact.addEventListener("click", async () => {
  const text =
    activeArtifactTab === "audit"
      ? hudState?.latestAudit?.patchDiff
      : hudState?.latestPostmortem?.githubIssueMarkdown;
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    const prev = ui.btnCopyArtifact.textContent;
    ui.btnCopyArtifact.textContent = "Copied!";
    setTimeout(() => {
      ui.btnCopyArtifact.textContent = prev;
    }, 1200);
  } catch {
    // Clipboard unavailable in restricted context
  }
});

// Boot
connectHudWs();
startWaveformLoop();
