// Rules for the machine and ticket log: no page, no network, so they can be tested on their own.

const nameKey = (t) => String(t.name).toLowerCase().replace(/[^a-z0-9]+/g, "") + "|" + Number(t.price || 0);

/**
 * What changed at one machine on its latest scan. `scans` are all of that machine's scans.
 * Only a scan of the whole screen can show that a game is gone, and a game can only be called
 * new if an earlier whole scan shows it was missing.
 */
export function visitDiff(scans, tiles) {
  const ordered = [...scans].sort((a, b) => Date.parse(a.scanned_at) - Date.parse(b.scanned_at));
  const latest = ordered.pop();
  if (!latest || !ordered.length) return { fresh: [], gone: [], notSeen: [] };
  // A game that has left the lottery's list is read without a number; its name and price still tie it to earlier scans.
  const numbers = new Map(tiles.filter((t) => t.game_num != null).map((t) => [nameKey(t), t.game_num]));
  const gameKey = (t) => t.game_num ?? numbers.get(nameKey(t)) ?? nameKey(t);
  const of = (s) => {
    const out = new Map();
    for (const t of tiles) if (t.scan_id === s.id && !out.has(gameKey(t))) out.set(gameKey(t), t);
    return out;
  };
  let before = new Map(), complete = false;
  for (const s of ordered) {
    if (s.whole_screen) { before = of(s); complete = true; }
    else before = new Map([...before, ...of(s)]);
  }
  const now = of(latest);
  const fresh = complete ? [...now].filter(([k]) => !before.has(k)).map(([, t]) => t) : [];
  const missing = [...before].filter(([k]) => !now.has(k)).map(([, t]) => t);
  return { fresh, gone: latest.whole_screen ? missing : [], notSeen: latest.whole_screen ? [] : missing };
}

const cents = (x) => Math.round(Number(x || 0) * 100);

/**
 * Cash only. A free ticket won adds nothing and its replacement costs nothing, so neither is
 * counted twice. Tickets without a result are counted apart.
 */
export function totals(tickets) {
  let count = 0, spent = 0, won = 0, waiting = 0, waitingSpent = 0;
  for (const t of tickets) {
    const cost = t.was_free ? 0 : cents(t.price);
    if (t.result === "waiting") { waiting++; waitingSpent += cost; continue; }
    count++;
    spent += cost;
    if (t.result === "won") won += cents(t.won_amount);
  }
  return { count, spent: spent / 100, won: won / 100, net: (won - spent) / 100, waiting, waitingSpent: waitingSpent / 100 };
}

export function groupTotals(tickets, keyFn) {
  const groups = new Map();
  for (const t of tickets) {
    const k = keyFn(t);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(t);
  }
  return [...groups].map(([key, ts]) => ({ key, ...totals(ts) }));
}

/** "2026-12", by the phone's own calendar. */
export function monthKey(ticket) {
  const d = new Date(ticket.bought_at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/** Spreadsheet text. A leading quote stops a name like "=1+1" from running as a formula. */
export function toCsv(rows, columns) {
  const cell = (v) => {
    if (v == null) return "";
    let s = String(v);
    if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [columns.join(","), ...rows.map((r) => columns.map((c) => cell(r[c])).join(","))].join("\r\n") + "\r\n";
}

function miles(a, b) {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 2 * 3958.8 * Math.asin(Math.sqrt(h));
}

/** Nearest first when `here` is known; machines with no coordinates come last, by name. */
export function sortByDistance(machines, here) {
  return machines
    .map((m) => ({ ...m, miles: here && m.lat != null && m.lng != null ? miles(here, m) : null }))
    .sort((a, b) => (a.miles ?? Infinity) - (b.miles ?? Infinity) || a.name.localeCompare(b.name, "en", { numeric: true, sensitivity: "base" }));
}
