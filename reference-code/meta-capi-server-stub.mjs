/**
 * Hearthstone Goods — Staging Lab Reference Specimen
 * Zero-dependency Node.js Meta Conversions API (CAPI) server payload builder.
 *
 * Normalizes and SHA-256 hashes customer PII per Meta CAPI specification and
 * derives the exact same deterministic event_id sent as eventID by the browser
 * Meta Pixel Purchase tag (tagId 306) so Meta Events Manager deduplicates hits.
 */
import crypto from 'node:crypto';

export function sha256Normalized(value) {
  if (!value || typeof value !== 'string') return undefined;
  const normalized = value.trim().toLowerCase();
  if (!normalized) return undefined;
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
}

export function buildPurchaseEventId(transactionId, dateStamp = '20261203') {
  const cleanOrder = String(transactionId || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  return `evt_hsg_${dateStamp}_${cleanOrder}`;
}

export function buildMetaCapiPurchasePayload({
  transactionId,
  eventId,
  value,
  currency = 'USD',
  eventSourceUrl,
  customer = {},
  clientIpAddress,
  clientUserAgent,
  fbp,
  fbc,
  targetingConsentGranted = false,
  gpcEnabled = false,
  eventTime = Math.floor(Date.now() / 1000)
}) {
  if (!targetingConsentGranted || gpcEnabled) {
    return { skipped: true, reason: gpcEnabled ? 'gpc_enforced' : 'targeting_consent_denied', data: [] };
  }

  const resolvedEventId = eventId || buildPurchaseEventId(transactionId);
  const userData = {};
  const em = sha256Normalized(customer.email);
  const ph = sha256Normalized(String(customer.phone || '').replace(/\D/g, ''));
  const fn = sha256Normalized(customer.firstName);
  const ln = sha256Normalized(customer.lastName);

  if (em) userData.em = [em];
  if (ph) userData.ph = [ph];
  if (fn) userData.fn = [fn];
  if (ln) userData.ln = [ln];
  if (clientIpAddress) userData.client_ip_address = clientIpAddress;
  if (clientUserAgent) userData.client_user_agent = clientUserAgent;
  if (fbp) userData.fbp = fbp;
  if (fbc) userData.fbc = fbc;

  return {
    skipped: false,
    data: [
      {
        event_name: 'Purchase',
        event_time: eventTime,
        action_source: 'website',
        event_id: resolvedEventId,
        event_source_url: eventSourceUrl,
        user_data: userData,
        custom_data: {
          currency,
          value: Number(value) || 0,
          order_id: transactionId
        }
      }
    ]
  };
}
