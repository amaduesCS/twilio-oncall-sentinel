import { resolveContractTarget } from "./contracts.mjs";

/**
 * Tool 1: Live HTTP/HTTPS Endpoint Health Probe
 * Performs a real network request measuring status, latency, TLS, security headers,
 * and JSON health payload cues.
 */
export async function checkEndpointHealth(rawUrl) {
  let target = String(rawUrl || "").trim();
  if (!target) {
    throw new Error("Missing endpoint URL to probe.");
  }

  // Strip trailing punctuation often appended by STT transcription
  target = target.replace(/[.,;!?)]+$/, "");
  if (!/^https?:\/\//i.test(target)) {
    target = `https://${target}`;
  }

  let parsed;
  try {
    parsed = new URL(target);
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported protocol: ${parsed.protocol}`);
  }

  const started = performance.now();
  try {
    const response = await fetch(parsed.toString(), {
      method: "GET",
      redirect: "follow",
      signal: AbortSignal.timeout(5500),
      headers: {
        "User-Agent": "OnCall-Sentinel/1.0 (Twilio-Voice-WarRoom)",
        Accept: "application/json, text/plain, text/html;q=0.8, */*;q=0.5",
      },
    });
    const latencyMs = Math.round(performance.now() - started);
    const contentType = response.headers.get("content-type") || "unknown";
    const hsts = response.headers.get("strict-transport-security");
    const csp = response.headers.get("content-security-policy");
    const xcto = response.headers.get("x-content-type-options");
    const serverHeader = response.headers.get("server") || "hidden";
    const cacheControl = response.headers.get("cache-control") || "none";
    const isHttps = response.url.startsWith("https://");

    let bodyPreview = "";
    let bodyHealthStatus = null;
    try {
      const text = await response.text();
      bodyPreview = text.slice(0, 220).replace(/\s+/g, " ").trim();
      if (contentType.includes("json")) {
        const parsedJson = JSON.parse(text);
        bodyHealthStatus =
          parsedJson.status || parsedJson.health || (parsedJson.ok ? "ok" : null);
      }
    } catch {
      // Ignore body read/parse errors
    }

    const warnings = [];
    if (!isHttps) warnings.push("Plaintext HTTP (no TLS)");
    if (isHttps && !hsts) warnings.push("Missing HSTS header");
    if (!xcto) warnings.push("Missing X-Content-Type-Options");
    if (latencyMs > 800) warnings.push(`Elevated latency (${latencyMs}ms)`);
    if (response.status >= 400 && response.status < 500) {
      warnings.push(`Client error HTTP ${response.status}`);
    }

    let health = "HEALTHY";
    if (response.status >= 500) {
      health = "CRITICAL";
    } else if (response.status >= 400 || latencyMs > 1200) {
      health = "DEGRADED";
    } else if (warnings.length >= 2 && isHttps) {
      health = "HEALTHY_WITH_WARNINGS";
    }

    const tlsNote = isHttps
      ? hsts
        ? "TLS active with HSTS"
        : "TLS active, missing HSTS"
      : "plain HTTP without TLS";

    const voiceSummary =
      health === "CRITICAL"
        ? `Endpoint ${parsed.host} is critical: returned HTTP ${response.status} in ${latencyMs} milliseconds.`
        : health === "DEGRADED"
          ? `Endpoint ${parsed.host} is degraded: HTTP ${response.status} with ${latencyMs} milliseconds latency.`
          : `Endpoint ${parsed.host} is healthy: HTTP ${response.status} in ${latencyMs} milliseconds, ${tlsNote}.`;

    return {
      url: parsed.toString(),
      finalUrl: response.url,
      host: parsed.host,
      statusCode: response.status,
      statusText: response.statusText,
      ok: response.ok,
      latencyMs,
      health,
      tls: isHttps,
      redirected: response.redirected,
      bodyHealthStatus,
      bodyPreview,
      headers: {
        contentType,
        server: serverHeader,
        hsts: Boolean(hsts),
        csp: Boolean(csp),
        xContentTypeOptions: Boolean(xcto),
        cacheControl,
      },
      warnings,
      checkedAt: new Date().toISOString(),
      voiceSummary,
    };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - started);
    const reason = err.name === "TimeoutError" ? "Request timed out after 5.5s" : err.message;
    return {
      url: parsed.toString(),
      finalUrl: parsed.toString(),
      host: parsed.host,
      statusCode: 0,
      statusText: "UNREACHABLE",
      ok: false,
      latencyMs,
      health: "CRITICAL",
      tls: parsed.protocol === "https:",
      redirected: false,
      bodyHealthStatus: null,
      bodyPreview: "",
      headers: {
        contentType: "none",
        server: "unreachable",
        hsts: false,
        csp: false,
        xContentTypeOptions: false,
        cacheControl: "none",
      },
      warnings: [reason],
      error: reason,
      checkedAt: new Date().toISOString(),
      voiceSummary: `Endpoint ${parsed.host} is unreachable after ${latencyMs} milliseconds: ${reason}.`,
    };
  }
}

/**
 * Helper: Find line number (1-indexed) of a regex match inside source text.
 */
function findLineNumber(source, index) {
  return source.slice(0, index).split("\n").length;
}

/**
 * Helper: Extract top-level Solidity functions with line bounds for invariant checks.
 */
function parseFunctions(source) {
  const functions = [];
  const fnRegex = /function\s+(\w+)\s*\([^)]*\)[^{;]*\{/g;
  let match;
  while ((match = fnRegex.exec(source)) !== null) {
    const name = match[1];
    const signatureLine = source.slice(match.index, fnRegex.lastIndex);
    const startIndex = match.index;
    const bodyStart = fnRegex.lastIndex;
    let depth = 1;
    let idx = bodyStart;
    while (idx < source.length && depth > 0) {
      if (source[idx] === "{") depth++;
      else if (source[idx] === "}") depth--;
      idx++;
    }
    const body = source.slice(bodyStart, Math.max(bodyStart, idx - 1));
    functions.push({
      name,
      signature: signatureLine,
      body,
      startLine: findLineNumber(source, startIndex),
      fullBlock: source.slice(startIndex, idx),
    });
  }
  return functions;
}

/**
 * Tool 2: Static & Invariant Solidity Security Analyzer + Unified Patch Generator
 */
export async function auditSoliditySnippet(targetInput = "VaultWithdraw") {
  const contract = resolveContractTarget(targetInput);
  const source = contract.source;
  const lines = source.split("\n");
  const functions = parseFunctions(source);
  const findings = [];
  const patchLines = [];

  // 1. Reentrancy / Checks-Effects-Interactions (SWC-107)
  for (const fn of functions) {
    const extCallMatch = fn.body.match(/\.(call\s*\{[^}]*value\s*:|call\.value\s*\()/);
    const stateMutationAfterCall = extCallMatch
      ? fn.body.slice(extCallMatch.index).match(/\b(\w+)\s*\[[^\]]+\]\s*(-=|=)/)
      : null;
    const hasGuard = /\bnonReentrant\b/i.test(fn.signature);

    if (extCallMatch && stateMutationAfterCall && !hasGuard) {
      const callLine = fn.startLine + findLineNumber(fn.body, extCallMatch.index) - 1;
      findings.push({
        id: `F-${findings.length + 1}`,
        swc: "SWC-107",
        title: `Classic Reentrancy in ${fn.name}()`,
        severity: "CRITICAL",
        line: callLine,
        evidence: (lines[callLine - 1] || "").trim(),
        invariantBroken:
          "Checks-Effects-Interactions violated: ETH external call executes before balance state decrement.",
        recommendation:
          "Apply ReentrancyGuard (nonReentrant) and decrement balances[msg.sender] strictly BEFORE msg.sender.call{value: amount}(\"\").",
      });
      patchLines.push(
        `@@ -${fn.startLine},6 +${fn.startLine},7 @@`,
        `-    function ${fn.name}(uint256 amount) external {`,
        `+    function ${fn.name}(uint256 amount) external nonReentrant {`,
        `         require(balances[msg.sender] >= amount, "insufficient");`,
        `+        balances[msg.sender] -= amount;`,
        `         (bool ok, ) = msg.sender.call{value: amount}("");`,
        `         require(ok, "transfer failed");`,
        `-        balances[msg.sender] -= amount;`,
        `     }`
      );
    }
  }

  // 2. tx.origin Authentication Flaw (SWC-115)
  const txOriginRegex = /tx\.origin\s*==|==\s*tx\.origin/g;
  let m;
  while ((m = txOriginRegex.exec(source)) !== null) {
    const lineNo = findLineNumber(source, m.index);
    const rawLine = lines[lineNo - 1] || "";
    findings.push({
      id: `F-${findings.length + 1}`,
      swc: "SWC-115",
      title: "Phishing-Vulnerable tx.origin Authorization",
      severity: "HIGH",
      line: lineNo,
      evidence: rawLine.trim(),
      invariantBroken:
        "Caller identity invariant broken: intermediate malicious contracts inherit owner's tx.origin.",
      recommendation: "Replace tx.origin with msg.sender and enforce role-based access control.",
    });
    patchLines.push(
      `@@ -${lineNo},1 +${lineNo},1 @@`,
      `-${rawLine}`,
      `+${rawLine.replace(/tx\.origin/g, "msg.sender")}`
    );
  }

  // 3. Unchecked Low-Level Call / Send / Delegatecall (SWC-104)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (
      /\.(send|delegatecall|call)\s*\(/.test(line) &&
      !/(\(bool\s+\w+|bool\s+\w+\s*=|require\s*\()/.test(line)
    ) {
      const isDelegate = /\.delegatecall\s*\(/.test(line);
      findings.push({
        id: `F-${findings.length + 1}`,
        swc: isDelegate ? "SWC-112" : "SWC-104",
        title: isDelegate
          ? "Unchecked Arbitrary delegatecall Execution"
          : "Unchecked Low-Level External Call Return Value",
        severity: isDelegate ? "CRITICAL" : "MEDIUM",
        line: i + 1,
        evidence: line.trim(),
        invariantBroken: isDelegate
          ? "Storage slot & execution-context isolation broken: untrusted target can overwrite contract storage or selfdestruct."
          : "Silent transfer failure: return boolean is discarded, allowing inconsistent accounting.",
        recommendation: isDelegate
          ? "Restrict target against an immutable allowlist, avoid delegatecall on arbitrary payloads, and assert (bool ok,) = ...; require(ok)."
          : "Check return value explicitly with (bool ok, ) = to.call{value: ...}(\"\"); require(ok, \"sweep failed\");",
      });
      if (isDelegate) {
        patchLines.push(
          `@@ -${i + 1},1 +${i + 1},3 @@`,
          `-${line}`,
          `+        require(allowedTargets[target], "target not allowlisted");`,
          `+        (bool ok, ) = target.call(payload);`,
          `+        require(ok, "execution failed");`
        );
      } else {
        patchLines.push(
          `@@ -${i + 1},1 +${i + 1},2 @@`,
          `-${line}`,
          `+        (bool swept, ) = to.call{value: address(this).balance}("");`,
          `+        require(swept, "sweep failed");`
        );
      }
    }
  }

  // 4. Signature Replay / Missing Nonce & ChainID (SWC-121)
  const ecrecoverMatch = source.match(/\becrecover\s*\(/);
  if (ecrecoverMatch) {
    const hasNonce = /\bnonces?\b|\busedDigests?\b|\bexecuted\b/i.test(source);
    const hasChainId = /\bblock\.chainid\b|\bDOMAIN_SEPARATOR\b/i.test(source);
    if (!hasNonce || !hasChainId) {
      const lineNo = findLineNumber(source, ecrecoverMatch.index);
      findings.push({
        id: `F-${findings.length + 1}`,
        swc: "SWC-121",
        title: "Cross-Chain & Same-Chain Signature Replay",
        severity: "CRITICAL",
        line: lineNo,
        evidence: (lines[lineNo - 1] || "").trim(),
        invariantBroken:
          "Single-use signature invariant broken: digest omits nonce tracking and EIP-712 chainId domain separation.",
        recommendation:
          "Hash block.chainid, address(this), and monotonically increasing nonce; verify recovered != address(0) and mark digest consumed.",
      });
      patchLines.push(
        `@@ -${Math.max(1, lineNo - 1)},2 +${Math.max(1, lineNo - 1)},5 @@`,
        `-        bytes32 digest = keccak256(abi.encodePacked(target, payload));`,
        `+        bytes32 digest = keccak256(abi.encode(block.chainid, address(this), target, payload, nonce));`,
        `+        require(!usedDigests[digest], "replayed sig");`,
        `+        usedDigests[digest] = true;`,
        `         address recovered = ecrecover(digest, v, r, s);`,
        `+        require(recovered != address(0) && recovered == relayerSigner, "bad sig");`
      );
    }
  }

  // 5. Spot-Reserve AMM Oracle Manipulation (DeFi Invariant)
  const reserveMatch = source.match(/\bgetReserves\s*\(\)|\bslot0\s*\(\)/);
  if (reserveMatch && !/\bobserve\s*\(|\blatestRoundData\s*\(/i.test(source)) {
    const lineNo = findLineNumber(source, reserveMatch.index);
    findings.push({
      id: `F-${findings.length + 1}`,
      swc: "DEFI-ORACLE-01",
      title: "Flash-Loan Manipulable Spot Reserve Price Oracle",
      severity: "CRITICAL",
      line: lineNo,
      evidence: (lines[lineNo - 1] || "").trim(),
      invariantBroken:
        "Price integrity invariant violated: single-block AMM spot reserves can be skewed atomically via flash loan.",
      recommendation:
        "Replace spot getReserves() pricing with Chainlink latestRoundData() (plus staleness & >0 checks) or Uniswap v3 30-min TWAP.",
    });
    patchLines.push(
      `@@ -${lineNo},2 +${lineNo},4 @@`,
      `-        (uint112 r0, uint112 r1, ) = pair.getReserves();`,
      `-        return (uint256(r1) * 1e18) / uint256(r0);`,
      `+        (, int256 answer, , uint256 updatedAt, ) = priceFeed.latestRoundData();`,
      `+        require(answer > 0 && block.timestamp - updatedAt <= 3600, "stale oracle");`,
      `+        return uint256(answer) * 1e10;`
    );
  }

  // 6. Missing Access Control on Privileged Admin Mutators (SWC-105)
  for (const fn of functions) {
    const privilegedName = /^(set|update|upgrade|pause|unpause|mint|burn|sweep|withdrawAll|kill)/i.test(
      fn.name
    );
    const isExternalOrPublic = /\b(external|public)\b/.test(fn.signature);
    const hasAccessControl =
      /\bonlyOwner\b|\bonlyRole\b|\bonlyAdmin\b|require\s*\(\s*(msg\.sender|tx\.origin)\s*==/i.test(
        fn.signature + fn.body
      );
    if (privilegedName && isExternalOrPublic && !hasAccessControl) {
      findings.push({
        id: `F-${findings.length + 1}`,
        swc: "SWC-105",
        title: `Missing Access Control on ${fn.name}()`,
        severity: "CRITICAL",
        line: fn.startLine,
        evidence: (lines[fn.startLine - 1] || "").trim(),
        invariantBroken:
          "Privilege separation violated: any external caller can invoke administrative state mutation.",
        recommendation: `Add onlyOwner / AccessControl modifier to ${fn.name}() and emit a governance event.`,
      });
      patchLines.push(
        `@@ -${fn.startLine},1 +${fn.startLine},2 @@`,
        `-    ${(lines[fn.startLine - 1] || "").trim()}`,
        `+    ${(lines[fn.startLine - 1] || "").trim().replace(/\{$/, "onlyOwner {")}`,
        `+        require(msg.sender == admin, "only admin");`
      );
    }
  }

  // 7. Pre-0.8 Unchecked Arithmetic Pragma (SWC-101)
  const pragmaMatch = source.match(/pragma\s+solidity\s+[\^~>=<]*\s*0\.([4-7])\.\d+/);
  if (pragmaMatch && !/SafeMath/.test(source)) {
    const lineNo = findLineNumber(source, pragmaMatch.index);
    findings.push({
      id: `F-${findings.length + 1}`,
      swc: "SWC-101",
      title: `Solidity 0.${pragmaMatch[1]}.x Without SafeMath Overflow Protection`,
      severity: "HIGH",
      line: lineNo,
      evidence: (lines[lineNo - 1] || "").trim(),
      invariantBroken:
        "Arithmetic safety invariant broken: integer wraparound silently succeeds in Solidity < 0.8.0.",
      recommendation: "Upgrade pragma to ^0.8.24 (native checked arithmetic) or wrap operations with OpenZeppelin SafeMath.",
    });
  }

  const criticalCount = findings.filter((f) => f.severity === "CRITICAL").length;
  const highCount = findings.filter((f) => f.severity === "HIGH").length;
  const mediumCount = findings.filter((f) => f.severity === "MEDIUM").length;

  const riskScore = Math.min(100, criticalCount * 38 + highCount * 22 + mediumCount * 10);
  const overallSeverity =
    criticalCount > 0
      ? "CRITICAL"
      : highCount > 0
        ? "HIGH"
        : mediumCount > 0
          ? "MEDIUM"
          : "LOW";

  const patchDiff =
    patchLines.length > 0
      ? [
          `--- a/${contract.name}`,
          `+++ b/${contract.name}`,
          ...patchLines,
        ].join("\n")
      : `// No critical patch required for ${contract.name}`;

  const topFindingsSpoken = findings
    .slice(0, 2)
    .map((f) => `${f.severity.toLowerCase()} ${f.title} on line ${f.line}`)
    .join(", plus ");

  const voiceSummary =
    findings.length === 0
      ? `Audit complete on ${contract.name}: no critical or high vulnerabilities detected.`
      : `Audit complete on ${contract.name} with risk score ${riskScore} out of 100. Found ${findings.length} issues: ${topFindingsSpoken}. A unified Solidity patch is live on the war-room HUD — press 2 for me to read the remediation diff, or press 1 to confirm SEV-1 escalation.`;

  const shortPatchVoice =
    findings.length === 0
      ? `No patch changes are needed for ${contract.name}.`
      : findings
          .slice(0, 2)
          .map((f, idx) => `Fix ${idx + 1}: ${f.recommendation}`)
          .join(" ");

  return {
    contractName: contract.name,
    chain: contract.chain,
    address: contract.address,
    tvlAtRisk: contract.tvlAtRisk,
    riskScore,
    overallSeverity,
    counts: {
      total: findings.length,
      critical: criticalCount,
      high: highCount,
      medium: mediumCount,
    },
    findings,
    patchDiff,
    sourceSnippet: source,
    auditedAt: new Date().toISOString(),
    voiceSummary,
    shortPatchVoice,
  };
}

/**
 * Tool 3: Escalate / Update Live Incident Severity Status
 */
export async function escalateStatus({ severity = "SEV-1", reason = "", hud, callSid = null }) {
  const normalized = normalizeSeverity(severity);
  const status =
    normalized === "RESOLVED"
      ? "RESOLVED"
      : normalized === "MITIGATED"
        ? "MITIGATED"
        : "ACTIVE";

  const updated = hud.updateIncident({
    severity: normalized,
    status,
    note: reason || `Incident transitioned to ${normalized}`,
    callSid,
  });

  const voiceSummary =
    normalized === "RESOLVED"
      ? `Incident ${updated.id} is now marked resolved across the war-room HUD.`
      : `Confirmed. Incident ${updated.id} is escalated to ${normalized} and broadcast to the live war-room HUD.`;

  return {
    incidentId: updated.id,
    severity: updated.severity,
    status: updated.status,
    updatedAt: updated.updatedAt,
    reason: reason || `Escalated to ${normalized}`,
    voiceSummary,
  };
}

export function normalizeSeverity(input = "SEV-1") {
  const s = String(input).toUpperCase().replace(/\s+/g, "");
  if (s.includes("1") || s.includes("CRIT")) return "SEV-1";
  if (s.includes("2") || s.includes("HIGH")) return "SEV-2";
  if (s.includes("3") || s.includes("MED")) return "SEV-3";
  if (s.includes("MITIGAT")) return "MITIGATED";
  if (s.includes("RESOLV") || s.includes("CLEAR")) return "RESOLVED";
  return "SEV-1";
}

/**
 * Tool 4: Draft Structured Incident Postmortem (GitHub Issue + PagerDuty Summary)
 */
export async function draftIncidentPostmortem({ incidentId, hud }) {
  const snap = hud.getSnapshot();
  const id = incidentId || snap.incident.id;
  const audit = snap.latestAudit;
  const probe = snap.latestProbe;
  const severity = snap.incident.severity === "STANDBY" ? "SEV-1" : snap.incident.severity;

  const rootCause = audit && audit.findings.length > 0
    ? `${audit.contractName} exposed ${audit.findings.length} security defects (Risk ${audit.riskScore}/100): ${audit.findings
        .map((f) => `${f.title} [${f.swc}, L${f.line}]`)
        .join("; ")}.`
    : probe && probe.health !== "HEALTHY"
      ? `Service endpoint ${probe.host} reported ${probe.health} (HTTP ${probe.statusCode}, ${probe.latencyMs}ms): ${probe.warnings.join(", ")}.`
      : "Active production anomaly triaged via OnCall Sentinel real-time voice hotline.";

  const impact = audit
    ? `${audit.tvlAtRisk} TVL at risk on ${audit.chain} (${audit.address}).`
    : probe
      ? `External traffic to ${probe.url} experienced ${probe.health} responses (${probe.latencyMs}ms latency).`
      : "On-call engineering war room engaged; blast radius under active containment.";

  const remediationSteps = [];
  if (audit && audit.findings.length > 0) {
    remediationSteps.push(`Pause affected contract ${audit.contractName} via emergency guardian multisig.`);
    for (const f of audit.findings) {
      remediationSteps.push(`[${f.swc}] ${f.recommendation}`);
    }
    remediationSteps.push("Run Foundry invariant & fork tests against patched bytecode before redeploying.");
  }
  if (probe) {
    remediationSteps.push(
      probe.ok
        ? `Continue synthetic health monitoring on ${probe.url} (baseline ${probe.latencyMs}ms).`
        : `Fail over or restart upstream service behind ${probe.host} and verify HTTP 200 recovery.`
    );
  }
  if (remediationSteps.length === 0) {
    remediationSteps.push("Verify service telemetry, confirm containment, and schedule follow-up review.");
  }

  const timeline = snap.incident.timeline.slice(-10).map((entry) => ({
    time: entry.time,
    event: entry.event,
  }));
  if (timeline.length === 0) {
    timeline.push({
      time: new Date().toISOString(),
      event: `War-room voice triage initiated for ${id}`,
    });
  }

  const timelineMd = timeline
    .map((t) => `- \`${t.time.slice(11, 19)}Z\` — ${t.event}`)
    .join("\n");

  const checklistMd = remediationSteps.map((s) => `- [ ] ${s}`).join("\n");

  const patchSection = audit
    ? `\n### Proposed Solidity Patch (\`${audit.contractName}\`)\n\`\`\`diff\n${audit.patchDiff}\n\`\`\`\n`
    : "";

  const probeSection = probe
    ? `\n### Endpoint Probe Telemetry\n| Endpoint | Status | Latency | TLS | Health |\n| --- | --- | --- | --- | --- |\n| \`${probe.url}\` | HTTP ${probe.statusCode} | ${probe.latencyMs} ms | ${probe.tls ? "Yes" : "No"} | **${probe.health}** |\n`
    : "";

  const githubIssueMarkdown = `## [${severity}] Incident Postmortem — ${id}

**Generated by:** OnCall Sentinel (Twilio ConversationRelay Voice AI War Room)
**Severity:** \`${severity}\` | **Status:** \`${snap.incident.status}\` | **Barge-In Interrupts Handled:** \`${snap.activeCall.bargeInCount}\`

### Root Cause
${rootCause}

### Blast Radius & Impact
${impact}

### Timeline (UTC)
${timelineMd}
${probeSection}${patchSection}
### Action Items
${checklistMd}
`;

  const pagerDutySummary = `[${severity}] ${id} | Root cause: ${rootCause} | Next step: ${remediationSteps[0]}`;

  const result = {
    incidentId: id,
    title: `[${severity}] ${id} Incident Postmortem`,
    severity,
    status: snap.incident.status,
    rootCause,
    impact,
    timeline,
    remediationSteps,
    githubIssueMarkdown,
    pagerDutySummary,
    generatedAt: new Date().toISOString(),
    voiceSummary: `Postmortem for ${id} is drafted and live on the war-room HUD, including the full timeline, root cause, and ready-to-paste GitHub issue and PagerDuty summary.`,
  };

  hud.setPostmortem(result);
  return result;
}
