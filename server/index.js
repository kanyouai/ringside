import { config, validateConfig, twilioConfigured, voiceConfigured } from './config.js';
import { createApp } from './app.js';
import { ensureAdmin, setupCode } from './users.js';
import { startJobs } from './jobs.js';
import { registerLookupJobs } from './leads.js';
import { registerCallJobs, recoverCallsOnStartup } from './calls.js';
import { startCampaignRunner } from './campaigns.js';
import { seedDemo } from './demo.js';

// Check configuration before any job or campaign can start.
const { errors, warnings } = validateConfig();
for (const w of warnings) console.warn(`[config] ${w}`);
if (errors.length) {
  for (const e of errors) console.error(`[config] ${e}`);
  if (config.isProd) {
    console.error('[config] Refusing to start. Fix the values above in .env, then restart.');
    process.exit(1);
  }
}

console.log(`[seed] ${ensureAdmin()}`);
if (config.demoMode) console.log(`[demo] ${seedDemo()}`);
const recovered = recoverCallsOnStartup();
if (recovered) console.warn(`[recovery] ${recovered} AI call(s) were being placed when the server stopped. They are marked "Needs review" and will not be retried automatically.`);
registerLookupJobs();
registerCallJobs();
startJobs();
startCampaignRunner();

const local = !config.isProd && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(config.appUrl);
const server = createApp().listen(config.port, config.localDemo || local ? '127.0.0.1' : undefined, () => {
  console.log(`Ringside listening on :${config.port} — ${config.appUrl}${config.demoMode ? ' (DEMO MODE: no real calls or messages)' : ''}`);
  const code = setupCode();
  if (code) console.log(`[setup] No account yet. Open ${config.appUrl} and enter this one-time setup code: ${code}`);
  if (config.localDemo && process.argv.includes('--open') && process.platform === 'win32') {
    import('node:child_process').then(({ execFile }) => execFile('explorer.exe', [config.appUrl], { windowsHide: true }, () => {}));
  }
  if (config.demoMode) return;
  if (!twilioConfigured()) console.warn('[twilio] not connected yet: calls are disabled until you connect Twilio in Settings.');
  else if (!voiceConfigured()) console.warn('[twilio] browser calling keys missing: connect Twilio in Settings to finish setup.');
});
server.on('error', e => {
  if (e.code !== 'EADDRINUSE') throw e;
  console.error('Port ' + config.port + ' is busy. Stop the other server or choose another PORT and update APP_URL.');
  process.exit(1);
});
