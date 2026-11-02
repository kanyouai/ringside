import express from 'express';
import { one, all } from '../db.js';
import { audit } from '../audit.js';
import { createCampaign, campaignView, setCampaignStatus, CAMPAIGN_DEFAULTS } from '../campaigns.js';

const router = express.Router();

router.get('/campaigns', (req, res) => {
  res.json({ defaults: CAMPAIGN_DEFAULTS, campaigns: all('SELECT * FROM campaigns ORDER BY id DESC LIMIT 50').map(campaignView) });
});

router.post('/campaigns', (req, res) => {
  const { name, listId, leadIds, settings } = req.body || {};
  if (!listId && !leadIds?.length) return res.status(400).json({ error: 'Pick a list or some leads.' });
  const out = createCampaign({ name, listId, leadIds, settings, user: req.user });
  if (out.error) return res.status(409).json(out);
  audit(req.user.id, 'campaign_started', { campaignId: out.campaignId, queued: out.queued, skipped: out.skipped.length });
  res.json(out);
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
