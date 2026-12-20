// Scoring model shared by the app (browser) and the tests (Node).
//
// What is known: printed odds for every prize tier, and how many top prizes
// have been claimed out of the total. What is not published: how many tickets
// are still unsold. So the current top-prize odds are an estimate:
//
//   current odds = printed odds x (share of top prizes left) / (share of tickets left)
//
// The share of tickets sold is estimated from two things:
//   1. the game's own claims, claimed / total. With only 3 or 4 top prizes this
//      says very little, since they can all turn up early or all late.
//   2. how old the game is (game.launch, its start date; a game without one
//      is placed by its number, since numbers are issued in launch order).
//      Games that went on sale around the same time have, pooled together, a
//      far steadier claimed share than any one of them.
// The two are blended: a game with few top prizes leans on its age group, a
// game with hundreds leans on its own count.

const PRIOR_WEIGHT = 4; // the age group counts as much as 4 top prizes of evidence
const MAX_SOLD = 0.95;  // never assume a game still on sale is fully sold

const bestRow = (game) => [...(game.tops || [])].sort((a, b) => b.total - a.total)[0];

/**
 * Sets game.soldPrior on every game: the claimed share of top prizes among
 * games launched around the same time (nearest in start-date order), not
 * counting the game itself. Call once on the full active list.
 */
export function addSoldPriors(games, { band = 6, rowCap = 10 } = {}) {
  const rows = games.map((game) => ({ game, t: bestRow(game) })).filter((r) => r.t?.total > 0).sort((a, b) => a.game.num - b.game.num);
  // Order by start date. A game with no date borrows the date of the nearest-numbered game that has one.
  const dated = rows.filter((r) => r.game.launch);
  for (const r of rows) {
    const src = r.game.launch ? r : dated.reduce((best, d) => (!best || Math.abs(d.game.num - r.game.num) < Math.abs(best.game.num - r.game.num) ? d : best), null);
    r.when = src ? Date.parse(src.game.launch) : 0;
  }
  rows.sort((a, b) => a.when - b.when || a.game.num - b.game.num);
  rows.forEach((r, i) => {
    let k = 0, n = 0;
    rows.forEach((o, j) => {
      if (i === j) return;
      // Weight by closeness in launch order; cap each game so one with a huge prize count cannot swamp the rest.
      const w = Math.exp(-0.5 * ((i - j) / band) ** 2) * Math.min(o.t.total, rowCap);
      k += w * (o.t.claimed / o.t.total);
      n += w;
    });
    r.game.soldPrior = n > 0 ? k / n : null;
  });
  return games;
}

/** Estimated share of the print run already sold. */
export function soldEstimate(game) {
  const t = bestRow(game);
  if (!t || !t.total) return game.soldPrior ?? 0;
  if (game.soldPrior == null) return t.claimed / (t.total + 1); // no age information
  return Math.min(MAX_SOLD, (t.claimed + PRIOR_WEIGHT * game.soldPrior) / (t.total + PRIOR_WEIGHT));
}

/**
 * Multiplier applied to the printed top-prize probability: share of prizes
 * left over share of tickets left. 0 when every top prize is claimed. Above 1
 * means prizes have been claimed more slowly than tickets have sold.
 */
export function topPrizeFactor(claimed, total, sold = claimed / (total + 1)) {
  if (!total || total <= 0) return 1;
  if (claimed >= total) return 0;
  return (total - claimed) / total / (1 - Math.min(sold, MAX_SOLD));
}

/**
 * How sure the sold estimate is. Treats the share sold as a Beta distribution
 * built from the game's own claims plus the age-group evidence, and returns
 * the low and high ends of the middle 80% of the resulting top-prize factor.
 * A game with 3 top prizes gets a wide range; one with hundreds a narrow one.
 */
