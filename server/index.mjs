import { createSentinelServer } from "./app.mjs";

const instance = createSentinelServer();

const { port, host } = await instance.listen();
console.log(
  `[OnCall Sentinel] Listening on http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${port}`
);
console.log(
  `[OnCall Sentinel] TwiML Webhook:   POST /twiml  |  ConversationRelay WS: /ws/conversation  |  War-Room HUD WS: /ws/hud`
);
console.log(
  `[OnCall Sentinel] LLM Mode: ${instance.config.llmMode.toUpperCase()} (${
    instance.config.llmMode === "live"
      ? `${instance.config.llmModel} @ ${instance.config.llmBaseUrl}`
      : "Zero-Key Deterministic Simulation + Real Async Tools"
  }) | Twilio PSTN: ${instance.config.twilioConfigured ? "CONFIGURED" : "SANDBOX"}`
);

const shutdown = async () => {
  console.log("\n[OnCall Sentinel] Shutting down gracefully...");
  await instance.close();
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
