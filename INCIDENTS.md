# Incidents

## 1. Late-night leads missing from the next morning's summary

- **How found:** Inspected `server/lib/digest.js` (`digestWindow`) and reproduced under `TZ=UTC` (AWS Lambda's clock timezone regardless of region). Leads created between `00:00:00` and `05:29:59.999` IST were omitted from `runDigest`. Verified with `test/digest.test.js`, which failed returning only `['End Of Day IST']` instead of `['Midnight IST', 'Late Night IST', 'End Of Day IST']`.
- **Cause:** `digestWindow` parsed `start` without a timezone offset (`new Date(\`${ymd}T00:00:00\`)`), assuming the server's local clock was IST, while `end` explicitly used `+05:30` (`new Date(\`${ymd}T23:59:59.999+05:30\`)`). On a UTC server (like AWS Lambda), `start` became `00:00:00Z` (05:30 AM IST), dropping all leads arriving during the first 5.5 hours after midnight IST.
- **Fix:** Added the explicit `+05:30` offset to `start` in `server/lib/digest.js` (`new Date(\`${ymd}T00:00:00+05:30\`)`) so both window boundaries are always evaluated in IST regardless of the host timezone.
