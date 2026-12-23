import crypto from "node:crypto";

function makeIncidentId() {
  const now = new Date();
  const y = now.getUTCFullYear();
  const suffix = crypto.randomBytes(2).toString("hex").toUpperCase();
  return `INC-${y}-${suffix}`;
}

export class WarRoomHud {
  constructor(config) {
    this.config = config;
    this.clients = new Set();
    this.reset();
  }

  reset() {
    const now = new Date().toISOString();
    this.state = {
      incident: {
        id: makeIncidentId(),
        title: "War-Room Hotline Ready",
        severity: "STANDBY",
        status: "MONITORING",
        targetContract: null,
        targetEndpoint: null,
        updatedAt: now,
        timeline: [
          {
            time: now,
            event: "OnCall Sentinel initialized — awaiting Twilio ConversationRelay call",
          },
        ],
      },
      activeCall: {
        connected: false,
        callSid: null,
        sessionId: null,
        from: null,
        to: null,
        startedAt: null,
        speaking: false,
        activeTurnId: null,
        bargeInCount: 0,
        lastInterrupt: null,
        activeToolsCount: 0,
        llmMode: this.config.llmMode,
      },
      transcript: [],
      tools: [],
      latestAudit: null,
      latestProbe: null,
      latestPostmortem: null,
      protocolLog: [],
    };

    this.broadcast({ type: "snapshot", data: this.getSnapshot() });
    return this.getSnapshot();
  }

  addClient(ws) {
    this.clients.add(ws);
    this._send(ws, {
      type: "snapshot",
      data: this.getSnapshot(),
      capabilities: this.getCapabilities(),
    });
    ws.on("close", () => {
      this.clients.delete(ws);
    });
  }

  getCapabilities() {
    return {
      llmMode: this.config.llmMode,
      llmModel: this.config.llmMode === "live" ? this.config.llmModel : "deterministic-warroom-sim",
      twilioConfigured: this.config.twilioConfigured,
      ttsProvider: this.config.ttsProvider,
      transcriptionProvider: this.config.transcriptionProvider,
      publicHost: this.config.publicHost || null,
    };
  }

  getSnapshot() {
    return {
      ...this.state,
      capabilities: this.getCapabilities(),
    };
  }

