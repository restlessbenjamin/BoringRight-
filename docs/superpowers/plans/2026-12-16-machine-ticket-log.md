# Machines, Scan History and Ticket Log Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a signed-in person save machines, dated scans and tickets with results, online and private to them.

**Architecture:** The page stays static. `log.js` holds pure rules (compare scans, totals, CSV), `sync.js` keeps a
phone copy plus an ordered queue of unsent changes, `logui.js` draws the screens. Supabase stores the rows and
enforces ownership with row-level security.

**Tech Stack:** Browser ES modules, no build step; Node 22+ `node --test`; Supabase Postgres 17; supabase-js from esm.sh, pinned.

**Spec:** docs/superpowers/specs/2026-12-16-machine-ticket-log-design.md

## Global Constraints
- No build step and no runtime npm dependencies.
- Every local module import carries `?v=`; bump `score.js` to `?v=7` if it changes.
- Signed out, or with Supabase unreachable, the analyzer works exactly as before; supabase-js is loaded lazily.
- Only the publishable key may appear in the repo. No personal data in code, tests or docs.
- Totals count cash only: free-ticket win $0, replacement ticket $0, waiting tickets left out of net.
- Photos are never stored. Never call a machine or store lucky.

## Review Focus
- Same save retried after a lost reply: one row, not two (Task 3).
- One rejected change must not block every later save (Task 3).
- A second person signs in on the same phone: never sees or uploads the first person's data (Task 3).
- A partial scan after a full one: missing games are "not seen", and later "new" games are not invented (Task 2).
- Names containing commas, quotes or a leading `=` in the CSV: columns hold and no formula runs (Task 2).

### Task 1: Database
**Files:** Create `supabase/migrations/20261217000000_machine_ticket_log.sql`, `supabase/tests/privacy.sql`
**Produces:** tables `machines`, `scans`, `scan_tiles`, `tickets`, each with client-made `id uuid`, `owner uuid`,
`updated_at timestamptz`; function `ping()` callable without a login.
- [ ] Write `privacy.sql`: two users in a rolled-back transaction; B sees 0 of A's rows in all four tables, changes 0,
  deletes 0, cannot insert as A, cannot attach a ticket to A's machine; anonymous is refused; deleting a machine keeps its ticket.
- [ ] Run it: expected FAIL, `relation "public.machines" does not exist`.
- [ ] Write and apply the migration: composite `(machine_id, owner)` foreign keys, RLS on `owner = auth.uid()`,
  explicit grants to `authenticated` only, unique `(owner, game_num, pack, ticket_no)`, older `updated_at` never overwrites newer.
- [ ] Run it: expected `privacy ok`. Check Supabase's security issues list is clear. Commit.

### Task 2: Rules
**Files:** Create `log.js`; Test `scripts/log.test.mjs`
**Produces:** `visitDiff(scans, tiles) -> { fresh, gone, notSeen }` for the latest of one machine's scans;
`totals(tickets) -> { spent, won, net, waiting, waitingSpent }`; `groupTotals(tickets, keyFn) -> [{ key, ...totals }]`;
`toCsv(rows, columns) -> string`; `sortByDistance(machines, here) -> machines with .miles`; `mergeTiles(tiles) -> Map(num -> {soldOut,error,left})`.
- [ ] Write tests: whole/partial comparisons, first scan has nothing new or gone, sold-out game is not gone, free-ticket
  and waiting totals, month grouping in local time, CSV quoting and leading `=`, machines without coordinates last.
- [ ] Run `node --test`: expected FAIL, module not found. Implement. Expected all pass. Commit.

### Task 3: Phone copy and queue
**Files:** Create `sync.js`; Test `scripts/sync.test.mjs`
**Produces:** `createSync({ storage, remote, now, uuid })` with `setUser(id)`, `put(table, row)`, `remove(table, id)`,
`all(table)`, `pending()`, `failed()`, `flush()`, `pull()`, `clear()`. `remote` has `upsert(table, rows)`, `remove(table, id)`, `list(table)`,
each rejecting with `{ network: true }` when offline.
- [ ] Write tests: order kept; offline keeps and later sends; retry gives one row; rejected change is set aside and later ones
  go; per-user storage keys; pull keeps unsent local edits; two flushes at once send once; a full phone store reports an error.
- [ ] Run: expected FAIL. Implement. Expected all pass. Commit.

### Task 4: Screens
**Files:** Create `logui.js`; Modify `index.html`, `score.js` (tile reading keeps every tile), `scripts/score.test.mjs`
**Consumes:** Tasks 2 and 3.
- [ ] Photo prompt reports every tile; the ranking still merges per game through `mergeTile`.
- [ ] Sign in / create account / sign out; save visit (new or existing machine, whole-screen question, location on tap only);
  machine page; log tickets; waiting list with Lost / Won / Won a free ticket; totals; edit and delete; export.
- [ ] Check in the browser at 375 px with a stand-in remote, then signed out with Supabase blocked. Commit.

### Task 5: Keep awake, and real-database check
**Files:** Modify `.github/workflows/update-data.yml`
- [ ] Add a step calling `ping()` with the publishable key, allowed to fail without failing the data refresh.
- [ ] Call `ping()` by hand: expected `true`. Commit.

### Task 6: Ticket photos (blocked on sample photos from the owner)
Read game, pack and ticket number, never the barcode or validation code. Not started until samples arrive; kept out of the repo.
