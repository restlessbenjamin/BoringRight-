# Machines, scan history and ticket log: design (part one)

Status: awaiting approval. "Builder's call" marks choices the owner has not made himself.

## Intent
BoringRight reads a Georgia Lottery vending machine screen from a photo and ranks its scratch-off games.
Today it forgets: there is one current list, kept in the phone's browser. The owner wants to record where
each machine is, which games it carries and how that changes, which tickets were bought from it, and what
each ticket won. He expects to lose money overall; the draw is interesting data. He is the only user now
and may offer the app to others later, outside the Play Store.

## Goals
- Save machines with a location, and keep every scan as dated history.
- Log tickets against a machine, then mark each lost or won, with the amount.
- Show what is new and gone since the last scan, and simple totals.
- Capture from day one the raw data later statistics need, since it cannot be rebuilt.
- One login per person, with each person's data private to them.

## Non-goals (later parts, in this order)
1. Statistics: luck meter, ticket speed, game sightings, best machine nearby.
2. A map, an opt-in shared pool of scans, public big wins by store, payments, and photo reading without
   each user's own Anthropic key.

## Anti-goals
- Never imply a store or machine is lucky. Busy stores sell more winners because they sell more tickets.
- Logging must be quick enough to do standing at a machine.
- No personal data in the repo: both it and the site are public.
- The existing analyzer must keep working with no login and when the database is unreachable.

## Constraints
- A static page on GitHub Pages: `index.html` plus `score.js`, no build step. Keep it that way.
- `score.js` is imported with a `?v=` number to defeat stale phone caches. New modules need the same.
- Photo reading calls Anthropic from the browser with the user's own key. That does not change here.
- Builds on the standout badges branch (pull request 13), not yet merged.

## Approaches
1. **Private online database with logins (picked).** Survives a lost phone, works across devices, supports
   other users. Costs a sign-in and more setup.
2. **Phone only.** Simplest, but one cleared browser loses everything, and no path to other users.
3. **Google Sheet.** Easy to poke at, clumsy to connect, poor base for other users.

Builder's call: Supabase, in a new project separate from the owner's other work. Checked 2026-12-16: $0 a
month on the current free plan. Creating it still needs the owner's yes.

## What the user does

**Sign in.** Optional. Signed out, the app behaves as it does today. Saving a visit or ticket asks for
email and password, then stays signed in. (Builder's call: emailed codes were the first idea, but Supabase's
built-in email can't send codes from new free projects, only reaches the project's own team, and allowed 2
messages an hour when checked 2026-12-16.) The owner creates his own account in the app; new sign-ups are then
switched off until the app is ready for other people. If he is signed out when he saves, the visit stays on the
phone as a draft and is attached to the account that next signs in, after asking.

**Scan a machine.** Scan as now, then "Save to a machine". Saved machines are listed, nearest first if the
user allows location; or add a new one: name (such as "Kroger, Main St"), optional note ("left of the
entrance"), and location from the phone or a typed address. A typed
address is not turned into map coordinates in part one, so those machines list after the ones with a phone
location. Two machines in one store are two machines.
Location is requested only when the user taps for it.

Saving asks "Did you get the whole screen?", defaulting to yes. Only a whole-screen scan can say a game is
gone; after a partial one, a missing game is simply "not seen". Games added by name are saved as part of
the visit, marked as typed in. After saving, the next scan starts a fresh list, so two machines never mix.

**Machine page.**

    Kroger, Main St            last scan: Tue
      New: Loteria $2     Gone: 100X The Money $20
      You here: spent $140 · won $95 · down $45
    [Scan machine]   [Log tickets]
    Earlier scans: Dec 9, Dec 2, Nov 28

**Log tickets.** From a machine, tap games from its latest scan and set how many; or photograph the
tickets, and the app reads game, pack and ticket number from the printed front or back for the user to
confirm. Any other game can be found by name. A ticket can be logged with no machine. Price and time fill
in by themselves and can be changed. A "free ticket" switch logs one claimed from an earlier win at $0.

Photo logging is built last, and only against sample photos of real tickets, because the pack and ticket
number must be told apart from the validation code. Tapping games works without it.

**Enter results.** "Waiting on a result" lists unscratched tickets with [Lost] and [Won $__], plus "Won a
free ticket". Totals count cash only: a free-ticket win adds $0, its replacement costs $0, and whatever
the replacement wins counts in full, so nothing is counted twice. (Builder's call.) Results can be corrected; tickets, scans and
machines can be deleted after a confirmation. Deleting a machine keeps its tickets, without a machine.

**Totals.** Spent, won and net: overall, by month, by game and by machine. Tickets still waiting are shown
separately and left out of net.

**Export.** One button downloads machines, scans and tickets as spreadsheet (CSV) files.

## What is stored
Every row carries its owner. The database itself enforces that a person can read and change only their own
rows; the key in the public page grants nothing more.

- **machines:** name, note, address, latitude and longitude, created time.
- **scans:** machine, time, whole screen or partial, number of photos.
- **scan games:** scan, game number, name and price at that time, available / sold out / error, tickets
  left when shown, read from photo or typed in. Each tile is its own row, even when one game fills several,
  because merged counts would spoil later ticket-speed figures. The ranking keeps using one merged entry per
  game, as today. The photo instructions change to report every tile; overlapping photos of one screen may
  repeat a tile, so each row also records which photo it came from. Tiles that match no known game are kept by name.
- **tickets:** machine (optional), game number, name, price, bought time, pack and ticket number when known,
  result (waiting / lost / won), amount, free-ticket flag, result time, and a copy of the game's prize table
  and top-prize counts at purchase. That copy is what makes a fair luck comparison possible later, because
  games retire and their tables disappear.

The same game, pack and ticket number cannot be logged twice by one person; the app says it already has it.
Photos are not stored. Ticket reading must ignore barcodes and any scratch-off validation code.

## When things go wrong
- No signal: the phone keeps a copy of the person's machines, latest scans and tickets, so they can be viewed,
  logged and marked offline once signed in. (Reading a photo still needs a connection.) Signing out clears
  that copy, after a warning if anything is unsent. The save is kept on the phone, shown as "not saved online yet", and retried. Each save has its
  own id, so a retry never makes duplicates, and saves go up in the order they were made. If two devices
  change the same record, the latest change wins.
- Unreadable ticket photo: say so and fall back to picking the game.
- Location refused: type an address or leave it blank.
- Free-plan databases are paused when idle. The existing three-times-a-week GitHub job makes one harmless
  read to keep it awake; if it is paused anyway, the analyzer still works and saves wait on the phone.
- The free plan should not be relied on for backups, so the export button is the backup for now.

## Before anyone else signs up (not part one)
A proper email sender to confirm addresses and reset passwords, account deletion, a privacy notice, paid-plan backups, and a check
of the lottery's website terms on using its data and images.

## Testing
- Automated: new / gone comparison including partial scans, totals, export, retry without duplicates.
- Privacy: two test users, each proven unable to read or change the other's rows in every table.
- By hand at phone size: scan, save, log, mark won, see totals; and the analyzer while signed out.

## Left to the builder
File layout, visual details within the current look, exact column types, distances for "nearest", and wording.
