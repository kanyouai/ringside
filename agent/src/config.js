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
    model: env.LLM_MODEL || 'openai/gpt-4o-mini',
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
    llmPer1kIn: num(env.LLM_COST_PER_1K_INPUT, 0.00015),
    llmPer1kOut: num(env.LLM_COST_PER_1K_OUTPUT, 0.0006),
    ttsPer1kChars: num(env.TTS_COST_PER_1K_CHARS, 0.05),
  },
};
