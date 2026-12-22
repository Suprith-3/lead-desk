# Incidents

## Setup note: `npm test` command on Node.js 24 (Windows)

- **Environment:** README specifies Node.js 22.13 or later (`"engines": { "node": ">=22.13" }`) and `npm test`. Verified on Node.js `v24.19.0` on Windows.
- **How found:** Running `npm test` (`node --test test/`) failed with `Error: Cannot find module '...\test'` because Node 24 on Windows attempts to resolve `test/` as a module instead of discovering test files inside it.
- **Fix:** Updated the `test` script in `package.json` from `node --test test/` to `node --test test/*.test.js`, which discovers all `*.test.js` files cleanly on Node 22.13+ across Windows and Unix without executing `test/helpers.js`.

## 1. Late-night leads missing from the next morning's summary

- **How found:** Inspected `server/lib/digest.js` (`digestWindow`) and reproduced under `TZ=UTC` (AWS Lambda's clock timezone regardless of region). Leads created between `00:00:00` and `05:29:59.999` IST were omitted from `runDigest`. Verified with `test/digest.test.js`, which failed returning only `['End Of Day IST']` instead of `['Midnight IST', 'Late Night IST', 'End Of Day IST']`.
- **Cause:** `digestWindow` parsed `start` without a timezone offset (`new Date(\`${ymd}T00:00:00\`)`), assuming the server's local clock was IST, while `end` explicitly used `+05:30` (`new Date(\`${ymd}T23:59:59.999+05:30\`)`). On a UTC server (like AWS Lambda), `start` became `00:00:00Z` (05:30 AM IST), dropping all leads arriving during the first 5.5 hours after midnight IST.
- **Fix:** Added the explicit `+05:30` offset to `start` in `server/lib/digest.js` (`new Date(\`${ymd}T00:00:00+05:30\`)`) so both window boundaries are always evaluated in IST regardless of the host timezone.

## 2. "Leads today" sometimes drops to zero on the live site

- **How found:** Checked the README production notes (multiple AWS Lambda copies, idle copies frozen and shut down) and inspected `server/app.js` lines 12–14 and 52–63. Reproduced in `test/stats.test.js` with two app instances sharing the same database and a fixed-clock IST day query; both failed returning `0` instead of `1` and `2`.
- **Cause:** `leadsToday` and `counterDay` were stored in process memory inside `createApp` instead of the database. It worked on a laptop with one long-running server, but on Lambda each copy starts at `0` after a cold start or scale-out, and requests routed to a different copy show a missing or zero count. Additionally, day rollover used `clock().toDateString()` (server local timezone) and was only checked inside `POST /api/leads`.
- **Fix:** Removed the in-memory `leadsToday` / `counterDay` variables in `server/app.js` and updated `GET /api/stats` to query SQLite directly for leads whose `created_at` falls within today's IST window (`+05:30`).

## 3. Leads list takes several seconds with a few hundred leads

- **How found:** Checked `GET /api/leads` in `server/app.js` alongside the README production note (~10 ms network round trip per SQLite query). Measured on the seeded 400-lead database by counting executed queries: **669 queries** (56.19 ms local; **~6,690 ms** estimated at 10 ms/query). Added deterministic query-count test `test/leads-list-perf.test.js`, which failed with `502` queries for 300 leads (expected `<= 2`).
- **Cause:** N+1 query loop in `GET /api/leads`: after fetching all leads, `leads.map(...)` executed a separate `SELECT name FROM users WHERE id = ?` (for each assigned lead) and a separate `SELECT COUNT(*) FROM notes WHERE lead_id = ?` (for every lead).
- **Fix:** Replaced the per-lead queries with a single SQL query using `LEFT JOIN users` and a grouped `LEFT JOIN` subquery for note counts (`COALESCE(note_counts.count, 0) AS notes_count`), preserving the exact API response fields and ordering. Re-measured on the seeded 400-lead database: **2 queries** (1 auth lookup + 1 leads query; 40.75 ms local; **~20 ms** estimated at 10 ms/query).

## 4. Sales manager can see the Accounts team's leads

- **How found:** Audited `server/lib/access.js` and every route in `server/app.js` (`GET /api/leads`, `GET /api/leads/:id`, `POST /api/leads/:id/notes`, `GET /api/stats`, `POST /api/internal/digest`; no update/search routes exist). Added `test/access.test.js`, which failed on 3 of 4 cases: sales/accounts managers saw the other team's leads in `GET /api/leads`, and members could read/comment on unauthorized leads by ID (`200 !== 404`).
- **Cause:** Two gaps on the server:
  1. `leadScope` in `server/lib/access.js` treated `manager` the same as `admin` (`1 = 1`) instead of scoping managers to `leads.team = ?`.
  2. `GET /api/leads/:id` and `POST /api/leads/:id/notes` in `server/app.js` looked up leads solely by `id` without applying `leadScope(req.user)`, allowing any signed-in user to read or add notes to another team's or member's lead by ID.
- **Fix:** Updated `leadScope` in `server/lib/access.js` to return `{ where: 'leads.team = ?', params: [user.team] }` for `manager`, and enforced `AND (${scope.where})` with `scope.params` in both `GET /api/leads/:id` and `POST /api/leads/:id/notes` (returning `404` when out of scope so lead existence is not leaked). Note: `GET /api/stats` returns only an aggregate count and `POST /api/internal/digest` is the scheduled internal summary job.

## 5. Lead notes are empty after the latest migration

- **How found:** Inspected `server/migrations/001_init.sql` through `003_notes_content.sql` and `server/db.js`. Verified on `data/lead-desk.db`: all `399` seeded notes had `body` populated and `content = NULL`. Added `test/notes-migration.test.js` (simulating notes created before `003` plus a newer note with distinct `content`), which failed because no recovery migration existed yet (`Expected 004 migration to run, ran: []`).
- **Cause:** `003_notes_content.sql` ran `ALTER TABLE notes ADD COLUMN content TEXT;` (initializing `content` to `NULL` on all existing rows) followed by `UPDATE notes SET content = body WHERE content IS NOT NULL;`. The inverted `IS NOT NULL` condition matched zero existing rows, leaving `content` empty while `GET /api/leads/:id` reads `notes.content AS text`. The original text remained intact in `notes.body`.
- **Fix:** Left `001`–`003` untouched (already applied in production) and added `server/migrations/004_backfill_notes_content.sql`: `UPDATE notes SET content = body WHERE content IS NULL;`. This recovers all existing notes without overwriting any newer non-NULL `content` values. Applied via `npm run migrate` on `data/lead-desk.db` (no delete/reseed), recovering all 399 notes.
