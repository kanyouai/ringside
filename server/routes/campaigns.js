import express from 'express';
import { one, all } from '../db.js';
import { audit } from '../audit.js';
import { getSetting, setSetting } from '../settings.js';
import { requireAdmin } from '../auth.js';
import {
  createCampaign, previewCampaign, normaliseSettings, campaignView, setCampaignStatus, CAMPAIGN_DEFAULTS,
} from '../campaigns.js';
import { endActiveAiCalls, ACTIVE_STATUSES } from '../calls.js';

const router = express.Router();

const control = () => ({
  aiCallsStopped: Boolean(getSetting('ai_calls_stopped')),
  maxConcurrentAiCalls: Number(getSetting('max_concurrent_ai_calls')) || 1,
  liveAiCalls: one(`SELECT COUNT(*) AS n FROM calls WHERE mode = 'ai' AND status IN (${ACTIVE_STATUSES.map(() => '?').join(',')})`, ...ACTIVE_STATUSES).n,
});

router.get('/campaigns', (req, res) => {
  res.json({ defaults: CAMPAIGN_DEFAULTS, control: control(), campaigns: all('SELECT * FROM campaigns ORDER BY id DESC LIMIT 50').map(campaignView) });
});

// Who would be called and who is excluded (with reasons). Changes nothing.
router.post('/campaigns/preview', (req, res) => {
  const { listId, leadIds, settings } = req.body || {};
  if (!listId && !leadIds?.length) return res.status(400).json({ error: 'Pick a contact list or some contacts.' });
  const normalised = normaliseSettings(settings);
  res.json({ ...previewCampaign({ listId, leadIds }), settings: normalised });
});

router.post('/campaigns', (req, res) => {
  const { name, listId, leadIds, settings, confirm } = req.body || {};
  if (!listId && !leadIds?.length) return res.status(400).json({ error: 'Pick a contact list or some contacts.' });
  if (confirm !== true) return res.status(400).json({ error: 'Review the preview and confirm the launch.' });
  if (getSetting('ai_calls_stopped')) return res.status(409).json({ error: 'AI calling is stopped for the whole app. Resume it first.' });
  const out = createCampaign({ name, listId, leadIds, settings, user: req.user });
  if (out.error) return res.status(409).json(out);
  audit(req.user.id, 'campaign_started', { campaignId: out.campaignId, queued: out.queued, skipped: out.skipped.length });
  res.json(out);
});

// App-wide controls. "stop-all" blocks every new AI call, including test calls;
// calls already in progress continue unless "end-active" is used as well.
router.post('/ai-calling/stop', (req, res) => {
  setSetting('ai_calls_stopped', true);
  audit(req.user.id, 'ai_calling_stopped', {});
  res.json(control());
});

router.post('/ai-calling/resume', requireAdmin, (req, res) => {
  setSetting('ai_calls_stopped', false);
  audit(req.user.id, 'ai_calling_resumed', {});
  res.json(control());
});

router.post('/ai-calling/end-active', async (req, res) => {
  const out = await endActiveAiCalls();
  audit(req.user.id, 'ai_calls_ended', out);
  res.json({ ...out, ...control() });
});

router.post('/campaigns/:id/:action', (req, res) => {
  const map = { pause: 'paused', resume: 'running', stop: 'stopped' };
  const status = map[req.params.action];
  if (!status) return res.status(400).json({ error: 'Unknown action' });
  const c = one('SELECT * FROM campaigns WHERE id = ?', req.params.id);
  if (!c) return res.status(404).json({ error: 'Campaign not found' });
  if (['stopped', 'completed'].includes(c.status)) return res.status(409).json({ error: `Campaign is already ${c.status}.` });
  audit(req.user.id, `campaign_${req.params.action}`, { campaignId: c.id });
  res.json(setCampaignStatus(c.id, status));
});

export default router;
