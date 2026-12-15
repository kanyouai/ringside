import twilio from 'twilio';
import { config, twilioConfigured } from './config.js';
import './secrets.js'; // keys edited in Settings → API keys take precedence over .env
import { demoTwilio } from './demo.js';

let client = null;
let clientFor = '';
let injected = false;

/** Twilio REST client, rebuilt when the credentials change. Tests swap it with setTwilioClient(). */
export function tw() {
  if (injected) return client;
  if (config.demoMode) return demoTwilio; // never a real client in demo mode
  if (!twilioConfigured()) throw new Error('Twilio is not configured. Add your Account SID and Auth token in Settings → API keys.');
  const key = `${config.twilio.accountSid}:${config.twilio.authToken}`;
  if (!client || clientFor !== key) {
    client = twilio(config.twilio.accountSid, config.twilio.authToken);
    clientFor = key;
  }
  return client;
}

export function setTwilioClient(c) { client = c; injected = true; }

export const identityFor = (userId) => `user_${userId}`;

export function accessToken(userId, ttl = 3600) {
  const { AccessToken } = twilio.jwt;
  const t = config.twilio;
  const token = new AccessToken(t.accountSid, t.apiKeySid, t.apiKeySecret, { identity: identityFor(userId), ttl });
  token.addGrant(new AccessToken.VoiceGrant({ outgoingApplicationSid: t.twimlAppSid, incomingAllow: true }));
  return token.toJwt();
}

export const VoiceResponse = twilio.twiml.VoiceResponse;

export const publicUrl = (path) => `${config.appUrl}${path}`;

/** Express middleware: reject webhooks without a valid X-Twilio-Signature. */
export function validateTwilio(req, res, next) {
  if (!config.twilio.validateSignature) return next();
  const signature = req.get('x-twilio-signature') || '';
  const url = publicUrl(req.originalUrl);
  const ok = twilio.validateRequest(config.twilio.authToken, signature, url, req.body || {});
  if (!ok) {
    console.warn(`[twilio] invalid signature for ${req.originalUrl}`);
    return res.status(403).type('text/plain').send('Invalid signature');
  }
  next();
}

export function twiml(res, response) {
  res.type('text/xml').send(response.toString());
}
