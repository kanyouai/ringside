// Speech-to-text providers. Each one is an EventEmitter with:
//   write(mulaw8kBuffer)  feed caller audio
//   close()
// and emits:
//   'speech'               the caller started talking (used for barge-in)
//   'partial' (text)       interim words
//   'utterance' (text)     the caller finished a turn
//   'error' (err)
import { config } from '../config.js';
import { DeepgramStt } from './deepgram.js';
import { WhisperStt } from './whisper.js';
import { MockStt } from './mock.js';

const providers = { deepgram: DeepgramStt, whisper: WhisperStt, mock: MockStt };

export function createStt(opts = {}) {
  const P = providers[config.stt.provider];
  if (!P) throw new Error(`Unknown STT_PROVIDER "${config.stt.provider}" (use: ${Object.keys(providers).join(', ')})`);
  return new P({ ...config.stt, ...opts });
}

export const sttName = () => config.stt.provider;
