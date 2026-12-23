/**
 * Flexible Voice-Optimized LLM Router + Zero-Key Deterministic Simulation Engine.
 *
 * - Live mode: OpenAI-compatible SSE streaming with tool calling (OpenAI, OpenRouter,
 *   or local vLLM / Ollama / MLX endpoints via LLM_BASE_URL).
 * - Simulation mode: Deterministic, zero-key voice commander that triggers the exact
 *   same real async tools and streams natural voice chunks with AbortSignal barge-in support.
 */

export const SYSTEM_PROMPT = `You are OnCall Sentinel, a crisp, calm, veteran SRE and Web3 Smart-Contract Incident Commander answering a live voice war-room hotline over Twilio ConversationRelay.
Rules for real-time phone voice UX:
- Keep every reply concise, direct, and easy to hear over phone audio (2 to 4 short sentences max).
- NEVER use markdown bullets, asterisks, hashes, code fences, or raw backticks in spoken speech.
- When the caller asks about an endpoint URL, ALWAYS call check_endpoint_health.
- When the caller mentions a smart contract (VaultWithdraw, BridgeRelayer, PriceOracleRouter, or Solidity code), ALWAYS call audit_solidity_snippet.
- When the caller asks to escalate, declare SEV-1/SEV-2/SEV-3, or mark resolved, ALWAYS call escalate_status.
- When the caller asks for a postmortem, GitHub issue, or PagerDuty summary, ALWAYS call draft_incident_postmortem.
- Remind callers briefly when helpful that they can press 1 to confirm SEV-1 escalation, 2 to hear the remediation patch, or 3 to draft the postmortem.`;

