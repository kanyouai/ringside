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

/** Create the admin from .env if no admin exists yet. Returns a status string. */
export function ensureAdmin({ reset = false } = {}) {
  const { adminEmail, adminPassword } = config;
  if (!adminEmail || !adminPassword) return 'skipped: ADMIN_EMAIL / ADMIN_PASSWORD not set';
  const existing = one('SELECT id FROM users WHERE email = ?', adminEmail.toLowerCase().trim());
  if (existing) {
    if (reset) { setPassword(existing.id, adminPassword); return `password reset for ${adminEmail}`; }
    return `admin ${adminEmail} already exists`;
  }
  createUser(adminEmail, adminPassword, 'admin');
  return `created admin ${adminEmail}`;
}
