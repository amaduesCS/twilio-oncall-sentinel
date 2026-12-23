import fs from "node:fs";
import path from "node:path";

/**
 * Lightweight zero-dependency .env file loader.
 * Does not overwrite already-defined environment variables.
 */
export function loadDotEnv(envPath = path.resolve(process.cwd(), ".env")) {
  if (!fs.existsSync(envPath)) return;
  try {
    const raw = fs.readFileSync(envPath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx === -1) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      if (!key || Object.prototype.hasOwnProperty.call(process.env, key)) continue;
      let val = trimmed.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      process.env[key] = val;
    }
  } catch {
    // Ignore unreadable .env files gracefully
  }
}

export function loadConfig(overrides = {}) {
  if (!overrides.skipDotEnv) {
    loadDotEnv();
  }
  const env = { ...process.env, ...(overrides.env || {}) };

  const llmApiKey =
    overrides.llmApiKey ??
    env.LLM_API_KEY ??
    env.OPENAI_API_KEY ??
    env.OPENROUTER_API_KEY ??
    "";

  const usesOpenRouter =
    !overrides.llmBaseUrl &&
    !env.LLM_BASE_URL &&
    Boolean(env.OPENROUTER_API_KEY) &&
    !env.OPENAI_API_KEY &&
    !env.LLM_API_KEY;

  const llmBaseUrl = (
    overrides.llmBaseUrl ??
    env.LLM_BASE_URL ??
    (usesOpenRouter ? "https://openrouter.ai/api/v1" : "https://api.openai.com/v1")
  ).replace(/\/+$/, "");

  const llmModel =
    overrides.llmModel ??
    env.LLM_MODEL ??
    (usesOpenRouter ? "openai/gpt-4o-mini" : "gpt-4o-mini");

  const llmAllowKeyless =
    overrides.llmAllowKeyless ?? env.LLM_ALLOW_KEYLESS === "true";

  const requestedMode = (overrides.llmMode ?? env.LLM_MODE ?? "").toLowerCase();
  const hasLiveLlm = Boolean(llmApiKey) || (llmAllowKeyless && Boolean(env.LLM_BASE_URL || overrides.llmBaseUrl));
  const llmMode =
    requestedMode === "simulation"
      ? "simulation"
      : requestedMode === "live" && hasLiveLlm
        ? "live"
        : hasLiveLlm
          ? "live"
          : "simulation";

  const twilioAccountSid = overrides.twilioAccountSid ?? env.TWILIO_ACCOUNT_SID ?? "";
  const twilioAuthToken = overrides.twilioAuthToken ?? env.TWILIO_AUTH_TOKEN ?? "";
  const twilioPhoneNumber = overrides.twilioPhoneNumber ?? env.TWILIO_PHONE_NUMBER ?? "";

  return {
    port: Number(overrides.port ?? env.PORT ?? 3080),
    host: overrides.host ?? env.HOST ?? "0.0.0.0",
    publicHost: (overrides.publicHost ?? env.PUBLIC_HOST ?? "").replace(/^https?:\/\//i, "").replace(/\/+$/, ""),
    basePath: (overrides.basePath ?? env.PUBLIC_BASE_PATH ?? "").replace(/\/+$/, ""),
    publicWsHost: (overrides.publicWsHost ?? env.PUBLIC_WS_HOST ?? "").replace(/^(https?|wss?):\/\//i, "").replace(/\/+$/, ""),
    twilioAccountSid,
    twilioAuthToken,
    twilioPhoneNumber,
    twilioConfigured: Boolean(twilioAccountSid && twilioAuthToken && twilioPhoneNumber),
    twilioSkipSignatureCheck:
      overrides.twilioSkipSignatureCheck ?? env.TWILIO_SKIP_SIGNATURE_CHECK === "true",
    ttsProvider: overrides.ttsProvider ?? env.TWILIO_TTS_PROVIDER ?? "ElevenLabs",
    ttsVoice: overrides.ttsVoice ?? env.TWILIO_TTS_VOICE ?? "",
    transcriptionProvider:
      overrides.transcriptionProvider ?? env.TWILIO_TRANSCRIPTION_PROVIDER ?? "Deepgram",
    speechModel: overrides.speechModel ?? env.TWILIO_SPEECH_MODEL ?? "nova-2-general",
    welcomeGreeting:
      overrides.welcomeGreeting ??
      env.WELCOME_GREETING ??
      "OnCall Sentinel online. Describe the incident, drop an endpoint URL to probe, or name a smart contract to audit. You can interrupt me at any time.",
    llmApiKey,
    llmBaseUrl,
    llmModel,
    llmAllowKeyless,
    llmMode,
    tokenStreamDelayMs: Number(overrides.tokenStreamDelayMs ?? env.TOKEN_STREAM_DELAY_MS ?? 42),
  };
}
