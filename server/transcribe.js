// Optional transcription of human calls (off by default). Add a provider by
// adding a function to `providers` that takes a file path and returns text.
import fs from 'node:fs';
import { config } from './config.js';

const providers = {
  async deepgram(file) {
    if (!config.transcribeApiKey) throw new Error('TRANSCRIBE_API_KEY is not set');
    const res = await fetch('https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true&multichannel=true&utterances=true&language=en-GB', {
      method: 'POST',
      headers: { Authorization: `Token ${config.transcribeApiKey}`, 'Content-Type': 'audio/mpeg' },
      body: fs.readFileSync(file),
    });
    if (!res.ok) throw new Error(`Deepgram HTTP ${res.status}`);
    const data = await res.json();
    // Dual-channel recording: channel 0 = me, channel 1 = the lead.
    const utts = data.results?.utterances || [];
    if (utts.length) return utts.map((u) => `${u.channel === 0 ? 'Me' : 'Lead'}: ${u.transcript}`).join('\n');
    return data.results?.channels?.map((c) => c.alternatives?.[0]?.transcript).filter(Boolean).join('\n') || '';
  },
};

export async function transcribeRecording(file, provider) {
  if (!provider || provider === 'off') return null;
  const fn = providers[provider];
  if (!fn) throw new Error(`Unknown transcription provider ${provider}`);
  return fn(file);
}
