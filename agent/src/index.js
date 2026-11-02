import { config } from './config.js';
import { createAgentServer } from './server.js';
import { sttName } from './stt/index.js';
import { ttsName } from './tts/index.js';

if (!config.sharedSecret) console.warn('[agent] AI_AGENT_SHARED_SECRET is not set — every stream will be rejected.');
createAgentServer().listen(config.port, () => {
  console.log(`Kanyou agent listening on :${config.port} — STT ${sttName()}, LLM ${[config.llm.model, ...config.llm.fallbackModels].join(' → ')}, TTS ${ttsName()}`);
});
