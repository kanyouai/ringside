import { config, twilioConfigured, voiceConfigured } from './config.js';
import { createApp } from './app.js';
import { ensureAdmin } from './users.js';
import { startJobs } from './jobs.js';
import { registerLookupJobs } from './leads.js';
import { registerCallJobs } from './calls.js';
import { startCampaignRunner } from './campaigns.js';

console.log(`[seed] ${ensureAdmin()}`);
registerLookupJobs();
registerCallJobs();
startJobs();
startCampaignRunner();

createApp().listen(config.port, () => {
  console.log(`Kanyou Dialer listening on :${config.port} — ${config.appUrl}`);
  if (!twilioConfigured()) console.warn('[twilio] not configured: lookups are local-only and calls are disabled.');
  else if (!voiceConfigured()) console.warn('[twilio] API key / TwiML App / caller ID missing: browser calling is disabled.');
});
