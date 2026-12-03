#!/usr/bin/env node
/**
 * Hearthstone Goods — Staging Lab Verification Harness
 * Pure Node.js (stdlib only, zero external dependencies).
 *
 * Verifies:
 *  1. Basic Google Consent Mode v2 + OneTrust bridge + GPC override + same-page revocation
 *     across all 5 privacy states using simulated browser globals in a Node VM:
 *       - State 1: No Choice (initial page load)
 *       - State 2: Reject (OneTrust C0001 only)
 *       - State 3: Accept (OneTrust C0001,C0002,C0004)
 *       - State 4: Withdraw on same page (Accept -> Revoke without reload + fbq consent revoke)
 *       - State 5: GPC enabled (navigator.globalPrivacyControl === true)
 *  2. Export v2-format GTM template wiring, numeric Ads conversionId, Conversion Linker,
 *     Meta Pixel Base Code, consent gates, & dedup keys.
 *  3. Meta CAPI server payload stub: SHA-256 PII hashing, deterministic event_id parity,
 *     and consent/GPC enforcement.
 *  4. JSON-LD @graph structured data pack (Organization, WebSite, Product/Offer, FAQPage, BreadcrumbList).
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  buildMetaCapiPurchasePayload,
  buildPurchaseEventId
} from '../reference-code/meta-capi-server-stub.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const CONSENT_GATE_PATH = path.join(ROOT_DIR, 'reference-code', 'consent-gate.js');
const GTM_CONTAINER_PATH = path.join(ROOT_DIR, 'reference-code', 'gtm-container-strict-optin.json');
const SCHEMA_PACK_PATH = path.join(ROOT_DIR, 'reference-code', 'schema-geo-pack.json');

const consentGateSource = fs.readFileSync(CONSENT_GATE_PATH, 'utf8');

/**
 * Builds simulated browser globals inside a Node VM with realistic document.cookie,
 * head.appendChild script capture, event listeners, history API, and navigator.
 */
