// Energy-based voice activity detector for 8 kHz μ-law frames (20 ms each).
// Used for barge-in when the STT has no VAD events, and to cut utterances for Whisper.
import { EventEmitter } from 'node:events';
import { mulawToPcm16, rms } from './audio.js';

export class Vad extends EventEmitter {
  constructor({ threshold = 0.02, startFrames = 3, endMs = 600 } = {}) {
    super();
    this.threshold = threshold;
    this.startFrames = startFrames;
    this.endFrames = Math.ceil(endMs / 20);
    this.speaking = false;
    this.loud = 0;
    this.quiet = 0;
    this.noise = 0.005; // adaptive noise floor
  }

  /** Feed one μ-law chunk. Emits 'start' and 'end'. Returns the frame's PCM. */
  push(mulaw) {
    const pcm = mulawToPcm16(mulaw);
    const level = rms(pcm);
    if (!this.speaking) this.noise = this.noise * 0.98 + level * 0.02;
    const thr = Math.max(this.threshold, this.noise * 3);
    if (level > thr) {
      this.loud++; this.quiet = 0;
      if (!this.speaking && this.loud >= this.startFrames) { this.speaking = true; this.emit('start'); }
    } else {
      this.quiet++; this.loud = 0;
      if (this.speaking && this.quiet >= this.endFrames) { this.speaking = false; this.emit('end'); }
    }
    return pcm;
  }
}