  _send(ws, payload) {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify(payload));
    }
  }

  broadcast(payload) {
    const encoded = JSON.stringify(payload);
    for (const ws of this.clients) {
      if (ws.readyState === 1) {
        ws.send(encoded);
      }
    }
  }

  addTimeline(event) {
    const entry = { time: new Date().toISOString(), event };
    this.state.incident.timeline.push(entry);
    if (this.state.incident.timeline.length > 50) {
      this.state.incident.timeline.shift();
    }
    this.state.incident.updatedAt = entry.time;
    return entry;
  }

  recordProtocolFrame(direction, frame) {
    const entry = {
      id: `pf-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      direction, // "inbound" (Twilio -> Server) | "outbound" (Server -> Twilio)
      frameType: frame?.type || "unknown",
      frame,
    };
    this.state.protocolLog.push(entry);
    if (this.state.protocolLog.length > 80) {
      this.state.protocolLog.shift();
    }
    this.broadcast({ type: "protocol_frame", data: entry });
  }

  setCallConnected(meta = {}) {
    const now = new Date().toISOString();
    this.state.activeCall = {
      ...this.state.activeCall,
      connected: true,
      callSid: meta.callSid || `CA_${crypto.randomBytes(6).toString("hex").toUpperCase()}`,
      sessionId: meta.sessionId || `VX_${crypto.randomBytes(6).toString("hex").toUpperCase()}`,
      from: meta.from || "+14155550199",
      to: meta.to || this.config.twilioPhoneNumber || "+18005550100",
      startedAt: now,
      speaking: false,
      activeTurnId: null,
      llmMode: this.config.llmMode,
    };
    if (this.state.incident.severity === "STANDBY") {
      this.state.incident.title = "Active Voice Incident Triage";
      this.state.incident.status = "TRIAGING";
    }
    this.addTimeline(
      `Voice call connected (${this.state.activeCall.callSid}) from ${this.state.activeCall.from}`
    );
    this.broadcast({
      type: "call_state",
      data: this.state.activeCall,
      incident: this.state.incident,
    });
  }

  setCallDisconnected(reason = "closed") {
    this.state.activeCall = {
      ...this.state.activeCall,
      connected: false,
      speaking: false,
      activeTurnId: null,
    };
    this.addTimeline(`Voice session ended (${reason})`);
    this.broadcast({
      type: "call_state",
      data: this.state.activeCall,
      incident: this.state.incident,
    });
  }

  setSpeaking(speaking, activeTurnId = null) {
    this.state.activeCall.speaking = speaking;
    this.state.activeCall.activeTurnId = speaking ? activeTurnId : null;
    this.broadcast({
      type: "call_state",
      data: this.state.activeCall,
    });
  }

  addTranscript({ id, turnId = null, role, text, streaming = false, meta = null }) {
    const item = {
      id: id || `tr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      turnId,
      role, // "caller" | "agent" | "system" | "dtmf"
      text,
      streaming,
      interrupted: false,
      interruptedAtText: null,
      meta,
      timestamp: new Date().toISOString(),
    };
    this.state.transcript.push(item);
    if (this.state.transcript.length > 100) {
      this.state.transcript.shift();
    }
    this.broadcast({ type: "transcript_add", data: item });
    return item;
  }

  appendTranscriptDelta(id, token) {
    const entry = this.state.transcript.find((t) => t.id === id);
    if (!entry) return;
    entry.text += token;
    this.broadcast({
      type: "transcript_delta",
      data: { id, token, text: entry.text },
    });
  }

  completeTranscript(id, { interrupted = false, interruptReason = null, interruptedAtText = null } = {}) {
    const entry = this.state.transcript.find((t) => t.id === id);
    if (!entry) return;
    entry.streaming = false;
    if (interrupted) {
      entry.interrupted = true;
      entry.interruptReason = interruptReason || "barge-in";
      entry.interruptedAtText = interruptedAtText || entry.text;
    }
    this.broadcast({
      type: "transcript_complete",
      data: entry,
    });
  }

  recordBargeIn({ utteranceUntilInterrupt, durationUntilInterruptMs, abortedTurnId, activeBackgroundTools }) {
    this.state.activeCall.bargeInCount += 1;
    this.state.activeCall.speaking = false;
    this.state.activeCall.lastInterrupt = {
      utteranceUntilInterrupt: utteranceUntilInterrupt || "",
      durationUntilInterruptMs: durationUntilInterruptMs || null,
      abortedTurnId,
      activeBackgroundTools,
      timestamp: new Date().toISOString(),
    };
    this.addTimeline(
      `Caller barge-in interrupt (#${this.state.activeCall.bargeInCount}) — aborted speech stream cleanly`
    );
    this.broadcast({
      type: "barge_in",
      data: this.state.activeCall.lastInterrupt,
      activeCall: this.state.activeCall,
      incident: this.state.incident,
    });
  }

  recordDtmf(digit, actionSummary) {
    this.addTimeline(`DTMF keypad '${digit}' — ${actionSummary}`);
    const entry = this.addTranscript({
      role: "dtmf",
      text: `Keypad [${digit}] — ${actionSummary}`,
      meta: { digit },
    });
    this.broadcast({
      type: "dtmf",
      data: { digit, actionSummary, transcriptId: entry.id, timestamp: entry.timestamp },
      incident: this.state.incident,
    });
  }

  startTool(name, args) {
    const tool = {
      id: `tool-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name,
      args,
      status: "running",
      startedAt: new Date().toISOString(),
      durationMs: null,
      summary: "Executing async check…",
      result: null,
    };
    this.state.tools.unshift(tool);
    if (this.state.tools.length > 30) {
      this.state.tools.pop();
    }
    this.state.activeCall.activeToolsCount = this.state.tools.filter(
      (t) => t.status === "running"
    ).length;
    this.broadcast({
      type: "tool_start",
      data: tool,
      activeToolsCount: this.state.activeCall.activeToolsCount,
    });
    return tool;
  }

  completeTool(id, { status = "completed", durationMs, summary, result }) {
    const tool = this.state.tools.find((t) => t.id === id);
    if (!tool) return null;
    tool.status = status;
    tool.durationMs = durationMs;
    tool.summary = summary;
    tool.result = result;
    tool.completedAt = new Date().toISOString();

    this.state.activeCall.activeToolsCount = this.state.tools.filter(
      (t) => t.status === "running"
    ).length;

    this.addTimeline(`Tool ${tool.name} (${durationMs}ms): ${summary}`);
    this.broadcast({
      type: "tool_complete",
      data: tool,
      activeToolsCount: this.state.activeCall.activeToolsCount,
      incident: this.state.incident,
    });
    return tool;
  }

  setAudit(auditResult) {
    this.state.latestAudit = auditResult;
    this.state.incident.targetContract = auditResult.contractName;
    if (
      auditResult.overallSeverity === "CRITICAL" &&
      this.state.incident.severity === "STANDBY"
    ) {
      this.state.incident.severity = "SEV-2";
      this.state.incident.title = `Vulnerable Contract: ${auditResult.contractName}`;
    }
    this.broadcast({
      type: "audit_ready",
      data: auditResult,
      incident: this.state.incident,
    });
  }

  setProbe(probeResult) {
    this.state.latestProbe = probeResult;
    this.state.incident.targetEndpoint = probeResult.url;
    if (
      probeResult.health === "CRITICAL" &&
      this.state.incident.severity === "STANDBY"
    ) {
      this.state.incident.severity = "SEV-1";
      this.state.incident.title = `Endpoint Outage: ${probeResult.host}`;
    }
    this.broadcast({
      type: "probe_ready",
      data: probeResult,
      incident: this.state.incident,
    });
  }

  setPostmortem(postmortem) {
    this.state.latestPostmortem = postmortem;
    this.broadcast({
      type: "postmortem_ready",
      data: postmortem,
      incident: this.state.incident,
    });
  }

  updateIncident({ severity, status, title, note }) {
    if (severity) this.state.incident.severity = severity;
    if (status) this.state.incident.status = status;
    if (title) this.state.incident.title = title;
    if (note) this.addTimeline(note);
    this.state.incident.updatedAt = new Date().toISOString();
    this.broadcast({
      type: "incident_update",
      data: this.state.incident,
    });
    return this.state.incident;
  }
}
