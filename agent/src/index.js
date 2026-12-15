import { config } from './config.js';
import { createAgentServer } from './server.js';
import { refreshRemoteConfig } from './dialer.js';
import { sttName } from './stt/index.js';
import { ttsName } from './tts/index.js';

if (!config.sharedSecret) console.warn('[agent] AI_AGENT_SHARED_SECRET is not set — every stream will be rejected.');
createAgentServer().listen(config.port, async () => {
  await refreshRemoteConfig({ maxAgeMs: 0 }); // keys saved in the dialer's Settings → API keys
  setInterval(() => refreshRemoteConfig({ maxAgeMs: 0 }), 60_000).unref();
  console.log(`Ringside agent listening on :${config.port} — STT ${sttName()}, LLM ${[config.llm.model, ...config.llm.fallbackModels].join(' → ')}, TTS ${ttsName()}`);
});
