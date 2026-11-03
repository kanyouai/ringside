import 'dotenv/config';

const env = process.env;
const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

// Provider keys and models edited in the dialer (Settings → API keys) arrive here
// via refreshRemoteConfig() in dialer.js. They win over this service's own .env.
const remote = {};
export function setRemoteConfig(values) {
  for (const k of Object.keys(remote)) delete remote[k];
  Object.assign(remote, values);
}
const val = (key, fallback = '') => remote[key] || env[key] || fallback;

export const config = {
  port: num(env.AGENT_PORT || env.PORT, 8080),
  dialerUrl: (env.DIALER_URL || 'http://localhost:3000').replace(/\/$/, ''),
  sharedSecret: env.AI_AGENT_SHARED_SECRET || '',

  stt: {
    get provider() { return val('STT_PROVIDER', 'deepgram'); },
    get apiKey() { return val('STT_API_KEY'); },
    get model() { return val('STT_MODEL', 'nova-3'); },
    language: env.STT_LANGUAGE || 'en-GB',
    get whisperUrl() { return val('WHISPER_URL').replace(/\/$/, ''); },
    whisperModel: env.WHISPER_MODEL || 'whisper-1',
  },
  llm: {
    get baseUrl() { return val('LLM_BASE_URL', 'https://openrouter.ai/api/v1').replace(/\/$/, ''); },
    get apiKey() { return val('LLM_API_KEY'); },
    // Cheap, fast defaults on OpenRouter: OpenAI first, Anthropic if OpenAI fails.
    get model() { return val('LLM_MODEL', 'openai/gpt-6-luna'); },
    get fallbackModels() { return val('LLM_FALLBACK_MODELS', 'anthropic/claude-haiku-5.5').split(',').map((s) => s.trim()).filter(Boolean); },
    // Thinking adds seconds of silence on a phone call, so it's off by default.
    // Sent as OpenRouter's `reasoning.effort` (none | low | medium | high); "off" = don't send the field.
    get reasoningEffort() { return val('LLM_REASONING_EFFORT', 'none'); },
    get reasoningExplicit() { return Boolean(remote.LLM_REASONING_EFFORT || env.LLM_REASONING_EFFORT); },
    temperature: num(env.LLM_TEMPERATURE, 0.6),
    maxTokens: num(env.LLM_MAX_TOKENS, 220),
  },
  tts: {
    get provider() { return val('TTS_PROVIDER', 'elevenlabs'); },
    get apiKey() { return val('TTS_API_KEY'); },
    get voiceId() { return val('TTS_VOICE_ID'); },
    get model() { return val('TTS_MODEL'); },
    get url() { return val('TTS_URL').replace(/\/$/, ''); },
  },

  // Turn-taking
  fillerAfterMs: num(env.FILLER_AFTER_MS, 650), // play a filler if the reply hasn't started by then
  bargeInMinWords: num(env.BARGE_IN_MIN_WORDS, 2),
  defaultMaxCallSeconds: num(env.MAX_CALL_SECONDS, 120),

  // Rough cost rates (USD) for the cost estimate sent to the dialer
  cost: {
    sttPerMin: num(env.STT_COST_PER_MIN, 0.0077),
    llmPer1kIn: num(env.LLM_COST_PER_1K_INPUT, 0.0001), // gpt-6-luna / claude-haiku-5.5: $0.10 per 1M in
    llmPer1kOut: num(env.LLM_COST_PER_1K_OUTPUT, 0.0005), // $0.50 per 1M out
    ttsPer1kChars: num(env.TTS_COST_PER_1K_CHARS, 0.05),
  },
};
