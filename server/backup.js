// Consistent online backup of the SQLite database (safe while the app runs).
//   docker compose exec -T app node server/backup.js   (or: docker exec kanyou-app node server/backup.js)
import path from 'node:path';
import fs from 'node:fs';
import { db } from './db.js';
import { config } from './config.js';

const dir = path.join(config.dataDir, 'backups');
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, 'dialer-latest.db');
await db.backup(file);
console.log(`backed up to ${file}`);
