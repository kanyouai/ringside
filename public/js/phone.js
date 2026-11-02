// Browser phone: wraps the Twilio Voice SDK Device and exposes one call state
// that every page (dialer, AI take-over, inbound) subscribes to.
import { get, post } from './api.js';

const listeners = new Set();
export const phone = {
  device: null,
  call: null,
  status: 'offline', // offline | ready | connecting | ringing | in-progress | ended | error
  error: '',
  callId: null,
  leadId: null,
  label: '',
  startedAt: null, // when the other side answered
  muted: false,
  level: 0,
  incoming: null, // pending inbound Twilio Call
};

function emit() { for (const fn of listeners) fn(phone); }
export function subscribe(fn) { listeners.add(fn); fn(phone); return () => listeners.delete(fn); }
const set = (patch) => { Object.assign(phone, patch); emit(); };

export const isLive = () => ['connecting', 'ringing', 'in-progress'].includes(phone.status);

let presenceTimer = null;
async function presence(online) {
  try { await post('/presence', { online }); } catch { /* offline is fine */ }
}

async function waitForSdk() {
  for (let i = 0; i < 100 && !window.Twilio?.Device; i++) await new Promise((r) => setTimeout(r, 50));
  if (!window.Twilio?.Device) throw new Error('Twilio Voice SDK failed to load');
}

let starting = null;
/** Start the phone once per session. Safe to call repeatedly. */
export function initPhone() {
  starting ||= startDevice().finally(() => { if (!phone.device) starting = null; });
  return starting;
}

async function startDevice() {
  let tok;
  try {
    tok = await get('/token');
  } catch (e) {
    set({ status: 'offline', error: e.message });
    return phone;
  }
  await waitForSdk();
  const device = new window.Twilio.Device(tok.token, {
    codecPreferences: ['opus', 'pcmu'],
    closeProtection: 'A call is in progress. Leave anyway?',
    logLevel: 'warn',
    tokenRefreshMs: 60_000,
  });
  phone.device = device;
  device.on('registered', () => {
    set({ status: phone.call ? phone.status : 'ready', error: '' });
    presence(true);
    clearInterval(presenceTimer);
    presenceTimer = setInterval(() => presence(true), 30_000);
  });
  device.on('unregistered', () => { clearInterval(presenceTimer); if (!phone.call) set({ status: 'offline' }); });
  device.on('error', (err) => {
    console.warn('[phone]', err);
    set({ error: err.message || String(err), ...(phone.call ? {} : { status: 'error' }) });
  });
  device.on('tokenWillExpire', async () => {
    try { device.updateToken((await get('/token')).token); } catch (e) { console.warn('[phone] token refresh failed', e); }
  });
  device.on('incoming', (call) => {
    const params = call.customParameters;
    if (params.get('takeover')) {
      // The AI agent handed this call to us — pick up straight away.
      call.accept();
      attach(call, { callId: Number(params.get('takeover')), label: 'Taken over from AI' });
      set({ status: 'in-progress', startedAt: Date.now() });
      window.dispatchEvent(new CustomEvent('kd:takeover', { detail: { callId: Number(params.get('takeover')) } }));
      return;
    }
    set({ incoming: call });
    const clear = () => { if (phone.incoming === call) set({ incoming: null }); };
    call.on('cancel', clear);
    call.on('disconnect', clear);
    call.on('reject', clear);
    window.dispatchEvent(new CustomEvent('kd:incoming', { detail: { call, business: params.get('business'), callId: Number(params.get('inboundCallId')) } }));
  });
  window.addEventListener('beforeunload', () => presence(false));
  await device.register();
  return phone;
}

function attach(call, { callId, leadId = null, label = '' }) {
  set({ call, callId, leadId, label, muted: false, level: 0, startedAt: null });
  call.on('ringing', () => set({ status: 'ringing' }));
  // With answerOnBridge the browser leg is only accepted once the lead answers.
  call.on('accept', () => set({ status: 'in-progress', startedAt: phone.startedAt || Date.now() }));
  call.on('volume', (input) => { phone.level = input; for (const fn of listeners) fn(phone, 'level'); });
  call.on('mute', (muted) => set({ muted }));
  const end = () => {
    if (phone.call !== call) return;
    set({ status: 'ended', call: null, level: 0 });
  };
  call.on('disconnect', end);
  call.on('cancel', end);
  call.on('reject', end);
  call.on('error', (e) => { set({ error: e.message }); end(); });
}

/** Mark the call answered when the server reports the lead picked up. */
export function markAnswered(callId) {
  if (phone.callId === callId && phone.call && phone.status !== 'in-progress') set({ status: 'in-progress', startedAt: Date.now() });
}

export async function placeCall({ callId, leadId, label }) {
  if (!phone.device) throw new Error(phone.error || 'Phone is not connected. Check Twilio settings.');
  if (isLive()) throw new Error('You are already on a call.');
  set({ status: 'connecting', error: '' });
  const call = await phone.device.connect({ params: { callId: String(callId) } });
  attach(call, { callId, leadId, label });
  set({ status: 'connecting' });
  return call;
}

export function acceptIncoming(meta = {}) {
  const call = phone.incoming;
  if (!call) return;
  call.accept();
  attach(call, { callId: meta.callId || null, label: meta.label || 'Inbound call' });
  set({ incoming: null, status: 'in-progress', startedAt: Date.now() });
}
export function rejectIncoming() { phone.incoming?.reject(); set({ incoming: null }); }

export function hangup() { phone.call?.disconnect(); }
export function toggleMute() { if (phone.call) phone.call.mute(!phone.call.isMuted()); }
export function sendDigits(d) { phone.call?.sendDigits(d); }
export function resetEnded() { if (phone.status === 'ended') set({ status: phone.device ? 'ready' : 'offline', callId: null, leadId: null, startedAt: null }); }
