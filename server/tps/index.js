// Pluggable TPS/CTPS screening. To add a real provider, create a module with
// `check(phones: string[]) => Promise<{ phone, status: 'clear'|'registered'|'unknown' }[]>`,
// register it below, and set TPS_PROVIDER / TPS_API_KEY in .env.
import { config } from '../config.js';
import stub from './stub.js';

const providers = { stub };

export function tpsProvider() {
  const p = providers[config.tps.provider];
  if (!p) throw new Error(`Unknown TPS_PROVIDER "${config.tps.provider}"`);
  return p;
}

const REGISTERED = /^(y|yes|true|1|tps|ctps|registered|on tps|listed|matched|blocked|fail)/i;
const CLEAR = /^(n|no|false|0|clear|clean|ok|pass|not registered|not listed|unmatched|callable)/i;

/**
 * Parse a screened file from a TPS screening service.
 * Rows: [{ phone, status }] where status may be blank (then `assume` decides).
 */
export function interpretScreenedRows(headers, rows, assume = 'clear') {
  const norm = headers.map((h) => h.toLowerCase());
  let phoneCol = norm.findIndex((h) => /phone|number|tel|mobile/.test(h));
  if (phoneCol < 0) phoneCol = 0;
  const statusCol = norm.findIndex((h, i) => i !== phoneCol && /tps|status|result|registered|flag|match/.test(h));
  return rows.map((r) => {
    const raw = String(r[statusCol] ?? '').trim();
    let status = assume;
    if (statusCol >= 0 && raw) status = REGISTERED.test(raw) ? 'registered' : CLEAR.test(raw) ? 'clear' : assume;
    return { phone: r[phoneCol], status };
  });
}
