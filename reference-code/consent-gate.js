/**
 * Hearthstone Goods — Staging Lab Reference Specimen
 * Basic Google Consent Mode v2 + OneTrust Bridge + GPC Override + Same-Page Revocation
 *
 * Designed to execute synchronously in <head> BEFORE Google Tag Manager loads.
 * Blocks pre-consent analytics and ads tags or tracking cookies across
 * No Choice, Reject, Same-Page Withdrawal, and Global Privacy Control (GPC) states.
 */
(function initHearthstoneConsentGate(global) {
  'use strict';

  var DEFAULT_CONFIG = {
    gtmId: 'GTM-HSG4LAB',
    ga4Ids: ['G-HSG4LAB001'],
    metaPixelId: '987654321012345',
    waitForUpdateMs: 500,
    analyticsGroup: 'C0002',
    targetingGroup: 'C0004',
    trackingCookiePrefixes: ['_ga', '_gid', '_gat', '_gcl_', '_fbp', '_fbc'],
    autoBindHistory: true
  };

  function mergeConfig(base, overrides) {
    var result = {};
    var key;
    for (key in base) {
      if (Object.prototype.hasOwnProperty.call(base, key)) {
        result[key] = base[key];
      }
    }
    if (overrides && typeof overrides === 'object') {
      for (key in overrides) {
        if (Object.prototype.hasOwnProperty.call(overrides, key) && overrides[key] !== undefined) {
          result[key] = overrides[key];
        }
      }
    }
    return result;
  }

  var config = mergeConfig(DEFAULT_CONFIG, global.__CONSENT_GATE_CONFIG__);

  // Initialize dataLayer and gtag shim before any tag script executes.
  global.dataLayer = global.dataLayer || [];
  function gtag() {
    global.dataLayer.push(arguments);
  }
  if (typeof global.gtag !== 'function') {
    global.gtag = gtag;
  }

  var state = {
    initialized: false,
    gtmLoaded: false,
    gpcEnabled: false,
    activeGroups: [],
    consent: {
      analytics_storage: 'denied',
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied',
      functionality_storage: 'granted',
      security_storage: 'granted'
    },
    revokedOnPage: false,
    blockedEventsCount: 0,
    lastUpdatedAt: null
  };

  function isGpcEnabled() {
    return Boolean(global.navigator && global.navigator.globalPrivacyControl === true);
  }

  function parseOneTrustGroups(rawGroups) {
    if (!rawGroups || typeof rawGroups !== 'string') {
      return [];
    }
    return rawGroups
      .split(',')
      .map(function (group) {
        return group.trim();
      })
      .filter(Boolean);
  }

  function setGaDisableFlags(disabled) {
    var ids = Array.isArray(config.ga4Ids) ? config.ga4Ids : [];
    for (var i = 0; i < ids.length; i += 1) {
      global['ga-disable-' + ids[i]] = Boolean(disabled);
    }
  }

  function syncMetaConsent(adStorageGranted) {
    if (typeof global.fbq !== 'function') {
      return;
    }
    global.fbq('consent', adStorageGranted ? 'grant' : 'revoke');
  }

  function getCookieDomains(hostname) {
    var domains = [''];
    if (!hostname || hostname === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(hostname)) {
      return domains;
    }
    var parts = hostname.split('.');
    domains.push(hostname);
    domains.push('.' + hostname);
    for (var i = 1; i < parts.length - 1; i += 1) {
      var parentDomain = parts.slice(i).join('.');
      domains.push(parentDomain);
      domains.push('.' + parentDomain);
    }
    return domains;
  }

  function isTrackingCookie(name) {
    var prefixes = config.trackingCookiePrefixes || [];
    for (var i = 0; i < prefixes.length; i += 1) {
      var prefix = prefixes[i];
      if (name === prefix || name.indexOf(prefix) === 0) {
        return true;
      }
    }
    return false;
  }

  function purgeTrackingCookies() {
    var doc = global.document;
    if (!doc || typeof doc.cookie !== 'string' || !doc.cookie.trim()) {
      return [];
    }

    var hostname = (global.location && global.location.hostname) || '';
    var domains = getCookieDomains(hostname);
    var pairs = doc.cookie.split(';');
    var purged = [];

    for (var i = 0; i < pairs.length; i += 1) {
      var rawPair = pairs[i].trim();
      if (!rawPair) {
        continue;
      }
      var eqIndex = rawPair.indexOf('=');
      var cookieName = (eqIndex === -1 ? rawPair : rawPair.slice(0, eqIndex)).trim();
      if (!cookieName || !isTrackingCookie(cookieName)) {
        continue;
      }

      for (var d = 0; d < domains.length; d += 1) {
        var domainAttr = domains[d] ? '; domain=' + domains[d] : '';
        doc.cookie =
          cookieName +
          '=; expires=Thu, 01 Jan 1970 00:00:00 GMT; max-age=0; path=/' +
          domainAttr +
          '; SameSite=Lax';
      }
      purged.push(cookieName);
    }

    return purged;
  }

  function loadGtmContainer() {
    if (state.gtmLoaded || !config.gtmId) {
      return false;
    }
    var doc = global.document;
    if (!doc || typeof doc.createElement !== 'function') {
      return false;
    }

    global.dataLayer.push({
      'gtm.start': Date.now(),
      event: 'gtm.js'
    });

    var script = doc.createElement('script');
    script.async = true;
    script.src = 'https://www.googletagmanager.com/gtm.js?id=' + encodeURIComponent(config.gtmId);
    script.setAttribute('data-consent-gated', 'true');

    var target = doc.head || doc.documentElement || doc.body;
    if (target && typeof target.appendChild === 'function') {
      target.appendChild(script);
    }

    state.gtmLoaded = true;
    return true;
  }

  function computeConsentFromGroups(groups, gpcActive) {
    // Strict GPC opt-out override: denies all non-essential analytics and ad signals.
    if (gpcActive) {
      return {
        analytics_storage: 'denied',
        ad_storage: 'denied',
        ad_user_data: 'denied',
        ad_personalization: 'denied',
        functionality_storage: 'granted',
        security_storage: 'granted'
      };
    }

    var analyticsGranted = groups.indexOf(config.analyticsGroup) !== -1;
    var targetingGranted = groups.indexOf(config.targetingGroup) !== -1;

    return {
      analytics_storage: analyticsGranted ? 'granted' : 'denied',
      ad_storage: targetingGranted ? 'granted' : 'denied',
      ad_user_data: targetingGranted ? 'granted' : 'denied',
      ad_personalization: targetingGranted ? 'granted' : 'denied',
      functionality_storage: 'granted',
      security_storage: 'granted'
    };
  }

  function applyConsentUpdate(nextConsent, reason) {
    var prevAnalytics = state.consent.analytics_storage;
    var prevAds = state.consent.ad_storage;

    var analyticsRevoked = prevAnalytics === 'granted' && nextConsent.analytics_storage === 'denied';
    var adsRevoked = prevAds === 'granted' && nextConsent.ad_storage === 'denied';
    var anyRevoked = analyticsRevoked || adsRevoked;

    state.consent = nextConsent;
    state.lastUpdatedAt = new Date().toISOString();

    gtag('consent', 'update', {
      analytics_storage: nextConsent.analytics_storage,
      ad_storage: nextConsent.ad_storage,
      ad_user_data: nextConsent.ad_user_data,
      ad_personalization: nextConsent.ad_personalization
    });

    setGaDisableFlags(nextConsent.analytics_storage === 'denied');
    syncMetaConsent(nextConsent.ad_storage === 'granted');

    if (anyRevoked || (nextConsent.analytics_storage === 'denied' && nextConsent.ad_storage === 'denied')) {
      var purged = purgeTrackingCookies();
      if (anyRevoked) {
        state.revokedOnPage = true;
        global.dataLayer.push({
          event: 'hs_consent_revoked',
          consent_reason: reason || 'onetrust_update',
          purged_cookies: purged
        });
      }
    }

    var anyNonEssentialGranted =
      nextConsent.analytics_storage === 'granted' ||
      nextConsent.ad_storage === 'granted';

    if (anyNonEssentialGranted && !state.gpcEnabled) {
      loadGtmContainer();
    }

    // Distinct gate event avoids colliding with OneTrust's native OneTrustGroupsUpdated push.
    global.dataLayer.push({
      event: 'hs_consent_updated',
      onetrust_active_groups: state.activeGroups.join(','),
      gpc_enforced: state.gpcEnabled,
      consent_state: {
        analytics_storage: nextConsent.analytics_storage,
        ad_storage: nextConsent.ad_storage,
        ad_user_data: nextConsent.ad_user_data,
        ad_personalization: nextConsent.ad_personalization
      }
    });

    return state.consent;
  }

  function handleOneTrustUpdate(rawGroupsOverride) {
    state.gpcEnabled = isGpcEnabled();
    var raw =
      typeof rawGroupsOverride === 'string'
        ? rawGroupsOverride
        : global.OnetrustActiveGroups || '';

    state.activeGroups = parseOneTrustGroups(raw);
    var nextConsent = computeConsentFromGroups(state.activeGroups, state.gpcEnabled);
    return applyConsentUpdate(nextConsent, state.gpcEnabled ? 'gpc_override' : 'onetrust_groups_updated');
  }

  function canDispatchCategory(category) {
    if (state.gpcEnabled) {
      return false;
    }
    if (category === 'marketing') {
      return (
        state.consent.ad_storage === 'granted' &&
        state.consent.ad_user_data === 'granted'
      );
    }
    return state.consent.analytics_storage === 'granted';
  }

  function trackPageView(pagePath, pageTitle) {
    if (!canDispatchCategory('analytics')) {
      state.blockedEventsCount += 1;
      return false;
    }

    var resolvedPath =
      pagePath || (global.location && global.location.pathname) || '/';
    var resolvedTitle =
      pageTitle || (global.document && global.document.title) || '';

    // Requires GA4 Enhanced Measurement "Page changes based on browser history events" disabled.
    global.dataLayer.push({
      event: 'hs_virtual_pageview',
      page_path: resolvedPath,
      page_title: resolvedTitle
    });
    return true;
  }

  function trackEvent(eventName, payload, category) {
    var requiredCategory = category || 'analytics';
    if (!canDispatchCategory(requiredCategory)) {
      state.blockedEventsCount += 1;
      return false;
    }

    var entry = { event: eventName };
    if (payload && typeof payload === 'object') {
      for (var key in payload) {
        if (Object.prototype.hasOwnProperty.call(payload, key)) {
          entry[key] = payload[key];
        }
      }
    }

    global.dataLayer.push(entry);
    return true;
  }

  function revokeAll() {
    state.activeGroups = ['C0001'];
    syncMetaConsent(false);
    return applyConsentUpdate(
      {
        analytics_storage: 'denied',
        ad_storage: 'denied',
        ad_user_data: 'denied',
        ad_personalization: 'denied',
        functionality_storage: 'granted',
        security_storage: 'granted'
      },
      'manual_revocation'
    );
  }

  function bindSpaNavigationHooks() {
    if (!config.autoBindHistory || !global.history || typeof global.history.pushState !== 'function') {
      return;
    }
    if (global.history.__hsConsentWrapped) {
      return;
    }

    var originalPushState = global.history.pushState;
    global.history.pushState = function wrappedPushState(historyState, title, url) {
      var result = originalPushState.apply(this, arguments);
      var nextPath = typeof url === 'string' ? url : (global.location && global.location.pathname) || '/';
      trackPageView(nextPath, title || (global.document && global.document.title) || '');
      return result;
    };
    global.history.__hsConsentWrapped = true;

    if (typeof global.addEventListener === 'function') {
      global.addEventListener('popstate', function onPopState() {
        trackPageView(
          (global.location && global.location.pathname) || '/',
          (global.document && global.document.title) || ''
        );
      });
    }
  }

  function boot() {
    if (state.initialized) {
      return;
    }
    state.initialized = true;
    state.gpcEnabled = isGpcEnabled();

    // 1. Push Basic Consent Mode v2 default-denied state BEFORE GTM loads.
    gtag('consent', 'default', {
      analytics_storage: 'denied',
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied',
      functionality_storage: 'granted',
      security_storage: 'granted',
      wait_for_update: config.waitForUpdateMs
    });

    // 2. Enforce ads_data_redaction and disable URL passthrough in strict opt-in mode.
    gtag('set', 'ads_data_redaction', true);
    gtag('set', 'url_passthrough', false);

    // 3. Pre-emptively disable GA4 dispatch until explicit opt-in is verified.
    setGaDisableFlags(true);

    // 4. If GPC is active at page boot, purge stale tracking cookies & revoke Meta consent.
    if (state.gpcEnabled) {
      purgeTrackingCookies();
      syncMetaConsent(false);
      gtag('consent', 'update', {
        analytics_storage: 'denied',
        ad_storage: 'denied',
        ad_user_data: 'denied',
        ad_personalization: 'denied'
      });
    }

    // 5. Subscribe to OneTrust consent updates (DOM event + OptanonWrapper callback).
    if (typeof global.addEventListener === 'function') {
      global.addEventListener('OneTrustGroupsUpdated', function () {
        handleOneTrustUpdate();
      });
    }

    var existingWrapper = global.OptanonWrapper;
    global.OptanonWrapper = function onOptanonWrapper() {
      if (typeof existingWrapper === 'function') {
        existingWrapper();
      }
      if (typeof global.OnetrustActiveGroups === 'string' && global.OnetrustActiveGroups.length > 0) {
        handleOneTrustUpdate(global.OnetrustActiveGroups);
      }
    };

    bindSpaNavigationHooks();
  }

  boot();

  global.HearthstoneConsentGate = {
    version: '2.2.0-specimen',
    getState: function () {
      return {
        initialized: state.initialized,
        gtmLoaded: state.gtmLoaded,
        gpcEnabled: state.gpcEnabled,
        activeGroups: state.activeGroups.slice(),
        consent: {
          analytics_storage: state.consent.analytics_storage,
          ad_storage: state.consent.ad_storage,
          ad_user_data: state.consent.ad_user_data,
          ad_personalization: state.consent.ad_personalization,
          functionality_storage: state.consent.functionality_storage,
          security_storage: state.consent.security_storage
        },
        revokedOnPage: state.revokedOnPage,
        blockedEventsCount: state.blockedEventsCount,
        lastUpdatedAt: state.lastUpdatedAt
      };
    },
    handleOneTrustUpdate: handleOneTrustUpdate,
    trackPageView: trackPageView,
    trackEvent: trackEvent,
    revokeAll: revokeAll,
    purgeTrackingCookies: purgeTrackingCookies,
    isGpcEnabled: isGpcEnabled
  };
})(typeof window !== 'undefined' ? window : globalThis);
