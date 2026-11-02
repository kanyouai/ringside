import express from 'express';
import { loginLimiter, csrfToken } from '../auth.js';
import { verifyLogin } from '../users.js';
import { audit } from '../audit.js';
import { goOffline } from '../calls.js';
import { one } from '../db.js';

const router = express.Router();

// Who am I + CSRF token (works before login too, for the login form).
router.get('/session', (req, res) => {
  const user = req.session.userId ? one('SELECT id, email, role FROM users WHERE id = ?', req.session.userId) : null;
  res.json({ user, csrf: csrfToken(req) });
});

router.post('/login', loginLimiter, (req, res) => {
  const { email, password } = req.body || {};
  const user = verifyLogin(email, password);
  if (!user) {
    audit(null, 'login_failed', { email: String(email || '').slice(0, 100), ip: req.ip });
    return res.status(401).json({ error: 'Wrong email or password.' });
  }
  req.session.regenerate((err) => {
    if (err) return res.status(500).json({ error: 'Session error' });
    req.session.userId = user.id;
    audit(user.id, 'login', { ip: req.ip });
    res.json({ user: { id: user.id, email: user.email, role: user.role }, csrf: csrfToken(req) });
  });
});

router.post('/logout', (req, res) => {
  if (req.session.userId) goOffline(req.session.userId);
  req.session.destroy(() => res.json({ ok: true }));
});

export default router;
