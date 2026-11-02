import { parsePhoneNumberFromString } from 'libphonenumber-js/max';

const LINE_TYPES = {
  MOBILE: 'mobile', FIXED_LINE: 'landline', FIXED_LINE_OR_MOBILE: 'landline_or_mobile',
  VOIP: 'voip', TOLL_FREE: 'toll_free', PREMIUM_RATE: 'premium', SHARED_COST: 'shared_cost',
  PERSONAL_NUMBER: 'personal', PAGER: 'pager', UAN: 'uan', VOICEMAIL: 'voicemail',
};

/**
 * Normalise a raw phone string to E.164 and run the free local format check.
 * Excel often drops the leading 0 from UK numbers (7700900123) — that still parses.
 */
export function normalisePhone(raw, defaultCountry = 'GB') {
  const input = String(raw ?? '').trim();
  if (!input) return { e164: null, valid: false, lineType: null, country: null };
  const cleaned = input.replace(/^00/, '+').replace(/[^\d+]/g, '');
  const parsed = parsePhoneNumberFromString(cleaned, defaultCountry);
  if (!parsed) return { e164: null, valid: false, lineType: null, country: null };
  return {
    e164: parsed.number,
    valid: parsed.isValid(),
    lineType: LINE_TYPES[parsed.getType()] || null,
    country: parsed.country || null,
    national: parsed.formatNational(),
  };
}

export function formatNational(e164) {
  const p = e164 && parsePhoneNumberFromString(e164);
  return p ? p.formatNational() : e164 || '';
}

export function countryOf(e164) {
  return (e164 && parsePhoneNumberFromString(e164)?.country) || null;
}

export const isUk = (e164) => typeof e164 === 'string' && e164.startsWith('+44');
