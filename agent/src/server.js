import http from 'node:http';
import { WebSocketServer } from 'ws';
import { config } from './config.js';
import { CallSession, sessions, latencies } from './session.js';
import { sttName } from './stt/index.js';
import { ttsName } from './tts/index.js';

export function createAgentServer({ log = console } = {}) {
  const server = http.createServer((req, res) => {
    if (req.url === '/health') {
      const sorted = [...latencies].sort((a, b) => a - b);
      const pct = (p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : null);
      const problems = [];
      if (!config.sharedSecret) problems.push('AI_AGENT_SHARED_SECRET not set');
      if (!config.llm.apiKey && config.llm.baseUrl !== 'mock') problems.push('LLM_API_KEY not set');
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
