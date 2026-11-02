// Self-hosted Whisper (or any OpenAI-compatible /v1/audio/transcriptions server,
// e.g. faster-whisper-server / speaches). Whisper isn't streaming, so a local VAD
// cuts the caller's speech into utterances and each one is transcribed on its own.
import { EventEmitter } from 'node:events';
import { Vad } from '../vad.js';
import { buildWav, resample } from '../audio.js';

export class WhisperStt extends EventEmitter {
  constructor({ whisperUrl, whisperModel = 'whisper-1', apiKey, language = 'en-GB' }) {
    super();
    if (!whisperUrl) throw new Error('WHISPER_URL is not set');
    this.url = `${whisperUrl}/audio/transcriptions`; // WHISPER_URL includes /v1
    this.model = whisperModel;
    this.apiKey = apiKey;
    this.language = language.slice(0, 2);
    this.vad = new Vad({ endMs: 550 });
    this.frames = [];
    this.pre = []; // keep ~200 ms before speech starts so first syllables aren't clipped
    this.vad.on('start', () => { this.frames = [...this.pre]; this.emit('speech'); });
    this.vad.on('end', () => this.transcribe(this.frames.splice(0)));
  }

  write(buf) {
    const pcm = this.vad.push(buf);
    if (this.vad.speaking) this.frames.push(pcm);
    else { this.pre.push(pcm); if (this.pre.length > 10) this.pre.shift(); }
  }

  async transcribe(frames) {
    const total = frames.reduce((n, f) => n + f.length, 0);
    if (total < 8000 * 0.25) return; // < 250 ms: probably noise
    const pcm = new Int16Array(total);
    let off = 0;
    for (const f of frames) { pcm.set(f, off); off += f.length; }
    const form = new FormData();
    form.append('file', new Blob([buildWav(resample(pcm, 8000, 16000), 16000)], { type: 'audio/wav' }), 'utt.wav');
    form.append('model', this.model);
    form.append('language', this.language);
    form.append('response_format', 'json');
    try {
      const res = await fetch(this.url, { method: 'POST', body: form, headers: this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {} });
      if (!res.ok) throw new Error(`Whisper HTTP ${res.status}`);
      const text = ((await res.json()).text || '').trim();
      if (text && !/^\[.*\]$/.test(text)) this.emit('utterance', text);
    } catch (e) {
      this.emit('error', e);
    }
  }

  close() { this.removeAllListeners('utterance'); }
}
