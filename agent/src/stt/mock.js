// Offline STT for tests: a local VAD detects speech and each utterance becomes
// the next line of MOCK_STT_SCRIPT (separated by |), or "Yes please".
import { EventEmitter } from 'node:events';
import { Vad } from '../vad.js';

export class MockStt extends EventEmitter {
  constructor() {
    super();
    this.lines = (process.env.MOCK_STT_SCRIPT || 'Yes please').split('|');
    this.i = 0;
    this.vad = new Vad({ endMs: 300 });
    this.vad.on('start', () => { this.emit('speech'); this.emit('partial', '…'); });
    this.vad.on('end', () => this.emit('utterance', this.lines[Math.min(this.i++, this.lines.length - 1)]));
  }
  write(buf) { this.vad.push(buf); }
  close() {}
}
