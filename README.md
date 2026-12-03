# GTM Consent Mode v2, GA4 / Meta CAPI & Core Web Vitals Teardown

**Author:** Alexander Colombo — Full-Stack & Analytics Engineer (New York)  
**Specimen Type:** Staging Lab Reference Specimen (`Hearthstone Goods` — `hearthstonegoods.example`)

> **Honest Specimen Notice:** **Hearthstone Goods** (`hearthstonegoods.example`) is a fictional DTC kitchen and ceramics storefront built specifically as a reproducible staging lab specimen. It demonstrates real consent-gating code, GTM strict opt-in architecture, a Meta CAPI server payload stub, structured data, and automated verification without exposing private client analytics containers or customer telemetry. Core Web Vitals waterfall comparisons in the report reflect simulated staging lab benchmarks only, with no guaranteed numeric field scores.

---

## What This Specimen Demonstrates

1. **Basic Google Consent Mode v2 Gate (`reference-code/consent-gate.js`)**
   - Defaults `analytics_storage`, `ad_storage`, `ad_user_data`, and `ad_personalization` to `'denied'` with `wait_for_update: 500`, `ads_data_redaction: true`, and `url_passthrough: false` synchronously before GTM loads.
   - Bridges OneTrust (`OneTrustGroupsUpdated` + `OptanonWrapper`) by parsing `OnetrustActiveGroups` (`C0002` Analytics, `C0004` Targeting) and emitting a distinct `hs_consent_updated` dataLayer event (avoiding collision with OneTrust's native event push).
   - Blocks pre-consent analytics and ads tags or tracking cookies by lazy-injecting GTM (`GTM-HSG4LAB`) strictly after explicit opt-in.
   - Enforces `navigator.globalPrivacyControl === true` (GPC) as a strict opt-out override, purges stale tracking cookies on boot, and invokes `window.fbq('consent', 'revoke')` when present.
   - Handles **instant same-page consent withdrawal** without page reload: pushes `'denied'` consent updates, flips `window['ga-disable-' + id] = true`, invokes `window.fbq('consent', 'revoke')`, purges `_ga`, `_ga_*`, `_gid`, `_gat`, `_gcl_*`, `_fbp`, and `_fbc` across host and parent domains (while preserving `OptanonConsent`), and blocks subsequent SPA `history.pushState` / `popstate` tracking calls.
2. **Export v2-Format GTM Template (`reference-code/gtm-container-strict-optin.json`)**
   - Uses `hs_consent_updated` triggers split cleanly by `C0002` (Analytics) and `C0004` (Targeting), with a non-gate `CONSENT_INIT` fallback guard.
   - Includes consent-gated GA4 Config (`G-HSG4LAB001`), SPA Virtual Pageview (noting GA4 Enhanced Measurement history-change pageviews must be disabled to prevent double-counting), GA4 Purchase (`transaction_id` deduplication), Google Ads Conversion Linker (`gclidw`), Google Ads Conversion (`awct` with numeric `conversionId: 1109988776`), Meta Pixel Base Code (`tagId 308`), and Meta Pixel Purchase (`tagId 306` passing `eventID`).
3. **Meta CAPI Server Payload Stub (`reference-code/meta-capi-server-stub.mjs`)**
   - Zero-dependency Node.js payload builder that normalizes and SHA-256 hashes PII (`em`, `ph`, `fn`, `ln`), enforces targeting consent and GPC gates, and derives the exact same deterministic `event_id` sent as `eventID` by the browser Meta Pixel Purchase tag.
4. **Technical SEO & Answer-Engine Visibility (GEO) Schema (`reference-code/schema-geo-pack.json`)**
   - Linked JSON-LD `@graph` covering `Organization`, `WebSite`, `Product` + `Offer` (SKU, price, availability, shipping, 30-day return policy — no placeholder GTIN or ratings), `FAQPage`, and `BreadcrumbList` as structured entity context for search and answer engines.
5. **Reproducible Automated Verification Harness (`tests/verify-consent-and-schema.mjs`)**
   - Pure Node.js (`stdlib` only, zero `npm install`) test runner executing `consent-gate.js` against simulated browser globals in a Node VM across all 5 privacy states, plus validating the GTM template, Meta CAPI server stub, and JSON-LD `@graph`.

---

## Quick Verification (Zero Dependencies)

Requires Node.js 18+ (verified on Node.js v24):

```bash
node tests/verify-consent-and-schema.mjs
```

Expected output (exit code `0`):

```text
Hearthstone Goods — Staging Lab Verification Report
===================================================
[PASS] (Privacy States) State 1 — No Choice: defaults denied, wait_for_update=500, 0 analytics/ads scripts & cookies, SPA blocked
[PASS] (Privacy States) State 2 — Reject (C0001 only): remains denied, 0 analytics/ads scripts & cookies, SPA blocked
[PASS] (Privacy States) State 3 — Accept (C0001,C0002,C0004): pushes hs_consent_updated, loads GTM once, fires purchase
[PASS] (Privacy States) State 4 — Withdraw on same page: denies consent, calls fbq revoke, sets ga-disable, purges cookies, halts SPA
[PASS] (Privacy States) State 5 — GPC enabled: strict opt-out overrides OneTrust C0002/C0004, 0 analytics/ads scripts & cookies
[PASS] (GTM Template) Valid Export v2-format wiring, hs_consent_updated C0002/C0004 triggers, & numeric Ads conversionId
[PASS] (GTM Template) Includes Conversion Linker (gclidw), Meta Pixel Base Code, consentSettings=NEEDED, & SPA note
[PASS] (Meta CAPI Stub) SHA-256 hashes PII, matches browser event_id deterministically, & respects consent/GPC
[PASS] (SEO/GEO Schema) Valid JSON-LD @graph without placeholder ratings or invalid GTIN; underscore handles & @id links valid
---------------------------------------------------
Total: 9 | Passed: 9 | Failed: 0
```

---

## Repository File Guide

| Path | Description |
| --- | --- |
| `reference-code/consent-gate.js` | Vanilla JS Basic Consent Mode v2 guard, OneTrust bridge (`hs_consent_updated`), GPC override, `fbq('consent','revoke')`, cookie purge, and SPA gate. |
| `reference-code/gtm-container-strict-optin.json` | Export v2-format GTM Web template with `C0002`/`C0004` opt-in triggers, GA4, Ads Conversion Linker + numeric `conversionId`, and Meta Pixel Base + Purchase tags. |
| `reference-code/meta-capi-server-stub.mjs` | Zero-dependency Node.js Meta CAPI server payload builder with SHA-256 PII hashing and deterministic `event_id` parity with browser `eventID`. |
| `reference-code/schema-geo-pack.json` | Validated JSON-LD `@graph` structured entity pack (`Organization`, `WebSite`, `Product`, `Offer`, `FAQPage`, `BreadcrumbList`). |
| `tests/verify-consent-and-schema.mjs` | Zero-dependency Node.js test harness verifying all 5 privacy states, GTM template, Meta CAPI stub, and JSON-LD integrity. |
| `report/index.html` | Self-contained editorial HTML engineering teardown report with architecture SVG, 5-state matrix, GA4/CAPI dedup spec, and lab CWV waterfall. |
| `slides/slide-1-cover.html` | `1600x1200` portfolio gallery cover card (`>=64px` safe margins). |
| `slides/slide-2-consent-matrix.html` | `1600x1200` 5-state privacy matrix & reference code proof card. |
| `slides/slide-3-cwv-schema.html` | `1600x1200` simulated lab CWV waterfall, CAPI dedup & JSON-LD schema card. |
| `UPWORK-COPY.md` | Ready-to-paste Upwork portfolio entry (title, role, character-verified description, and 5 Upwork skills). |
