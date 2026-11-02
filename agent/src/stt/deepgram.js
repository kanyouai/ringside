// Deepgram live streaming STT. Accepts Twilio's μ-law 8 kHz directly — no conversion.
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';

export class DeepgramStt extends EventEmitter {
  constructor({ apiKey, model = 'nova-3', language = 'en-GB' }) {
    super();
    if (!apiKey) throw new Error('STT_API_KEY is not set (Deepgram)');
    const qs = new URLSearchParams({
      encoding: 'mulaw', sample_rate: '8000', channels: '1', model, language,
      interim_results: 'true', smart_format: 'true', punctuate: 'true',
      endpointing: '300', utterance_end_ms: '1000', vad_events: 'true',
    });
    this.parts = [];
    this.queue = [];
    this.ws = new WebSocket(`wss://api.deepgram.com/v1/listen?${qs}`, { headers: { Authorization: `Token ${apiKey}` } });
    this.ws.on('open', () => { for (const b of this.queue) this.ws.send(b); this.queue = []; });
    this.ws.on('message', (raw) => this.onMessage(raw));
    this.ws.on('error', (e) => this.emit('error', e));
    this.keepAlive = setInterval(() => { if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'KeepAlive' })); }, 8000);
  }

  onMessage(raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === 'SpeechStarted') return this.emit('speech');
    if (msg.type === 'UtteranceEnd') return this.flush();
    if (msg.type !== 'Results') return;
    const text = msg.channel?.alternatives?.[0]?.transcript?.trim() || '';
    if (!text) { if (msg.speech_final) this.flush(); return; }
    if (msg.is_final) {
      this.parts.push(text);
      this.emit('partial', this.parts.join(' '));
      if (msg.speech_final) this.flush();
    } else {
      this.emit('partial', [...this.parts, text].join(' '));
    }
  }

  flush() {
    const text = this.parts.join(' ').trim();
    this.parts = [];
    if (text) this.emit('utterance', text);
  }

  write(buf) {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(buf);
    else if (this.ws.readyState === WebSocket.CONNECTING) this.queue.push(buf);
  }

  close() {
    clearInterval(this.keepAlive);
    try { if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'CloseStream' })); } catch { /* closing */ }
    setTimeout(() => this.ws.terminate(), 500);
  }
}