export function factorRange(claimed, total, prior, level = 0.8) {
  if (!total || claimed >= total || prior == null) return null;
  const a = claimed + PRIOR_WEIGHT * prior + 1e-6, b = total - claimed + PRIOR_WEIGHT * (1 - prior) + 1e-6;
  const N = 2000, xs = [], logw = [];
  for (let i = 0; i < N; i++) {
    const x = (i + 0.5) / N;
    xs.push(x);
    logw.push((a - 1) * Math.log(x) + (b - 1) * Math.log(1 - x));
  }
  const m = Math.max(...logw);
  const w = logw.map((l) => Math.exp(l - m));
  const sum = w.reduce((s, v) => s + v, 0);
  const q = (p) => { let c = 0; for (let i = 0; i < N; i++) { c += w[i] / sum; if (c >= p) return xs[i]; } return xs[N - 1]; };
  const left = (total - claimed) / total;
  const f = (sold) => left / (1 - Math.min(sold, MAX_SOLD));
  return { lo: f(q((1 - level) / 2)), hi: f(q(1 - (1 - level) / 2)) };
}

/** Per-game numbers. Returns null when the game has no odds table. */
export function analyze(game) {
  const o = game.odds;
  if (!o || !o.tiers?.length || !game.price) return null;
  const tiers = o.tiers.map((t) => ({ ...t, p: 1 / t.odds, factor: 1 }));
  const cash = tiers.filter((t) => !t.ticket);
  const tops = [...(game.tops || [])].sort((a, b) => (b.prize || 0) - (a.prize || 0));
  const sold = soldEstimate(game);
  const useAge = game.soldPrior != null;
  tops.forEach((top, i) => {
    let tier = cash.find((t) => t.prize === top.prize && !t.top);
    if (!tier && i === 0) tier = cash[cash.length - 1]; // listed top prize differs from the table's
    if (tier) {
      tier.top = top;
      tier.factor = useAge ? topPrizeFactor(top.claimed, top.total, sold) : topPrizeFactor(top.claimed, top.total);
    }
  });
  for (const t of tiers) t.pNow = t.p * t.factor;
  const best = cash[cash.length - 1];
  const atLeast = (x, hi = Infinity) => cash.filter((t) => t.prize >= x && t.prize < hi).reduce((s, t) => s + t.pNow, 0);
  const ev = tiers.reduce((s, t) => s + t.prize * t.pNow, 0);
  // What an ordinary run of tickets pays: the same sum without the prizes almost nobody hits.
  const evEveryday = tiers.filter((t) => t.prize < GRAND_PRIZE_MIN).reduce((s, t) => s + t.prize * t.pNow, 0);
  return {
    game,
    price: game.price,
    tiers,
    topPrize: best.prize,
    topLabel: best.label || null,
    topLeft: best.top ? best.top.total - best.top.claimed : null,
    topTotal: best.top ? best.top.total : null,
    pTop: best.pNow,
    pTopPrinted: best.p,
    pAny: o.overall ? 1 / o.overall : tiers.reduce((s, t) => s + t.p, 0),
    overall: o.overall,
    returnRate: ev / game.price,
    sold,
    agePrior: game.soldPrior ?? null,
    topFactor: best.factor,
    topRange: useAge && best.top ? factorRange(best.top.claimed, best.top.total, game.soldPrior) : null,
    topShareLeft: best.top && best.top.total ? (best.top.total - best.top.claimed) / best.top.total : null,
    everydayRate: evEveryday / game.price,
    atLeast,
  };
}

export const GRAND_PRIZE_MIN = 100000;

export const METRICS = {
  // Grand prizes only: a $100 top prize is not what anyone means by "jackpot".
  jackpot: { label: "Grand prize", value: (a) => (a.topPrize >= GRAND_PRIZE_MIN ? a.pTop / a.price : 0) },
  big: { label: "$1M+", value: (a) => a.atLeast(1000000) / a.price },
  mid: { label: "$500–$50K", value: (a) => a.atLeast(500, 100000) / a.price },
  any: { label: "Any win", value: (a) => a.pAny / a.price },
  ret: { label: "Return", value: (a) => a.returnRate },
  // Top prizes left compared with tickets left. Only games whose top prize can still be won, and where age is known.
  boost: { label: "Boost", value: (a) => (a.agePrior != null && a.topLeft > 0 ? a.topFactor : 0) },
};

