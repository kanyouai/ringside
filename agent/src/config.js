import 'dotenv/config';

const env = process.env;
const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

export const config = {
  port: num(env.AGENT_PORT || env.PORT, 8080),
  dialerUrl: (env.DIALER_URL || 'http://localhost:3000').replace(/\/$/, ''),
  sharedSecret: env.AI_AGENT_SHARED_SECRET || '',

  stt: {
    provider: env.STT_PROVIDER || 'deepgram',
    apiKey: env.STT_API_KEY || '',
    model: env.STT_MODEL || 'nova-3',
    language: env.STT_LANGUAGE || 'en-GB',
    whisperUrl: (env.WHISPER_URL || '').replace(/\/$/, ''),
    whisperModel: env.WHISPER_MODEL || 'whisper-1',
  },
  llm: {
    baseUrl: (env.LLM_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/$/, ''),
    apiKey: env.LLM_API_KEY || '',
    // Cheap, fast defaults on OpenRouter: OpenAI first, Anthropic if OpenAI fails.
    model: env.LLM_MODEL || 'openai/gpt-6-luna',
    fallbackModels: (env.LLM_FALLBACK_MODELS ?? 'anthropic/claude-haiku-5.5').split(',').map((s) => s.trim()).filter(Boolean),
    // Thinking adds seconds of silence on a phone call, so it's off by default.
    // Sent as OpenRouter's `reasoning.effort` (none | low | medium | high); "off" = don't send the field.
    reasoningEffort: env.LLM_REASONING_EFFORT || 'none',
    reasoningExplicit: Boolean(env.LLM_REASONING_EFFORT),
    temperature: num(env.LLM_TEMPERATURE, 0.6),
    maxTokens: num(env.LLM_MAX_TOKENS, 220),
  },
  tts: {
    provider: env.TTS_PROVIDER || 'elevenlabs',
    apiKey: env.TTS_API_KEY || '',
    voiceId: env.TTS_VOICE_ID || '',
    model: env.TTS_MODEL || '',
    url: (env.TTS_URL || '').replace(/\/$/, ''),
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
