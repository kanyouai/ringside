import twilio from 'twilio';
import { config, twilioConfigured } from './config.js';

let client = null;

/** Twilio REST client. Tests swap it with setTwilioClient(). */
export function tw() {
  if (client) return client;
  if (!twilioConfigured()) throw new Error('Twilio is not configured. Fill in TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN.');
  client = twilio(config.twilio.accountSid, config.twilio.authToken);
  return client;
}

export function setTwilioClient(c) { client = c; }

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