/** Rank analysed games by a per-dollar metric; score is 0-100 relative to the best in the set. */
export function rank(analyses, valueFn) {
  const rows = analyses.map((a) => ({ a, v: valueFn(a) })).filter((r) => r.v > 0).sort((x, y) => y.v - x.v);
  const max = rows[0]?.v || 1;
  return rows.map((r) => ({ ...r, score: Math.round((r.v / max) * 100) }));
}

export const PRIZE_LEVELS = [100, 500, 1000, 5000, 10000, 100000, 1000000];

/** For each prize level, the games most likely per dollar to pay at least that much. */
export function bestByPrize(analyses, levels = PRIZE_LEVELS) {
  return levels
    .map((level) => ({ level, rows: rank(analyses, (a) => a.atLeast(level) / a.price) }))
    .filter((x) => x.rows.length);
}

/** A game on the machine that can't be bought right now: sold out, or showing an ERROR overlay. */
export const isOut = (s) => !!(s && (s.soldOut || s.error));

/**
 * Fold one tile read from a machine photo into what we know about that game.
 * tile.status is "available", "sold_out" or "error".
 * Within one scan the same game can sit on several tiles; it counts as buyable if any tile is.
 * A new scan replaces what an earlier scan said, so a game that has since errored or sold out stops showing as available.
 */
export function mergeTile(prev, tile, seenThisScan = false) {
  const left = Math.max(tile.tickets_left ?? -1, seenThisScan ? prev?.left ?? -1 : -1);
  if (tile.status === "available" || (seenThisScan && prev && !isOut(prev)))
    return { soldOut: false, error: false, left };
  const error = tile.status === "error" || (seenThisScan && !!prev?.error);
  return { soldOut: !error, error, left };
}

/** Same checks the data pipeline uses, for odds tables read on the phone. */
export function oddsProblems(odds, game) {
  const p = [];
  const cash = odds.tiers.filter((t) => !t.ticket);
  if (!odds.overall) p.push("no overall odds");
  if (cash.length < 2) p.push("too few prize tiers");
  for (let i = 1; i < cash.length; i++)
    if (cash[i].prize <= cash[i - 1].prize) { p.push("prizes not increasing"); break; }
  if (odds.overall && odds.tiers.every((t) => t.odds > 0)) {
    const ratio = odds.tiers.reduce((s, t) => s + 1 / t.odds, 0) * odds.overall;
    if (ratio < 0.9 || ratio > 1.06) p.push("tier odds do not add up to the overall odds");
  }
  return p;
}

// ---------- standouts ----------
// What is unusual about a game, for badges. "Typical" always means the median
// across the reference set (every active game), per dollar, so a $30 ticket is
// not flagged just for being a $30 ticket.

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : 0; };
const quantile = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : 0; };
const short = (n) => (n >= 1e6 ? `$${n / 1e6}M` : n >= 1000 ? `$${n / 1000}K` : `$${n}`);

export const STANDOUT_LEVELS = [100, 500, 1000, 10000, 100000, 1000000];

/**
 * Flags for each game in `pool`, judged against `reference` (all active games).
 * Returns Map(num -> [{ kind, tone, label, detail }]), strongest first.
 * tone: "best" (best on this machine), "good", "warn", "bad".
 * `machine` adds the best-on-this-machine crowns, which only mean something
 * when the pool is one machine's games.
 */
