// Text-to-speech providers. Each is `async function* (text, { voice, signal })`
// yielding μ-law 8 kHz Buffers that can go straight to Twilio.
import { config } from '../config.js';
import { parseWav, toTwilio, bytesToPcm16, pcm16ToMulaw } from '../audio.js';

async function check(res, name) {
  if (!res.ok) throw new Error(`${name} TTS HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res;
}

const providers = {
  // Streams μ-law 8 kHz natively.
  async* elevenlabs(text, { voice, signal }) {
    const id = voice || config.tts.voiceId;
    if (!config.tts.apiKey || !id) throw new Error('TTS_API_KEY and TTS_VOICE_ID are required for ElevenLabs');
    const res = await check(await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(id)}/stream?output_format=ulaw_8000&optimize_streaming_latency=3`, {
      method: 'POST', signal,
      headers: { 'xi-api-key': config.tts.apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, model_id: config.tts.model || 'eleven_flash_v2_5', voice_settings: { stability: 0.5, similarity_boost: 0.75 } }),
    }), 'ElevenLabs');
    for await (const chunk of res.body) yield Buffer.from(chunk);
  },

  // Streams raw μ-law 8 kHz natively.
  async* cartesia(text, { voice, signal }) {
    const id = voice || config.tts.voiceId;
    if (!config.tts.apiKey || !id) throw new Error('TTS_API_KEY and TTS_VOICE_ID are required for Cartesia');
    const res = await check(await fetch('https://api.cartesia.ai/tts/bytes', {
      method: 'POST', signal,
      headers: { 'X-API-Key': config.tts.apiKey, 'Cartesia-Version': '2025-04-16', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model_id: config.tts.model || 'sonic-2', transcript: text, language: 'en',
        voice: { mode: 'id', id }, output_format: { container: 'raw', encoding: 'pcm_mulaw', sample_rate: 8000 },
      }),
    }), 'Cartesia');
    for await (const chunk of res.body) yield Buffer.from(chunk);
  },

  // Self-hosted Piper HTTP server: POST {text} → WAV. Converted to 8 kHz μ-law.
  async* piper(text, { voice, signal }) {
    if (!config.tts.url) throw new Error('TTS_URL is required for Piper');
    const res = await check(await fetch(config.tts.url, {
      method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, ...(voice || config.tts.voiceId ? { voice: voice || config.tts.voiceId } : {}) }),
    }), 'Piper');
    const wav = parseWav(Buffer.from(await res.arrayBuffer()));
    yield toTwilio(wav.pcm, wav.sampleRate);
  },

  // Self-hosted Kokoro (kokoro-fastapi, OpenAI-style /v1/audio/speech) streaming 24 kHz PCM.
  async* kokoro(text, { voice, signal }) {
    if (!config.tts.url) throw new Error('TTS_URL is required for Kokoro (e.g. http://kokoro:8880/v1)');
    const res = await check(await fetch(`${config.tts.url}/audio/speech`, {
      method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: config.tts.model || 'kokoro', input: text, voice: voice || config.tts.voiceId || 'bf_emma', response_format: 'pcm', stream: true }),
    }), 'Kokoro');
    let carry = Buffer.alloc(0);
    for await (const chunk of res.body) {
      const bytes = Buffer.concat([carry, Buffer.from(chunk)]);
      const even = bytes.length - (bytes.length % 6); // whole samples, and a multiple of the 3:1 ratio
      carry = bytes.subarray(even);
      if (even) yield toTwilio(bytesToPcm16(bytes.subarray(0, even)), 24000);
    }
  },

  // Offline tests: a soft tone, ~60 ms per character.
  async* mock(text) {
    await new Promise((r) => setTimeout(r, 80));
    const n = Math.min(8000 * 4, Math.max(1600, text.length * 480));
    const pcm = new Int16Array(n);
    for (let i = 0; i < n; i++) pcm[i] = Math.sin((2 * Math.PI * 220 * i) / 8000) * 6000;
    const mulaw = pcm16ToMulaw(pcm);
    for (let i = 0; i < mulaw.length; i += 1600) yield mulaw.subarray(i, i + 1600);
  },
};

export function tts(text, opts = {}) {
  const p = providers[config.tts.provider];
  if (!p) throw new Error(`Unknown TTS_PROVIDER "${config.tts.provider}" (use: ${Object.keys(providers).join(', ')})`);
  return p(text, opts);
}

export const ttsName = () => config.tts.provider;