function createBrowserSandbox({
  gpc = false,
  initialCookies = {},
  hostname = 'hearthstonegoods.example',
  withFbqSpy = false
} = {}) {
  const cookieJar = new Map(Object.entries(initialCookies));
  const listeners = new Map();
  const networkLog = [];
  const appendedScripts = [];
  const fbqCalls = [];

  const documentObj = {
    title: 'Kiln-Fired Stoneware Dutch Oven | Hearthstone Goods',
    get cookie() {
      return Array.from(cookieJar.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    },
    set cookie(raw) {
      const parts = String(raw).split(';').map((p) => p.trim());
      if (!parts.length) return;
      const [nameVal, ...attrs] = parts;
      const eqIdx = nameVal.indexOf('=');
      if (eqIdx === -1) return;
      const name = nameVal.slice(0, eqIdx).trim();
      const value = nameVal.slice(eqIdx + 1).trim();

      let expired = false;
      for (const attr of attrs) {
        const lower = attr.toLowerCase();
        if (lower === 'max-age=0' || lower.startsWith('expires=thu, 01 jan 1970')) {
          expired = true;
        }
      }

      if (expired) {
        cookieJar.delete(name);
      } else {
        cookieJar.set(name, value);
      }
    },
    createElement(tagName) {
      const attrs = {};
      return {
        tagName: String(tagName).toUpperCase(),
        async: false,
        src: '',
        setAttribute(k, v) {
          attrs[k] = String(v);
        },
        getAttribute(k) {
          return attrs[k];
        }
      };
    },
    head: {
      appendChild(el) {
        appendedScripts.push(el);
        if (el && el.src) {
          networkLog.push({ type: 'script', url: el.src });
        }
        return el;
      }
    }
  };
  documentObj.documentElement = documentObj.head;
  documentObj.body = documentObj.head;

  const locationObj = {
    hostname,
    pathname: '/products/kiln-stoneware-dutch-oven',
    href: `https://${hostname}/products/kiln-stoneware-dutch-oven`
  };

  const historyObj = {
    pushState(_state, _title, url) {
      if (typeof url === 'string') {
        locationObj.pathname = url;
        locationObj.href = `https://${hostname}${url}`;
      }
    }
  };

  const windowObj = {
    document: documentObj,
    location: locationObj,
    history: historyObj,
    navigator: {
      userAgent: 'Mozilla/5.0 (StagingLab Harness)',
      globalPrivacyControl: gpc
    },
    OnetrustActiveGroups: '',
    addEventListener(eventName, handler) {
      if (!listeners.has(eventName)) listeners.set(eventName, []);
      listeners.get(eventName).push(handler);
    },
    dispatchEvent(eventObj) {
      const name = typeof eventObj === 'string' ? eventObj : eventObj.type;
      const handlers = listeners.get(name) || [];
      for (const fn of handlers) {
        fn(eventObj);
      }
      return true;
    },
    Date,
    encodeURIComponent,
    Object,
    Array,
    Boolean,
    String,
    Number,
    RegExp
  };

  if (withFbqSpy) {
    windowObj.fbq = function (...args) {
      fbqCalls.push(args);
    };
  }

  windowObj.window = windowObj;
  windowObj.self = windowObj;
  windowObj.globalThis = windowObj;

  const context = vm.createContext(windowObj);
  vm.runInContext(consentGateSource, context, { filename: 'consent-gate.js' });

  function getGtagCommands() {
    return (windowObj.dataLayer || [])
      .filter((entry) => entry && typeof entry.length === 'number' && typeof entry[0] === 'string')
      .map((entry) => Array.from(entry));
  }

  function getDataLayerObjects() {
    return (windowObj.dataLayer || []).filter(
      (entry) => entry && typeof entry === 'object' && typeof entry.length !== 'number'
    );
  }

  return {
    window: windowObj,
    cookieJar,
    networkLog,
    appendedScripts,
    fbqCalls,
    getGtagCommands,
    getDataLayerObjects
  };
}

const results = [];

function runTest(section, name, fn) {
  try {
    fn();
    results.push({ section, name, status: 'PASS' });
  } catch (err) {
    results.push({ section, name, status: 'FAIL', error: err.message });
  }
}

// ============================================================================
// PART 1: 5-STATE PRIVACY & CONSENT GATE VERIFICATION
// ============================================================================

runTest('Privacy States', 'State 1 — No Choice: defaults denied, wait_for_update=500, 0 analytics/ads scripts & cookies, SPA blocked', () => {
  const env = createBrowserSandbox({
    gpc: false,
    initialCookies: { OptanonConsent: 'isGpcEnabled=0&datestamp=2026-12-03' }
  });

  const cmds = env.getGtagCommands();
  const defaultCmd = cmds.find((c) => c[0] === 'consent' && c[1] === 'default');
  assert.ok(defaultCmd, 'Expected gtag("consent", "default", ...) before GTM load');
  assert.equal(defaultCmd[2].analytics_storage, 'denied');
  assert.equal(defaultCmd[2].ad_storage, 'denied');
  assert.equal(defaultCmd[2].ad_user_data, 'denied');
  assert.equal(defaultCmd[2].ad_personalization, 'denied');
  assert.equal(defaultCmd[2].wait_for_update, 500);

  const redactionCmd = cmds.find((c) => c[0] === 'set' && c[1] === 'ads_data_redaction');
  assert.ok(redactionCmd && redactionCmd[2] === true, 'Expected ads_data_redaction=true');

  assert.equal(env.networkLog.length, 0, 'Expected 0 analytics/ads scripts loaded pre-consent');
  assert.equal(env.window['ga-disable-G-HSG4LAB001'], true, 'Expected GA4 disabled before opt-in');
  assert.equal(env.cookieJar.has('_ga'), false);
  assert.equal(env.cookieJar.has('_fbp'), false);

  const pvDispatched = env.window.HearthstoneConsentGate.trackPageView('/collections/stoneware');
  assert.equal(pvDispatched, false, 'Expected SPA pageview blocked prior to consent');
  assert.equal(
    env.getDataLayerObjects().some((e) => e.event === 'hs_virtual_pageview'),
    false
  );
});

runTest('Privacy States', 'State 2 — Reject (C0001 only): remains denied, 0 analytics/ads scripts & cookies, SPA blocked', () => {
  const env = createBrowserSandbox({ gpc: false });

  env.window.OnetrustActiveGroups = ',C0001,';
  env.window.dispatchEvent({ type: 'OneTrustGroupsUpdated' });

  const state = env.window.HearthstoneConsentGate.getState();
  assert.equal(state.consent.analytics_storage, 'denied');
  assert.equal(state.consent.ad_storage, 'denied');
  assert.equal(state.consent.ad_user_data, 'denied');
  assert.equal(state.consent.ad_personalization, 'denied');
  assert.equal(state.gtmLoaded, false, 'GTM must not load when user rejects non-essential groups');
  assert.equal(env.networkLog.length, 0, 'Expected 0 analytics/ads script requests on Reject');
  assert.equal(env.window['ga-disable-G-HSG4LAB001'], true);

  const evDispatched = env.window.HearthstoneConsentGate.trackEvent('add_to_cart', { value: 168 });
  assert.equal(evDispatched, false, 'Expected tracking event blocked after Reject');
});

runTest('Privacy States', 'State 3 — Accept (C0001,C0002,C0004): pushes hs_consent_updated, loads GTM once, fires purchase', () => {
  const env = createBrowserSandbox({ gpc: false });

  env.window.OnetrustActiveGroups = ',C0001,C0002,C0004,';
  env.window.dispatchEvent({ type: 'OneTrustGroupsUpdated' });

  const state = env.window.HearthstoneConsentGate.getState();
  assert.equal(state.consent.analytics_storage, 'granted');
  assert.equal(state.consent.ad_storage, 'granted');
  assert.equal(state.consent.ad_user_data, 'granted');
  assert.equal(state.consent.ad_personalization, 'granted');
  assert.equal(state.gtmLoaded, true, 'GTM container should inject after opt-in');
  assert.equal(env.window['ga-disable-G-HSG4LAB001'], false);
  assert.equal(env.networkLog.length, 1);
  assert.match(env.networkLog[0].url, /^https:\/\/www\.googletagmanager\.com\/gtm\.js\?id=GTM-HSG4LAB$/);

  const dlAfterConsent = env.getDataLayerObjects();
  assert.ok(
    dlAfterConsent.some((e) => e.event === 'hs_consent_updated'),
    'Expected distinct hs_consent_updated dataLayer event'
  );
  assert.equal(
    dlAfterConsent.some((e) => e.event === 'OneTrustGroupsUpdated'),
    false,
    'Gate must not collide with OneTrust native OneTrustGroupsUpdated dataLayer event'
  );

  const pvOk = env.window.HearthstoneConsentGate.trackPageView('/cart', 'Cart | Hearthstone Goods');
  assert.equal(pvOk, true);

  const sharedEventId = buildPurchaseEventId('HSG-ORD-9041', '20261203');
  const purchaseOk = env.window.HearthstoneConsentGate.trackEvent(
    'purchase',
    {
      event_id: sharedEventId,
      ecommerce: {
        transaction_id: 'HSG-ORD-9041',
        value: 168.0,
        currency: 'USD'
      }
    },
    'marketing'
  );
  assert.equal(purchaseOk, true);

  const purchaseEntry = env.getDataLayerObjects().find((e) => e.event === 'purchase');
  assert.ok(purchaseEntry, 'Expected purchase event in dataLayer');
  assert.equal(purchaseEntry.event_id, sharedEventId);
  assert.equal(purchaseEntry.ecommerce.transaction_id, 'HSG-ORD-9041');
});

runTest('Privacy States', 'State 4 — Withdraw on same page: denies consent, calls fbq revoke, sets ga-disable, purges cookies, halts SPA', () => {
  const env = createBrowserSandbox({
    gpc: false,
    initialCookies: { OptanonConsent: 'groups=C0001:1,C0002:1,C0004:1' },
    withFbqSpy: true
  });

  // First: user accepts and tags write tracking cookies
  env.window.OnetrustActiveGroups = ',C0001,C0002,C0004,';
  env.window.dispatchEvent({ type: 'OneTrustGroupsUpdated' });
  env.window.document.cookie = '_ga=GA1.1.123456789.1733240000; path=/';
  env.window.document.cookie = '_ga_HSG4LAB001=GS1.1.1733240000.1.1; path=/';
  env.window.document.cookie = '_fbp=fb.1.1733240000.99887766; path=/';
  env.window.document.cookie = '_gcl_au=1.1.55443322.1733240000; path=/';

  assert.equal(env.cookieJar.has('_ga'), true);
  assert.equal(env.cookieJar.has('_ga_HSG4LAB001'), true);
  assert.equal(env.cookieJar.has('_fbp'), true);

  // Second: user withdraws consent on the SAME page (no reload)
  env.window.OnetrustActiveGroups = ',C0001,';
  env.window.dispatchEvent({ type: 'OneTrustGroupsUpdated' });

  const state = env.window.HearthstoneConsentGate.getState();
  assert.equal(state.consent.analytics_storage, 'denied');
  assert.equal(state.consent.ad_storage, 'denied');
  assert.equal(state.consent.ad_user_data, 'denied');
  assert.equal(state.consent.ad_personalization, 'denied');
  assert.equal(state.revokedOnPage, true);
  assert.equal(env.window['ga-disable-G-HSG4LAB001'], true, 'ga-disable flag must flip true immediately');
  assert.ok(
    env.fbqCalls.some((call) => call[0] === 'consent' && call[1] === 'revoke'),
    'Expected window.fbq("consent", "revoke") on same-page withdrawal'
  );

  // Tracking cookies purged, essential OneTrust preference cookie preserved
  assert.equal(env.cookieJar.has('_ga'), false, '_ga must be purged');
  assert.equal(env.cookieJar.has('_ga_HSG4LAB001'), false, '_ga_* must be purged');
  assert.equal(env.cookieJar.has('_fbp'), false, '_fbp must be purged');
  assert.equal(env.cookieJar.has('_gcl_au'), false, '_gcl_au must be purged');
  assert.equal(env.cookieJar.has('OptanonConsent'), true, 'Essential OptanonConsent cookie must remain');

  // SPA route transitions after withdrawal must NOT push pageviews
  const dlCountBeforeSpa = env.getDataLayerObjects().filter((e) => e.event === 'hs_virtual_pageview').length;
  env.window.history.pushState({}, 'Checkout', '/checkout');
  const manualPv = env.window.HearthstoneConsentGate.trackPageView('/account');
  const dlCountAfterSpa = env.getDataLayerObjects().filter((e) => e.event === 'hs_virtual_pageview').length;
  assert.equal(manualPv, false);
  assert.equal(dlCountAfterSpa, dlCountBeforeSpa, 'SPA route changes must be blocked after revocation');

  // Confirm manual revokeAll() also enforces fbq consent revoke
  env.fbqCalls.length = 0;
  env.window.HearthstoneConsentGate.revokeAll();
  assert.ok(
    env.fbqCalls.some((call) => call[0] === 'consent' && call[1] === 'revoke'),
    'Expected revokeAll() to invoke fbq("consent", "revoke")'
  );
});

runTest('Privacy States', 'State 5 — GPC enabled: strict opt-out overrides OneTrust C0002/C0004, 0 analytics/ads scripts & cookies', () => {
  const env = createBrowserSandbox({
    gpc: true,
    initialCookies: {
      OptanonConsent: 'isGpcEnabled=1',
      _ga: 'GA1.1.stale',
      _fbp: 'fb.1.stale'
    },
    withFbqSpy: true
  });

  // Stale tracking cookies must be purged immediately on GPC boot
  assert.equal(env.cookieJar.has('_ga'), false, 'Stale _ga cookie must be purged when GPC=true');
  assert.equal(env.cookieJar.has('_fbp'), false, 'Stale _fbp cookie must be purged when GPC=true');
  assert.equal(env.cookieJar.has('OptanonConsent'), true);
  assert.ok(env.fbqCalls.some((call) => call[0] === 'consent' && call[1] === 'revoke'));

  // Even if CMP emits C0002 + C0004 groups, GPC strict opt-out overrides them
  env.window.OnetrustActiveGroups = ',C0001,C0002,C0004,';
  env.window.dispatchEvent({ type: 'OneTrustGroupsUpdated' });

  const state = env.window.HearthstoneConsentGate.getState();
  assert.equal(state.gpcEnabled, true);
  assert.equal(state.consent.analytics_storage, 'denied');
  assert.equal(state.consent.ad_storage, 'denied');
  assert.equal(state.consent.ad_user_data, 'denied');
  assert.equal(state.consent.ad_personalization, 'denied');
  assert.equal(state.gtmLoaded, false, 'GTM must remain unloaded under strict GPC opt-out');
  assert.equal(env.networkLog.length, 0);
  assert.equal(env.window['ga-disable-G-HSG4LAB001'], true);
  assert.equal(env.window.HearthstoneConsentGate.trackEvent('purchase', { event_id: 'evt_blocked' }, 'marketing'), false);
});

// ============================================================================
// PART 2: EXPORT V2-FORMAT GTM TEMPLATE VALIDATION
// ============================================================================

runTest('GTM Template', 'Valid Export v2-format wiring, hs_consent_updated C0002/C0004 triggers, & numeric Ads conversionId', () => {
  const gtm = JSON.parse(fs.readFileSync(GTM_CONTAINER_PATH, 'utf8'));
  assert.equal(gtm.exportFormatVersion, 2);
  assert.ok(gtm.containerVersion, 'Missing containerVersion');
  assert.equal(gtm.containerVersion.container.publicId, 'GTM-HSG4LAB');

  const vars = gtm.containerVersion.variable || [];
  const adsVar = vars.find((v) => v.name === 'Const - Google Ads Conversion ID');
  assert.ok(adsVar, 'Missing Const - Google Ads Conversion ID variable');
  const adsIdVal = (adsVar.parameter || []).find((p) => p.key === 'value')?.value;
  assert.match(adsIdVal, /^\d+$/, 'Google Ads awct conversionId must be numeric (without AW- prefix)');

  const triggers = gtm.containerVersion.trigger || [];
  const tags = gtm.containerVersion.tag || [];
  const triggerIds = new Set(triggers.map((t) => t.triggerId));

  assert.ok(triggers.some((t) => t.type === 'CONSENT_INIT'), 'Missing CONSENT_INIT trigger');

  const consentUpdatedTriggers = triggers.filter(
    (t) =>
      t.type === 'CUSTOM_EVENT' &&
      (t.customEventFilter || []).some((f) =>
        (f.parameter || []).some((p) => p.key === 'arg1' && p.value === 'hs_consent_updated')
      )
  );
  assert.equal(consentUpdatedTriggers.length, 2, 'Expected distinct hs_consent_updated triggers for C0002 & C0004');

  for (const tag of tags) {
    assert.ok(Array.isArray(tag.firingTriggerId) && tag.firingTriggerId.length > 0, `Tag ${tag.name} has no trigger`);
    for (const tid of tag.firingTriggerId) {
      assert.ok(triggerIds.has(tid), `Tag ${tag.name} references unknown triggerId ${tid}`);
    }
  }
});

runTest('GTM Template', 'Includes Conversion Linker (gclidw), Meta Pixel Base Code, consentSettings=NEEDED, & SPA note', () => {
  const gtm = JSON.parse(fs.readFileSync(GTM_CONTAINER_PATH, 'utf8'));
  const tags = gtm.containerVersion.tag || [];

  const analyticsAndAdTags = tags.filter((t) => t.tagId !== '301');
  assert.ok(analyticsAndAdTags.length >= 6, 'Expected at least 6 consent-gated analytics/ads tags');

  for (const tag of analyticsAndAdTags) {
    assert.equal(
      tag.consentSettings?.consentStatus,
      'NEEDED',
      `Tag "${tag.name}" must enforce consentStatus: NEEDED`
    );
    const consentList = (tag.consentSettings?.consentType?.list || []).map((i) => i.value);
    assert.ok(consentList.length > 0, `Tag "${tag.name}" must specify required consent types`);
  }

  const linkerTag = tags.find((t) => t.type === 'gclidw');
  assert.ok(linkerTag, 'Missing Google Ads Conversion Linker (gclidw) tag');
  assert.ok(
    linkerTag.consentSettings.consentType.list.some((i) => i.value === 'ad_storage'),
    'Conversion Linker must require ad_storage'
  );

  const metaBaseTag = tags.find((t) => t.name.includes('Meta Pixel - Base Code'));
  assert.ok(metaBaseTag, 'Missing Meta Pixel Base Code tag to initialize window.fbq');
  assert.match(JSON.stringify(metaBaseTag.parameter), /fbevents\.js/);

  const spaTag = tags.find((t) => t.name.includes('SPA Virtual Pageview'));
  assert.ok(spaTag && /Enhanced Measurement/i.test(spaTag.notes || ''), 'SPA tag must document disabling GA4 Enhanced Measurement history events');

  const ga4Purchase = tags.find((t) => t.name.includes('GA4 - Event - Purchase'));
  assert.ok(ga4Purchase, 'Missing GA4 Purchase tag');
  assert.match(JSON.stringify(ga4Purchase.parameter), /transaction_id/);

  const metaPurchase = tags.find((t) => t.name.includes('Meta Pixel - Purchase'));
  assert.ok(metaPurchase, 'Missing Meta Pixel Purchase tag');
  assert.match(JSON.stringify(metaPurchase.parameter), /eventID.*DLV - event_id/);
});

// ============================================================================
// PART 3: META CAPI SERVER PAYLOAD STUB & BROWSER PARITY
// ============================================================================

runTest('Meta CAPI Stub', 'SHA-256 hashes PII, matches browser event_id deterministically, & respects consent/GPC', () => {
  const expectedEventId = buildPurchaseEventId('HSG-ORD-9041', '20261203');
  assert.equal(expectedEventId, 'evt_hsg_20261203_hsgord9041');

  // Denied or GPC must skip dispatch
  const deniedRes = buildMetaCapiPurchasePayload({
    transactionId: 'HSG-ORD-9041',
    value: 168,
    targetingConsentGranted: false,
    gpcEnabled: false
  });
  assert.equal(deniedRes.skipped, true);
  assert.equal(deniedRes.reason, 'targeting_consent_denied');

  const gpcRes = buildMetaCapiPurchasePayload({
    transactionId: 'HSG-ORD-9041',
    value: 168,
    targetingConsentGranted: true,
    gpcEnabled: true
  });
  assert.equal(gpcRes.skipped, true);
  assert.equal(gpcRes.reason, 'gpc_enforced');

  // Granted + non-GPC builds hashed CAPI payload matching browser event_id
  const grantedRes = buildMetaCapiPurchasePayload({
    transactionId: 'HSG-ORD-9041',
    eventId: expectedEventId,
    value: 168.0,
    currency: 'USD',
    eventSourceUrl: 'https://hearthstonegoods.example/checkout/thank-you',
    customer: {
      email: '  Buyer@HearthstoneGoods.Example ',
      phone: '+1 (212) 555-0199',
      firstName: 'Maya',
      lastName: 'Lin'
    },
    clientIpAddress: '198.51.100.42',
    clientUserAgent: 'Mozilla/5.0',
    fbp: 'fb.1.1733240000.99887766',
    targetingConsentGranted: true,
    gpcEnabled: false,
    eventTime: 1733240100
  });

  assert.equal(grantedRes.skipped, false);
  assert.equal(grantedRes.data.length, 1);
  const ev = grantedRes.data[0];
  assert.equal(ev.event_name, 'Purchase');
  assert.equal(ev.event_id, expectedEventId);
  assert.equal(ev.custom_data.order_id, 'HSG-ORD-9041');
  assert.equal(ev.custom_data.value, 168);

  const expectedEmailHash = crypto
    .createHash('sha256')
    .update('buyer@hearthstonegoods.example', 'utf8')
    .digest('hex');
  assert.equal(ev.user_data.em[0], expectedEmailHash);
  assert.match(ev.user_data.ph[0], /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(ev).includes('buyer@hearthstonegoods.example'), false, 'Raw email must never appear in CAPI payload');
});

// ============================================================================
// PART 4: JSON-LD TECHNICAL SEO & GEO SCHEMA VALIDATION
// ============================================================================

runTest('SEO/GEO Schema', 'Valid JSON-LD @graph without placeholder ratings or invalid GTIN; underscore handles & @id links valid', () => {
  const schema = JSON.parse(fs.readFileSync(SCHEMA_PACK_PATH, 'utf8'));
  assert.equal(schema['@context'], 'https://schema.org');
  assert.ok(Array.isArray(schema['@graph']), '@graph must be an array');

  const graph = schema['@graph'];
  const byType = new Map(graph.map((node) => [node['@type'], node]));
  const ids = new Set(graph.map((node) => node['@id']).filter(Boolean));

  for (const requiredType of ['Organization', 'WebSite', 'Product', 'FAQPage', 'BreadcrumbList']) {
    assert.ok(byType.has(requiredType), `Missing required @type: ${requiredType}`);
  }

  const org = byType.get('Organization');
  assert.ok(
    (org.sameAs || []).every((url) => url.includes('hearthstonegoods_example') && !url.includes('hearthstonegoods-example')),
    'Social handles must use underscores rather than hyphens'
  );

  // Verify @id cross-references resolve inside @graph
  const website = byType.get('WebSite');
  assert.ok(ids.has(website.publisher?.['@id']), 'WebSite.publisher.@id must resolve inside @graph');

  const product = byType.get('Product');
  assert.ok(product.sku, 'Product must include sku');
  assert.equal(product.gtin13, undefined, 'Placeholder gtin13 must be omitted');
  assert.equal(product.aggregateRating, undefined, 'Placeholder aggregateRating must be omitted');
  assert.ok(ids.has(product.brand?.['@id']), 'Product.brand.@id must resolve inside @graph');
  assert.equal(product.offers?.['@type'], 'Offer');
  assert.equal(product.offers?.priceCurrency, 'USD');
  assert.ok(Number(product.offers?.price) > 0, 'Offer price must be positive');
  assert.equal(product.offers?.availability, 'https://schema.org/InStock');
  assert.ok(product.offers?.shippingDetails, 'Offer must include shippingDetails');
  assert.ok(product.offers?.hasMerchantReturnPolicy, 'Offer must include hasMerchantReturnPolicy');

  const faq = byType.get('FAQPage');
  assert.ok(Array.isArray(faq.mainEntity) && faq.mainEntity.length >= 3, 'FAQPage needs >= 3 Question nodes');
  for (const q of faq.mainEntity) {
    assert.equal(q['@type'], 'Question');
    assert.equal(q.acceptedAnswer?.['@type'], 'Answer');
    assert.ok(q.name && q.acceptedAnswer?.text);
  }

  const breadcrumbs = byType.get('BreadcrumbList');
  assert.ok(Array.isArray(breadcrumbs.itemListElement) && breadcrumbs.itemListElement.length >= 3);
  breadcrumbs.itemListElement.forEach((item, idx) => {
    assert.equal(item['@type'], 'ListItem');
    assert.equal(item.position, idx + 1, 'Breadcrumb positions must be sequential starting at 1');
    assert.ok(item.name && item.item);
  });
});

// ============================================================================
// REPORT OUTPUT
// ============================================================================

const passed = results.filter((r) => r.status === 'PASS').length;
const failed = results.filter((r) => r.status === 'FAIL').length;

console.log('\nHearthstone Goods — Staging Lab Verification Report');
console.log('===================================================');
for (const row of results) {
  const badge = row.status === 'PASS' ? '[PASS]' : '[FAIL]';
  console.log(`${badge} (${row.section}) ${row.name}`);
  if (row.error) {
    console.log(`       -> ${row.error}`);
  }
}
console.log('---------------------------------------------------');
console.log(`Total: ${results.length} | Passed: ${passed} | Failed: ${failed}\n`);

process.exit(failed > 0 ? 1 : 0);
