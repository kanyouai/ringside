import http from 'node:http';
import { WebSocketServer } from 'ws';
import { config } from './config.js';
import { CallSession, sessions, latencies } from './session.js';
import { sttName } from './stt/index.js';
import { ttsName } from './tts/index.js';
import { refreshRemoteConfig } from './dialer.js';

/** What's missing before a real call can work, in words the Settings page can show. */
function missingKeys() {
  const p = [];
  if (!config.sharedSecret) p.push('AI_AGENT_SHARED_SECRET not set');
  if (config.llm.baseUrl !== 'mock' && !config.llm.apiKey) p.push('OpenRouter API key not set');
  const stt = config.stt.provider;
  if (stt === 'deepgram' && !config.stt.apiKey) p.push('Deepgram API key not set');
  if (stt === 'whisper' && !config.stt.whisperUrl) p.push('Whisper URL not set');
  const tts = config.tts.provider;
  if (['elevenlabs', 'cartesia'].includes(tts) && !config.tts.apiKey) p.push('Voice API key not set');
  if (['elevenlabs', 'cartesia'].includes(tts) && !config.tts.voiceId) p.push('Voice ID not set');
  if (['piper', 'kokoro'].includes(tts) && !config.tts.url) p.push('TTS URL not set');
  return p;
}

export function createAgentServer({ log = console } = {}) {
  const server = http.createServer(async (req, res) => {
    // Liveness for Docker/Traefik: the process is up, even if API keys are still missing.
    if (req.url === '/livez') { res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}'); return; }
    // Readiness for the dialer: can this agent take a real call right now?
    if (req.url === '/health') {
      await refreshRemoteConfig({ maxAgeMs: 15_000 });
      const sorted = [...latencies].sort((a, b) => a - b);
      const pct = (p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : null);
      const problems = missingKeys();
      res.writeHead(problems.length ? 503 : 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: !problems.length, problems, activeCalls: sessions.size,
        providers: { stt: sttName(), llm: [config.llm.model, ...config.llm.fallbackModels].join(' → '), tts: ttsName() },
        latencyMs: { turns: sorted.length, p50: pct(0.5), p90: pct(0.9) },
      }));
      return;
    }
    res.writeHead(404).end();
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if (!req.url.startsWith('/twilio-stream')) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => new CallSession(ws, log));
  });
  return server;
}
