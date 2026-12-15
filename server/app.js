import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { sessionMiddleware, requireAuth, csrfProtect } from './auth.js';
import { sseHandler } from './events.js';
import twilioRoutes from './routes/twilio.js';
import agentRoutes from './routes/agent.js';
import authRoutes from './routes/auth.js';
import listRoutes from './routes/lists.js';
import leadRoutes from './routes/leads.js';
import callRoutes from './routes/calls.js';
import campaignRoutes from './routes/campaigns.js';
import dashboardRoutes from './routes/dashboard.js';
import settingsRoutes from './routes/settings.js';
import extensions from './routes/extensions.js';
import mcp from './routes/mcp.js';
import setupRoutes from './routes/setup.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'", 'https://*.twilio.com', 'wss://*.twilio.com'],
        mediaSrc: ["'self'", 'blob:', 'https://*.twilio.com'],
        workerSrc: ["'self'", 'blob:'],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: null,
      },
    },
    crossOriginEmbedderPolicy: false,
  }));

  app.get('/healthz', (req, res) => res.json({ ok: true }));

  // Machine-to-machine endpoints, each with its own signature check.
  app.use('/mcp', rateLimit({ windowMs: 60_000, limit: 90 }), mcp);
  app.use('/twilio', twilioRoutes);
  app.use('/api/agent', rateLimit({ windowMs: 60_000, limit: 600 }), agentRoutes);

  // Browser API: session + CSRF on every request.
  app.use('/api', express.json({ limit: '1mb' }), sessionMiddleware(), csrfProtect);
  app.use('/api', authRoutes);
  app.use('/api', rateLimit({ windowMs: 60_000, limit: 600, standardHeaders: 'draft-7', legacyHeaders: false }), requireAuth);
  app.get('/api/events', sseHandler);
  for (const r of [listRoutes, leadRoutes, callRoutes, campaignRoutes, dashboardRoutes, settingsRoutes, setupRoutes, extensions]) app.use('/api', r);
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  // Frontend (no build step).
  for (const font of ['inter', 'manrope']) {
    app.get('/vendor/' + font + '.woff2', (req, res) => res.sendFile(path.join(root, 'node_modules/@fontsource-variable', font, 'files', font + '-latin-wght-normal.woff2')));
  }
  app.get('/vendor/twilio.min.js', (req, res) => res.sendFile(path.join(root, 'node_modules/@twilio/voice-sdk/dist/twilio.min.js')));
  // No build step means no hashed filenames: revalidate with ETags so updates show up immediately.
  app.use(express.static(path.join(root, 'public'), { index: 'index.html', maxAge: 0 }));

  app.use((err, req, res, _next) => {
    const status = err.status || err.statusCode || 500;
    if (status >= 500 && !err.publicMessage) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Something went wrong on the server.' : err.message });
  });
  return app;
}
