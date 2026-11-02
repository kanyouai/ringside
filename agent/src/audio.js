// Audio helpers: G.711 μ-law <-> PCM16, resampling, WAV, energy.
// Twilio Media Streams carry μ-law, 8 kHz, mono, base64-encoded.

const BIAS = 0x84;
const CLIP = 32635;

// Decode table: μ-law byte -> PCM16 sample
const DECODE = new Int16Array(256);
for (let i = 0; i < 256; i++) {
  const u = ~i & 0xff;
  const sign = u & 0x80;
  const exponent = (u >> 4) & 0x07;
  const mantissa = u & 0x0f;
  let sample = (((mantissa << 3) + BIAS) << exponent) - BIAS;
  DECODE[i] = sign ? -sample : sample;
}

// Encode table for the exponent of a biased sample
const EXP_LUT = new Uint8Array(256);
for (let i = 0; i < 256; i++) EXP_LUT[i] = i === 0 ? 0 : Math.floor(Math.log2(i));

function encodeSample(sample) {
  let s = Math.max(-CLIP, Math.min(CLIP, sample));
  const sign = s < 0 ? 0x80 : 0;
  if (sign) s = -s;
  s += BIAS;
  const exponent = EXP_LUT[(s >> 7) & 0xff];
  const mantissa = (s >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

/** μ-law Buffer -> Int16Array */
export function mulawToPcm16(buf) {
  const out = new Int16Array(buf.length);
  for (let i = 0; i < buf.length; i++) out[i] = DECODE[buf[i]];
  return out;
}

/** Int16Array -> μ-law Buffer */
export function pcm16ToMulaw(pcm) {
  const out = Buffer.alloc(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = encodeSample(pcm[i]);
  return out;
}

/** Resample PCM16 with a box low-pass (when downsampling) and linear interpolation. */
export function resample(pcm, fromRate, toRate) {
  if (fromRate === toRate) return pcm;
  let src = pcm;
  if (toRate < fromRate) {
    const w = Math.max(1, Math.round(fromRate / toRate));
    if (w > 1) {
      src = new Int16Array(pcm.length);
      let acc = 0;
      for (let i = 0; i < pcm.length; i++) {
        acc += pcm[i];
        if (i >= w) acc -= pcm[i - w];
        src[i] = acc / Math.min(i + 1, w);
      }
    }
  }
  const ratio = fromRate / toRate;
  const outLen = Math.floor(src.length / ratio);
  const out = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(i0 + 1, src.length - 1);
    const frac = pos - i0;
    out[i] = src[i0] * (1 - frac) + src[i1] * frac;
  }
  return out;
}

/** Little-endian PCM16 bytes -> Int16Array (copies, so odd offsets are safe). */
export function bytesToPcm16(buf) {
  const n = Math.floor(buf.length / 2);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(i * 2);
  return out;
}

export function pcm16ToBytes(pcm) {
  const buf = Buffer.alloc(pcm.length * 2);
  for (let i = 0; i < pcm.length; i++) buf.writeInt16LE(pcm[i], i * 2);
  return buf;
}

/** Parse a PCM WAV file. Returns { sampleRate, channels, pcm: Int16Array (mono) }. */
export function parseWav(buf) {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Not a WAV file');
  let off = 12, fmt = null, data = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    let size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === 'data' && (size === 0 || size === 0xffffffff || body + size > buf.length)) size = buf.length - body; // streamed WAV
    if (id === 'fmt ') fmt = { format: buf.readUInt16LE(body), channels: buf.readUInt16LE(body + 2), sampleRate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) };
    if (id === 'data') { data = buf.subarray(body, body + size); break; }
    off = body + size + (size % 2);
  }
  if (!fmt || !data) throw new Error('WAV missing fmt or data');
  if (fmt.bits !== 16) throw new Error(`Only 16-bit WAV is supported (got ${fmt.bits})`);
  let pcm = bytesToPcm16(data);
  if (fmt.channels > 1) {
    const mono = new Int16Array(Math.floor(pcm.length / fmt.channels));
    for (let i = 0; i < mono.length; i++) {
      let s = 0;
      for (let c = 0; c < fmt.channels; c++) s += pcm[i * fmt.channels + c];
      mono[i] = s / fmt.channels;
    }
    pcm = mono;
  }
  return { sampleRate: fmt.sampleRate, channels: 1, pcm };
}

/** Build a mono PCM16 WAV file. */
export function buildWav(pcm, sampleRate) {
  const data = pcm16ToBytes(pcm);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sampleRate, 24); h.writeUInt32LE(sampleRate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

/** Root-mean-square level of PCM16 samples, 0..1 */
export function rms(pcm) {
  if (!pcm.length) return 0;
  let s = 0;
  for (let i = 0; i < pcm.length; i++) s += pcm[i] * pcm[i];
  return Math.sqrt(s / pcm.length) / 32768;
}

/** Any PCM16 at `rate` -> μ-law 8 kHz Buffer, ready for Twilio. */
export const toTwilio = (pcm, rate) => pcm16ToMulaw(resample(pcm, rate, 8000));
