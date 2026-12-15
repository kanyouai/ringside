import express from 'express';
import { loginLimiter, csrfToken } from '../auth.js';
import { verifyLogin, createFirstAdmin, userCount } from '../users.js';
import { config } from '../config.js';
import { audit } from '../audit.js';
import { goOffline } from '../calls.js';
import { one } from '../db.js';

const router = express.Router();

// Who am I + CSRF token (works before login too, for the login and first-run forms).
router.get('/session', (req, res) => {
  const user = req.session.userId ? one('SELECT id, email, role FROM users WHERE id = ?', req.session.userId) : null;
  res.json({ localDemo: config.localDemo, user, csrf: csrfToken(req), needsSetup: userCount() === 0, demo: config.demoMode });
});

function signIn(req, res, user, action) {
  req.session.regenerate((err) => {
    if (err) return res.status(500).json({ error: 'Session error' });
    req.session.userId = user.id;
    audit(user.id, action, { ip: req.ip });
    res.json({ user: { id: user.id, email: user.email, role: user.role }, csrf: csrfToken(req) });
  });
}

// Only the loopback-only, in-memory demo started by scripts/demo.js.
router.post('/demo/login', (req, res) => {
  const localHosts = ['127.0.0.1:' + config.port, 'localhost:' + config.port];
  if (!config.localDemo || req.socket.remoteAddress !== '127.0.0.1' || !localHosts.includes(req.get('host'))) {
    return res.sendStatus(403);
  }
  signIn(req, res, one('SELECT id, email, role FROM users WHERE email = ?', config.adminEmail), 'demo_login');
});

router.post('/login', loginLimiter, (req, res) => {
  const { email, password } = req.body || {};
  const user = verifyLogin(email, password);
  if (!user) {
    audit(null, 'login_failed', { email: String(email || '').slice(0, 100), ip: req.ip });
    return res.status(401).json({ error: 'Wrong email or password.' });
  }
  signIn(req, res, user, 'login');
});

// First run only: create the admin with the one-time code from the server log.
router.post('/setup/admin', loginLimiter, (req, res) => {
  const out = createFirstAdmin(req.body || {});
  if (out.error) {
    audit(null, 'setup_admin_failed', { ip: req.ip, reason: out.status });
    return res.status(out.status).json({ error: out.error });
  }
  signIn(req, res, one('SELECT id, email, role FROM users WHERE id = ?', out.id), 'setup_admin_created');
});

router.post('/logout', (req, res) => {
  if (req.session.userId) goOffline(req.session.userId);
  req.session.destroy(() => res.json({ ok: true }));
});

export default router;
