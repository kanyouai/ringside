import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { one, insert, run, now } from './db.js';
import { config } from './config.js';

export const ROLES = ['admin', 'caller'];
const ROUNDS = Number(process.env.BCRYPT_ROUNDS) || 12;
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', ROUNDS);

export function createUser(email, password, role = 'caller') {
  if (!ROLES.includes(role)) throw new Error('Invalid role');
  const hash = bcrypt.hashSync(password, ROUNDS);
  return insert('users', { email: email.toLowerCase().trim(), password_hash: hash, role, created_at: now() });
}

export function setPassword(userId, password) {
  run('UPDATE users SET password_hash = ? WHERE id = ?', bcrypt.hashSync(password, ROUNDS), userId);
}

export function verifyLogin(email, password) {
  const user = one('SELECT * FROM users WHERE email = ?', String(email || '').toLowerCase().trim());
  // Compare against a dummy hash when the user is unknown, so timing doesn't reveal accounts.
  const hash = user?.password_hash || DUMMY_HASH;
  const ok = bcrypt.compareSync(String(password || ''), hash);
  return ok && user ? user : null;
}

export const userCount = () => one('SELECT COUNT(*) AS n FROM users').n;

// First run without ADMIN_EMAIL/ADMIN_PASSWORD: the server prints a one-time code to its
// log, and only someone who can read the log can create the first admin in the browser.
let code = null;
export function setupCode() {
  if (userCount() > 0) { code = null; return null; }
  if (!code) {
    const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    code = Array.from({ length: 8 }, () => A[crypto.randomInt(A.length)]).join('').replace(/^(.{4})/, '$1-');
  }
  return code;
}

/** Create the first admin. Fails once any user exists, or with a wrong code. */
export function createFirstAdmin({ setupCode: given, email, password }) {
  const expected = setupCode();
  if (!expected) return { error: 'Setup is already complete. Sign in instead.', status: 409 };
  const a = Buffer.from(String(given || '').trim().toUpperCase());
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { error: 'That setup code is not right. It is printed in the server log (docker compose logs app).', status: 403 };
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(email || ''))) return { error: 'Enter a valid email address.', status: 400 };
  if (String(password || '').length < 12) return { error: 'Use a password of at least 12 characters.', status: 400 };
  const id = createUser(email, password, 'admin');
  code = null;
  return { id };
}

/** Create the admin from .env if no admin exists yet. Returns a status string. */
export function ensureAdmin({ reset = false } = {}) {
  const { adminEmail, adminPassword } = config;
  if (!adminEmail || !adminPassword) return userCount() ? 'users exist' : 'no admin yet: create one in the browser with the setup code';
  const existing = one('SELECT id FROM users WHERE email = ?', adminEmail.toLowerCase().trim());
  if (existing) {
    if (reset) { setPassword(existing.id, adminPassword); return `password reset for ${adminEmail}`; }
    return `admin ${adminEmail} already exists`;
  }
  createUser(adminEmail, adminPassword, 'admin');
  return `created admin ${adminEmail}`;
}
