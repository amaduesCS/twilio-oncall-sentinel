import {
  auditSoliditySnippet,
  checkEndpointHealth,
  draftIncidentPostmortem,
  escalateStatus,
} from "./tools.mjs";
import { abortableDelay, chunkForVoice, generateVoiceTurn } from "./llm.mjs";

/**
 * Twilio ConversationRelay WebSocket Protocol Handler
 *
 * Inbound JSON frames handled:
 *  - setup     { type: "setup", callSid, sessionId, from, to, customParameters, ... }
 *  - prompt    { type: "prompt", voicePrompt, lang, last }
 *  - interrupt { type: "interrupt", utteranceUntilInterrupt, durationUntilInterruptMs }
 *  - dtmf      { type: "dtmf", digit }
 *  - error     { type: "error", description }
 *
 * Outbound JSON frames emitted:
 *  - text      { type: "text", token, last, interruptible? }
 *  - end       { type: "end", handoffData? }
 */
export function attachConversationRelay(ws, { config, hud, defaultHealthUrl }) {
  const session = {
    callSid: null,
    sessionId: null,
    from: null,
    to: null,
    messages: [],
    activeTurn: null, // { id, transcriptId, abortController, spokenText, startedAt }
    backgroundTools: new Map(), // toolId -> Promise (survives speech barge-in!)
    lastAudit: null,
    lastProbe: null,
    lastPostmortem: null,
    defaultHealthUrl,
    hud,
    turnCounter: 0,
  };

  function sendFrame(frame) {
    if (ws.readyState !== 1) return false;
    ws.send(JSON.stringify(frame));
    hud.recordProtocolFrame("outbound", frame);
    return true;
  }

  function abortActiveTurn(reason = "barge-in", utteranceUntilInterrupt = null) {
    const turn = session.activeTurn;
    if (!turn) return null;
    session.activeTurn = null;
    if (!turn.abortController.signal.aborted) {
      turn.abortController.abort(reason);
    }
    const heardText =
      typeof utteranceUntilInterrupt === "string" && utteranceUntilInterrupt.trim().length > 0
        ? utteranceUntilInterrupt.trim()
        : turn.spokenText.trim();

    hud.completeTranscript(turn.transcriptId, {
      interrupted: true,
      interruptReason: reason,
      interruptedAtText: heardText,
    });
    hud.setSpeaking(false, null);

    if (heardText) {
      session.messages.push({
        role: "assistant",
        content: `${heardText} [interrupted by caller]`,
      });
    }
    return { abortedTurnId: turn.id, heardText };
  }

  /**
   * Executes an async war-room tool independently of the speech stream's AbortController,
   * so mid-sentence barge-in interrupts cancel speech immediately WITHOUT killing
   * in-flight health probes or Solidity audits!
   */
  async function executeTool(name, args = {}) {
    const toolRecord = hud.startTool(name, args);
    const started = performance.now();

    const promise = (async () => {
      try {
        let result;
        let summary = "";

        if (name === "check_endpoint_health") {
          result = await checkEndpointHealth(args.url || session.defaultHealthUrl);
          session.lastProbe = result;
          hud.setProbe(result);
          summary = `${result.health} — HTTP ${result.statusCode} (${result.latencyMs}ms) ${result.host}`;
        } else if (name === "audit_solidity_snippet") {
          result = await auditSoliditySnippet(args.target || "VaultWithdraw");
          session.lastAudit = result;
          hud.setAudit(result);
          summary = `${result.contractName}: ${result.counts.total} findings (${result.overallSeverity}, score ${result.riskScore}/100)`;
        } else if (name === "escalate_status") {
          result = await escalateStatus({
            severity: args.severity || "SEV-1",
            reason: args.reason || "",
            hud,
            callSid: session.callSid,
          });
          summary = `${result.incidentId} → ${result.severity} (${result.status})`;
        } else if (name === "draft_incident_postmortem") {
          result = await draftIncidentPostmortem({
            incidentId: args.incidentId,
            hud,
          });
          session.lastPostmortem = result;
          summary = `Drafted ${result.incidentId} postmortem (GitHub + PagerDuty ready)`;
        } else {
          throw new Error(`Unknown tool: ${name}`);
        }

        const durationMs = Math.max(1, Math.round(performance.now() - started));
        hud.completeTool(toolRecord.id, {
          status: "completed",
          durationMs,
          summary,
          result,
        });
        return result;
      } catch (err) {
        const durationMs = Math.max(1, Math.round(performance.now() - started));
        hud.completeTool(toolRecord.id, {
          status: "error",
          durationMs,
          summary: err.message,
          result: { error: err.message },
        });
        return { error: err.message, voiceSummary: `Tool ${name} hit an error: ${err.message}.` };
      } finally {
        session.backgroundTools.delete(toolRecord.id);
      }
    })();

    session.backgroundTools.set(toolRecord.id, promise);
    return promise;
  }

  /**
   * Starts a cancellable agent speaking turn over ConversationRelay.
   */
  function startSpeakingTurn(runTurnFn) {
    if (session.activeTurn) {
      abortActiveTurn("superseded");
    }

    const turnId = `turn-${++session.turnCounter}`;
    const abortController = new AbortController();
    const transcriptEntry = hud.addTranscript({
      turnId,
      role: "agent",
      text: "",
      streaming: true,
    });

    const turn = {
      id: turnId,
      transcriptId: transcriptEntry.id,
      abortController,
      spokenText: "",
      startedAt: Date.now(),
    };
    session.activeTurn = turn;
    hud.setSpeaking(true, turnId);

    const emitToken = (token) => {
      if (abortController.signal.aborted || session.activeTurn?.id !== turnId) {
        return false;
      }
      if (!token) return true;
      turn.spokenText += token;
      hud.appendTranscriptDelta(turn.transcriptId, token);
      return sendFrame({
        type: "text",
        token,
        last: false,
      });
    };

    (async () => {
      try {
        const turnOutcome = await runTurnFn({ emitToken, signal: abortController.signal });
        if (!abortController.signal.aborted && session.activeTurn?.id === turnId) {
          sendFrame({
            type: "text",
            token: "",
            last: true,
          });
          hud.completeTranscript(turn.transcriptId, { interrupted: false });
          hud.setSpeaking(false, null);
          session.activeTurn = null;
          if (turn.spokenText.trim()) {
            session.messages.push({
              role: "assistant",
              content: turn.spokenText.trim(),
            });
          }
          if (turnOutcome?.endCall) {
            sendFrame({
              type: "end",
              handoffData: turnOutcome.handoffData,
            });
          }
        }
      } catch (err) {
        if (err?.name !== "AbortError" && !abortController.signal.aborted) {
          emitToken("I hit a transient snag processing that — repeat your last command.");
          sendFrame({ type: "text", token: "", last: true });
          hud.completeTranscript(turn.transcriptId, { interrupted: false });
          hud.setSpeaking(false, null);
          session.activeTurn = null;
        }
      }
    })();

    return turn;
  }

  async function streamUtterance(text, emitToken, signal) {
    const chunks = chunkForVoice(text, 3);
    for (const chunk of chunks) {
      if (signal.aborted) return;
      emitToken(chunk);
      await abortableDelay(config.tokenStreamDelayMs, signal);
    }
  }

  function handleSetup(msg) {
    session.callSid = msg.callSid || `CA_${Date.now()}`;
    session.sessionId = msg.sessionId || `VX_${Date.now()}`;
    session.from = msg.from || "+14155550199";
    session.to = msg.to || config.twilioPhoneNumber || "+18005550100";
    hud.setCallConnected({
      callSid: session.callSid,
      sessionId: session.sessionId,
      from: session.from,
      to: session.to,
    });
    hud.addTranscript({
      role: "system",
      text: `Twilio ConversationRelay connected (${session.callSid}) — Welcome greeting active.`,
    });
  }

  function handlePrompt(msg) {
    const voicePrompt = String(msg.voicePrompt ?? msg.text ?? "").trim();
    if (!voicePrompt) return;

    if (!session.callSid) {
      handleSetup({ callSid: `CA_AUTO_${Date.now()}` });
    }

    session.messages.push({ role: "user", content: voicePrompt });
    hud.addTranscript({
      role: "caller",
      text: voicePrompt,
    });

    startSpeakingTurn(async ({ emitToken, signal }) => {
      await generateVoiceTurn({
        prompt: voicePrompt,
        session,
        config,
        executeTool,
        emitToken,
        signal,
      });
    });
  }

  function handleInterrupt(msg) {
    const utteranceUntilInterrupt =
      typeof msg.utteranceUntilInterrupt === "string" ? msg.utteranceUntilInterrupt : "";
    const durationUntilInterruptMs =
      typeof msg.durationUntilInterruptMs === "number" ? msg.durationUntilInterruptMs : null;

    const aborted = abortActiveTurn("barge-in", utteranceUntilInterrupt);
    hud.recordBargeIn({
      utteranceUntilInterrupt: utteranceUntilInterrupt || aborted?.heardText || "",
      durationUntilInterruptMs,
      abortedTurnId: aborted?.abortedTurnId || null,
      activeBackgroundTools: session.backgroundTools.size,
    });
  }

  function handleDtmf(msg) {
    const digit = String(msg.digit ?? "").trim();
    if (!digit) return;

    // Keypad input interrupts ongoing speech cleanly
    if (session.activeTurn) {
      abortActiveTurn("dtmf");
    }

    if (digit === "1") {
      hud.recordDtmf("1", "Confirm SEV-1 Escalation");
      startSpeakingTurn(async ({ emitToken, signal }) => {
        emitToken("Digit one received. ");
        const res = await executeTool("escalate_status", {
          severity: "SEV-1",
          reason: "Confirmed via DTMF keypad 1",
        });
        if (signal.aborted) return;
        await streamUtterance(res.voiceSummary, emitToken, signal);
      });
      return;
    }

    if (digit === "2") {
      hud.recordDtmf("2", "Read Solidity Remediation Diff");
      startSpeakingTurn(async ({ emitToken, signal }) => {
        if (!session.lastAudit) {
          emitToken("Digit two received — running VaultWithdraw audit to prepare remediation diff. ");
          await executeTool("audit_solidity_snippet", { target: "VaultWithdraw" });
          if (signal.aborted) return;
        } else {
          emitToken("Digit two received — reading remediation patch. ");
        }
        const audit = session.lastAudit;
        await streamUtterance(
          `${audit.contractName} remediation: ${audit.shortPatchVoice} Full unified diff is ready to copy on the war-room HUD.`,
          emitToken,
          signal
        );
      });
      return;
    }

    if (digit === "3") {
      hud.recordDtmf("3", "Draft Incident Postmortem");
      startSpeakingTurn(async ({ emitToken, signal }) => {
        emitToken("Digit three received — generating incident postmortem now. ");
        const pm = await executeTool("draft_incident_postmortem", {});
        if (signal.aborted) return;
        await streamUtterance(pm.voiceSummary, emitToken, signal);
      });
      return;
    }

    if (digit === "4") {
      hud.recordDtmf("4", "Live Endpoint Health Probe");
      startSpeakingTurn(async ({ emitToken, signal }) => {
        const target = session.lastProbe?.url || session.defaultHealthUrl;
        emitToken("Digit four received — probing endpoint health now. ");
        const probe = await executeTool("check_endpoint_health", { url: target });
        if (signal.aborted) return;
        await streamUtterance(probe.voiceSummary, emitToken, signal);
      });
      return;
    }

    if (digit === "0" || digit === "9") {
      hud.recordDtmf(digit, "End Call & Handoff");
      startSpeakingTurn(async ({ emitToken, signal }) => {
        await streamUtterance(
          "Signing off OnCall Sentinel. All audit patches and postmortem artifacts remain saved on your war-room HUD. Stay safe.",
          emitToken,
          signal
        );
        if (!signal.aborted) {
          const snap = hud.getSnapshot();
          return {
            endCall: true,
            handoffData: JSON.stringify({
              incidentId: snap.incident.id,
              severity: snap.incident.severity,
              reason: "caller_dtmf_end",
            }),
          };
        }
      });
      return;
    }

    hud.recordDtmf(digit, "Keypad Menu");
    startSpeakingTurn(async ({ emitToken, signal }) => {
      await streamUtterance(
        `Digit ${digit} received. Keypad shortcuts: press 1 for SEV-1 escalation, 2 for the Solidity remediation patch, 3 to draft the postmortem, 4 to probe endpoint health, or 0 to end the call.`,
        emitToken,
        signal
      );
    });
  }

  function handleError(msg) {
    const description = msg.description || "Unknown ConversationRelay error";
    hud.addTimeline(`ConversationRelay protocol error: ${description}`);
    hud.addTranscript({
      role: "system",
      text: `Protocol error reported by Twilio: ${description}`,
    });
  }

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString("utf8"));
    } catch {
      hud.recordProtocolFrame("inbound", { type: "invalid_json", raw: raw.toString("utf8").slice(0, 120) });
      return;
    }

    hud.recordProtocolFrame("inbound", msg);

    switch (msg.type) {
      case "setup":
        handleSetup(msg);
        break;
      case "prompt":
        handlePrompt(msg);
        break;
      case "interrupt":
        handleInterrupt(msg);
        break;
      case "dtmf":
        handleDtmf(msg);
        break;
      case "error":
        handleError(msg);
        break;
      default:
        hud.addTimeline(`Unhandled ConversationRelay message type: ${msg.type}`);
        break;
    }
  });

  ws.on("close", () => {
    abortActiveTurn("socket_closed");
    hud.setCallDisconnected("websocket_closed");
  });

  return session;
}