export function standouts(pool, reference = pool, { machine = false } = {}) {
  const out = new Map(pool.map((a) => [a.game.num, []]));
  const add = (a, flag) => out.get(a.game.num).push(flag);
  const ref = reference.length ? reference : pool;

  const typical = Object.fromEntries(STANDOUT_LEVELS.map((L) => {
    const vals = ref.map((a) => a.atLeast(L) / a.price).filter((v) => v > 0);
    // "usual" is the median; "rare" is the level only about one game in twenty reaches.
    return [L, vals.length >= 5 ? { usual: median(vals), rare: quantile(vals, 0.95) } : null];
  }));
  const retHi = quantile(ref.map((a) => a.returnRate), 0.9), retLo = quantile(ref.map((a) => a.returnRate), 0.1);
  const anyHi = quantile(ref.map((a) => a.pAny), 0.9);

  if (machine && pool.length >= 3) {
    const crown = (key, label, detail) => {
      const best = rank(pool, METRICS[key].value)[0];
      if (best) add(best.a, { kind: "best-" + key, tone: "best", label, detail: detail(best.a) });
    };
    crown("big", "Best $1M+ shot here", () => "Best chance per dollar at $1,000,000 or more on this machine.");
    crown("jackpot", "Best top-prize shot here", () => "Best chance per dollar at its top prize on this machine.");
    crown("ret", "Best payback here", (a) => `Highest payback on this machine, about ${Math.round(a.returnRate * 100)}¢ per $1.`);
    crown("any", "Most wins per $ here", () => "Most winning tickets per dollar on this machine.");
  }

  for (const a of pool) {
    // A prize size where this game's printed table is far more generous than usual.
    let hot = null;
    for (const L of STANDOUT_LEVELS) {
      if (!typical[L] || L > a.topPrize) continue;
      const p = a.atLeast(L), perDollar = p / a.price, ratio = perDollar / typical[L].usual;
      if (perDollar >= typical[L].rare && ratio >= 2 && (!hot || ratio > hot.ratio)) hot = { L, p, ratio };
    }
    if (hot) add(a, { kind: "hot", tone: "good", label: `Strong at ${short(hot.L)}+`,
      detail: `${short(hot.L)} or more: 1 in ${Math.round(1 / hot.p).toLocaleString("en-US")}, about ${hot.ratio.toFixed(1)}× the usual chance per dollar.` });

    if (a.topTotal != null && a.agePrior != null) {
      if (a.topLeft === 0) add(a, { kind: "gone", tone: "bad", label: "Top prize gone", detail: `All ${a.topTotal} top prizes have been claimed.` });
      else {
        if (a.topFactor >= 1.5) add(a, { kind: "boost", tone: "good", label: `Top prize ×${a.topFactor.toFixed(1)}`,
          detail: `Top prizes are being claimed more slowly than tickets are selling: ${a.topLeft} of ${a.topTotal} left with about ${Math.round(a.sold * 100)}% of tickets sold.` });
        else if (a.topFactor <= 0.7) add(a, { kind: "drained", tone: "warn", label: `Top prize ×${a.topFactor.toFixed(1)}`,
          detail: `Top prizes have gone faster than tickets: ${a.topLeft} of ${a.topTotal} left with about ${Math.round(a.sold * 100)}% of tickets sold.` });
        if (a.topLeft === a.topTotal && a.agePrior >= 0.3) add(a, { kind: "untouched", tone: "good", label: "No top prize claimed yet",
          detail: `All ${a.topTotal} top prizes are still out there; games this age have usually given up about ${Math.round(a.agePrior * 100)}%.` });
      }
    }

    const crowned = (k) => out.get(a.game.num).some((f) => f.kind === k);
    if (a.returnRate >= retHi && !crowned("best-ret")) add(a, { kind: "payback-high", tone: "good", label: `Pays ${Math.round(a.returnRate * 100)}¢/$1`, detail: "Payback is in the top tenth of all active games." });
    else if (a.returnRate <= retLo && a.returnRate < retHi) add(a, { kind: "payback-low", tone: "warn", label: `Pays ${Math.round(a.returnRate * 100)}¢/$1`, detail: "Payback is in the bottom tenth of all active games." });

    if (a.pAny >= anyHi) add(a, { kind: "wins-often", tone: "good", label: `Wins 1 in ${(1 / a.pAny).toFixed(2)}`, detail: "Wins something more often than nine in ten active games." });
  }

  const order = { best: 0, good: 1, bad: 2, warn: 3 };
  for (const flags of out.values()) flags.sort((x, y) => order[x.tone] - order[y.tone]);
  return out;
}