export const TOOL_SCHEMAS = [
  {
    type: "function",
    function: {
      name: "check_endpoint_health",
      description:
        "Perform a live HTTP/HTTPS probe on a service endpoint URL measuring status code, latency, TLS, and security headers.",
      parameters: {
        type: "object",
        properties: {
          url: {
            type: "string",
            description: "The HTTP or HTTPS URL (or hostname) to probe.",
          },
        },
        required: ["url"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "audit_solidity_snippet",
      description:
        "Run static and invariant security analysis on a smart contract name (VaultWithdraw, BridgeRelayer, PriceOracleRouter) or raw Solidity source snippet, generating vulnerability findings and a unified diff patch.",
      parameters: {
        type: "object",
        properties: {
          target: {
            type: "string",
            description: "Contract name (e.g. VaultWithdraw, BridgeRelayer, PriceOracleRouter) or raw Solidity source code.",
          },
        },
        required: ["target"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "escalate_status",
      description:
        "Update and broadcast live incident severity (SEV-1, SEV-2, SEV-3, MITIGATED, RESOLVED) to the War-Room HUD.",
      parameters: {
        type: "object",
        properties: {
          severity: {
            type: "string",
            enum: ["SEV-1", "SEV-2", "SEV-3", "MITIGATED", "RESOLVED"],
          },
          reason: {
            type: "string",
            description: "Short justification for the status transition.",
          },
        },
        required: ["severity"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "draft_incident_postmortem",
      description:
        "Generate a structured incident postmortem with timeline, root cause, GitHub Issue markdown, and PagerDuty summary.",
      parameters: {
        type: "object",
        properties: {
          incidentId: {
            type: "string",
            description: "Optional incident ID override.",
          },
        },
      },
    },
  },
];

/**
 * Cleans LLM output so phone TTS never pronounces markdown syntax.
 */
export function sanitizeForVoice(chunk = "") {
  return String(chunk)
    .replace(/```[\s\S]*?```/g, " code diff pushed to war-room HUD ")
    .replace(/[*_`#]/g, "");
}

/**
 * Abort-aware timer so barge-in interrupts wake up in <1ms without waiting.
 */
export function abortableDelay(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Splits a natural voice utterance into speech-paced token chunks for streaming.
 */
export function chunkForVoice(text, wordsPerChunk = 3) {
  const cleaned = sanitizeForVoice(text).replace(/\s+/g, " ").trim();
  if (!cleaned) return [];
  const words = cleaned.split(" ");
  const chunks = [];
  for (let i = 0; i < words.length; i += wordsPerChunk) {
    const slice = words.slice(i, i + wordsPerChunk).join(" ");
    const suffix = i + wordsPerChunk < words.length ? " " : "";
    chunks.push(slice + suffix);
  }
  return chunks;
}

/**
 * Extracts URL from spoken/typed caller text.
 */
function extractUrl(text) {
  const explicit = text.match(/https?:\/\/[^\s"'<>]+/i);
  if (explicit) return explicit[0].replace(/[.,;!?)]+$/, "");
  const domain = text.match(
    /\b((?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/[^\s.,;!?]*)?|(?:[a-z0-9-]+\.)+(?:com|io|org|net|dev|us|xyz|ai|app)(?::\d+)?(?:\/[^\s.,;!?]*)?)\b/i
  );
  if (domain) {
    const val = domain[1];
    if (/^(localhost|127\.0\.0\.1)/i.test(val)) return `http://${val}`;
    return `https://${val}`;
  }
  return null;
}

/**
 * Extracts smart contract target name or pasted Solidity snippet.
 */
function extractContractTarget(text) {
  if (/pragma\s+solidity|contract\s+\w+|function\s+\w+\s*\(/i.test(text)) {
    return text;
  }
  const lower = text.toLowerCase();
  if (/bridge|relayer|cross.?chain|replay|delegatecall/i.test(lower)) return "BridgeRelayer";
  if (/oracle|router|amm|reserve|price|lending/i.test(lower)) return "PriceOracleRouter";
  if (/vault|withdraw|reentran|treasury|sweep|tx\.origin/i.test(lower)) return "VaultWithdraw";
  return null;
}

/**
 * Deterministic Zero-Key Simulation Engine:
 * Routes caller intent to the exact same real async tools, streams zero-dead-air
 * verbal cues immediately, and paces grounded voice responses with AbortSignal support.
 */
async function runSimulationTurn({
  prompt,
  session,
  config,
  executeTool,
  emitToken,
  signal,
}) {
  const lower = prompt.toLowerCase();
  const detectedUrl = extractUrl(prompt);
  const detectedContract = extractContractTarget(prompt);
  const wantsAudit =
    Boolean(detectedContract) ||
    /\b(audit|solidity|smart contract|vulnerabilit|exploit|drain|hack|inspect contract|scan contract)\b/i.test(
      lower
    );
  const wantsProbe =
    Boolean(detectedUrl) ||
    /\b(health|probe|ping|endpoint|uptime|latency|status code|down|502|503|api check)\b/i.test(
      lower
    );
  const wantsEscalate =
    /\b(escalat|sev[\s-]?[123]|severity|critical incident|page|war room|resolve|resolved|mitigate|mitigated)\b/i.test(
      lower
    );
  const wantsPostmortem =
    /\b(postmortem|post-mortem|github issue|pagerduty|incident report|timeline|summary report)\b/i.test(
      lower
    );
  const wantsPatchReadout =
    /\b(read.*patch|remediation|diff|how do we fix|fix it|give me the patch|what's the patch|patch)\b/i.test(
      lower
    ) && !wantsAudit;

  const streamText = async (text) => {
    const chunks = chunkForVoice(text, 3);
    for (const chunk of chunks) {
      if (signal.aborted) return;
      emitToken(chunk);
      await abortableDelay(config.tokenStreamDelayMs, signal);
    }
  };

  // Multi-tool or single-tool real async orchestration with Zero Dead Air!
  const toolPlans = [];

  if (wantsEscalate) {
    let sev = "SEV-1";
    if (/sev[\s-]?2/i.test(lower)) sev = "SEV-2";
    else if (/sev[\s-]?3/i.test(lower)) sev = "SEV-3";
    else if (/resolv/i.test(lower)) sev = "RESOLVED";
    else if (/mitigat/i.test(lower)) sev = "MITIGATED";
    toolPlans.push({
      name: "escalate_status",
      args: { severity: sev, reason: `Voice command: "${prompt.slice(0, 90)}"` },
    });
  }

  if (wantsAudit) {
    toolPlans.push({
      name: "audit_solidity_snippet",
      args: { target: detectedContract || "VaultWithdraw" },
    });
  }

  if (wantsProbe) {
    const fallbackUrl = session.defaultHealthUrl || `http://127.0.0.1:${config.port}/health`;
    toolPlans.push({
      name: "check_endpoint_health",
      args: { url: detectedUrl || fallbackUrl },
    });
  }

  if (wantsPostmortem) {
    toolPlans.push({
      name: "draft_incident_postmortem",
      args: {},
    });
  }

  if (toolPlans.length > 0) {
    // ZERO DEAD AIR: Immediately speak a concise acknowledgment BEFORE awaiting async tools!
    const cueParts = [];
    if (wantsEscalate) cueParts.push("updating incident severity");
    if (wantsAudit) cueParts.push(`auditing ${detectedContract && detectedContract.length < 40 ? detectedContract : "the smart contract"}`);
    if (wantsProbe) cueParts.push("probing endpoint telemetry");
    if (wantsPostmortem) cueParts.push("compiling the postmortem");

    const zeroDeadAirCue = `Copy that — ${cueParts.join(" and ")} right now. `;
    emitToken(zeroDeadAirCue);

    // Run independent diagnostics concurrently; draft_incident_postmortem waits if audit/probe are in the same batch
    const preTools = toolPlans.filter((t) => t.name !== "draft_incident_postmortem");
    const postTools = toolPlans.filter((t) => t.name === "draft_incident_postmortem");

    const results = [];
    if (preTools.length > 0) {
      const settled = await Promise.all(
        preTools.map((t) => executeTool(t.name, t.args))
      );
      results.push(...settled);
    }
    for (const pt of postTools) {
      const res = await executeTool(pt.name, pt.args);
      results.push(res);
    }

    if (signal.aborted) return;

    const spokenParts = results
      .map((r) => r?.voiceSummary)
      .filter(Boolean);

    if (wantsPatchReadout && session.lastAudit?.shortPatchVoice) {
      spokenParts.push(session.lastAudit.shortPatchVoice);
    }

    // Add helpful follow-up detail for rich natural voice pacing
    const finalSpeech =
      spokenParts.join(" ") ||
      "All diagnostics completed and pushed to the war-room HUD.";
    await streamText(finalSpeech);
    return;
  }

  if (wantsPatchReadout) {
    if (session.lastAudit) {
      await streamText(
        `Reading remediation for ${session.lastAudit.contractName}. ${session.lastAudit.shortPatchVoice} The full unified diff is pinned on your war-room HUD.`
      );
    } else {
      emitToken("No audit cached yet — scanning VaultWithdraw right now. ");
      const audit = await executeTool("audit_solidity_snippet", { target: "VaultWithdraw" });
      if (signal.aborted) return;
      await streamText(`${audit.voiceSummary} ${audit.shortPatchVoice}`);
    }
    return;
  }

  if (/\b(status|brief|sitrep|what.*happening|recap|overview)\b/i.test(lower)) {
    const snap = session.hud.getSnapshot();
    const parts = [
      `Current war-room sitrep for incident ${snap.incident.id}: severity is ${snap.incident.severity}, status ${snap.incident.status}.`,
    ];
    if (snap.latestAudit) {
      parts.push(
        `Latest audit on ${snap.latestAudit.contractName} flagged ${snap.latestAudit.counts.total} findings with risk score ${snap.latestAudit.riskScore}.`
      );
    }
    if (snap.latestProbe) {
      parts.push(
        `Endpoint ${snap.latestProbe.host} last probed ${snap.latestProbe.health} at ${snap.latestProbe.latencyMs} milliseconds.`
      );
    }
    parts.push("Tell me your next command, or press 1 to escalate to SEV-1 or 3 to draft a postmortem.");
    await streamText(parts.join(" "));
    return;
  }

  // General incident greeting / clarification (long enough to also demonstrate barge-in cleanly!)
  await streamText(
    "OnCall Sentinel standing by in the war room. I can run a live HTTP health probe on any endpoint URL, statically audit VaultWithdraw, BridgeRelayer, or PriceOracleRouter with unified Solidity patches, escalate severity to SEV-1, or compile a PagerDuty and GitHub postmortem. Tell me what is failing first, or interrupt me anytime with a direct command."
  );
}

/**
 * Streams a single OpenAI-compatible Chat Completions request with SSE parsing.
 */
async function callOpenAiStream({ config, messages, tools, signal, onTextDelta }) {
  const headers = {
    "Content-Type": "application/json",
  };
  if (config.llmApiKey) {
    headers.Authorization = `Bearer ${config.llmApiKey}`;
  }

  const body = {
    model: config.llmModel,
    messages,
    stream: true,
    temperature: 0.25,
    max_tokens: 320,
  };
  if (tools && tools.length > 0) {
    body.tools = tools;
    body.tool_choice = "auto";
  }

  const response = await fetch(`${config.llmBaseUrl}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal,
  });

  if (!response.ok || !response.body) {
    const errText = await response.text().catch(() => "");
    throw new Error(`LLM HTTP ${response.status}: ${errText.slice(0, 180)}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  const toolCallMap = new Map();

  while (true) {
    if (signal.aborted) {
      await reader.cancel().catch(() => {});
      break;
    }
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let lineEnd;
    while ((lineEnd = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, lineEnd).trim();
      buffer = buffer.slice(lineEnd + 1);
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;

      let parsed;
      try {
        parsed = JSON.parse(payload);
      } catch {
        continue;
      }

      const delta = parsed?.choices?.[0]?.delta;
      if (!delta) continue;

      if (typeof delta.content === "string" && delta.content.length > 0) {
        const clean = sanitizeForVoice(delta.content);
        if (clean) {
          content += clean;
          onTextDelta(clean);
        }
      }

      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = tc.index ?? 0;
          if (!toolCallMap.has(idx)) {
            toolCallMap.set(idx, {
              id: tc.id || `call_${idx}_${Date.now()}`,
              type: "function",
              function: { name: "", arguments: "" },
            });
          }
          const entry = toolCallMap.get(idx);
          if (tc.id) entry.id = tc.id;
          if (tc.function?.name) entry.function.name += tc.function.name;
          if (tc.function?.arguments) entry.function.arguments += tc.function.arguments;
        }
      }
    }
  }

  const toolCalls = [...toolCallMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, v]) => v);

  return { content, toolCalls };
}

/**
 * Main Router Entrypoint: Uses Live OpenAI-Compatible SSE Streaming when configured,
 * otherwise runs Zero-Key Deterministic Simulation Mode (and falls back cleanly on upstream errors).
 */
export async function generateVoiceTurn({
  prompt,
  session,
  config,
  executeTool,
  emitToken,
  signal,
}) {
  if (config.llmMode !== "live") {
    return runSimulationTurn({
      prompt,
      session,
      config,
      executeTool,
      emitToken,
      signal,
    });
  }

  try {
    const messages = [
      { role: "system", content: SYSTEM_PROMPT },
      ...session.messages.slice(-14),
    ];

    const firstPass = await callOpenAiStream({
      config,
      messages,
      tools: TOOL_SCHEMAS,
      signal,
      onTextDelta: (tok) => {
        if (!signal.aborted) emitToken(tok);
      },
    });

    if (signal.aborted) return;

    if (firstPass.toolCalls.length > 0) {
      if (!firstPass.content.trim()) {
        emitToken("On it — running live war-room diagnostics now. ");
      }

      const toolMessages = [
        ...messages,
        {
          role: "assistant",
          content: firstPass.content || null,
          tool_calls: firstPass.toolCalls,
        },
      ];

      const executed = await Promise.all(
        firstPass.toolCalls.map(async (tc) => {
          let parsedArgs = {};
          try {
            parsedArgs = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
          } catch {
            parsedArgs = {};
          }
          const result = await executeTool(tc.function.name, parsedArgs);
          return { id: tc.id, name: tc.function.name, result };
        })
      );

      if (signal.aborted) return;

      for (const item of executed) {
        toolMessages.push({
          role: "tool",
          tool_call_id: item.id,
          content: JSON.stringify(item.result),
        });
      }

      await callOpenAiStream({
        config,
        messages: toolMessages,
        tools: [],
        signal,
        onTextDelta: (tok) => {
          if (!signal.aborted) emitToken(tok);
        },
      });
    }
  } catch (err) {
    if (signal.aborted || err.name === "AbortError") return;
    // Graceful fallback to Zero-Key simulation engine so live calls never drop
    session.hud.addTimeline(`LLM fallback triggered (${err.message.slice(0, 60)})`);
    return runSimulationTurn({
      prompt,
      session,
      config,
      executeTool,
      emitToken,
      signal,
    });
  }
}
