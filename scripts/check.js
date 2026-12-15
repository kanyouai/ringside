#!/usr/bin/env node
// Syntax-check every JavaScript file (no build step, so this catches typos before tests run).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dirs = ['server', 'public/js', 'scripts', 'test', 'agent/src', 'agent/test'];
const files = [];
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.js')) files.push(p);
  }
};
for (const d of dirs) if (fs.existsSync(path.join(root, d))) walk(path.join(root, d));

let failed = 0;
for (const f of files) {
  try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); } catch (e) {
    failed++;
    console.error(`✖ ${path.relative(root, f)}\n${e.stderr.toString()}`);
  }
}
console.log(`${files.length - failed}/${files.length} files OK`);
process.exit(failed ? 1 : 0);
