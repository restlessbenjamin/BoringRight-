import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { topPrizeFactor, analyze, rank, bestByPrize, METRICS, oddsProblems, addSoldPriors, soldEstimate, isOut, mergeTile } from "../score.js";
import { parseTopPrizesPage, appendHistory } from "./lib.mjs";
import { factorRange } from "../score.js";

test("boost: likely range brackets the estimate and narrows with more top prizes", () => {
  const few = factorRange(1, 3, 0.8), many = factorRange(100, 300, 0.8);
  assert.ok(few.lo < few.hi && many.lo < many.hi);
  assert.ok(few.hi - few.lo > many.hi - many.lo, "3 prizes is less certain than 300");
  const est = topPrizeFactor(1, 3, (1 + 4 * 0.8) / (3 + 4));
  assert.ok(few.lo < est && est < few.hi, `${few.lo} ${est} ${few.hi}`);
  assert.equal(factorRange(3, 3, 0.8), null);
});

test("boost: ranks only games whose top prize is still there, and everyday payback is below full payback", () => {
  const all = addSoldPriors(structuredClone(data.games)).map(analyze).filter(Boolean);
  const rows = rank(all, METRICS.boost.value);
  assert.ok(rows.length > 10);
  for (const r of rows) assert.ok(r.a.topLeft > 0 && r.a.topRange && r.a.topRange.lo <= r.a.topFactor + 1e-9 && r.a.topFactor <= r.a.topRange.hi + 1e-9, `${r.a.game.num}`);
  for (const a of all) assert.ok(a.everydayRate <= a.returnRate + 1e-9 && a.everydayRate > 0.3, `${a.game.num} ${a.everydayRate}`);
});

test("history: adds a week, overwrites the same week, survives a bad file", () => {
  const games = [{ num: 7, tops: [{ prize: 100, claimed: 1, total: 3 }] }];
  const h1 = appendHistory({}, "Sunday, November 22, 2026", games);
  const h2 = appendHistory(h1, "Sunday, November 29, 2026", [{ num: 7, tops: [{ prize: 100, claimed: 2, total: 3 }] }]);
  assert.deepEqual(Object.keys(h2), ["Sunday, November 22, 2026", "Sunday, November 29, 2026"]);
  assert.deepEqual(h2["Sunday, November 29, 2026"][7], [[100, 2, 3]]);
  assert.equal(Object.keys(appendHistory(h2, "Sunday, November 29, 2026", games)).length, 2);
  assert.deepEqual(Object.keys(appendHistory(null, "x", games)), ["x"]);
});

const data = JSON.parse(fs.readFileSync(new URL("../data/games.json", import.meta.url), "utf8"));
const game = (n) => data.games.find((g) => g.num === n);

test("top prize factor", () => {
  assert.equal(topPrizeFactor(0, 3), 1); // nothing claimed: printed odds stand
  assert.equal(topPrizeFactor(3, 3), 0); // all claimed: no chance
  assert.ok(Math.abs(topPrizeFactor(2, 3) - 2 / 3) < 1e-9);
  assert.ok(topPrizeFactor(20, 21) > 1 / 21 && topPrizeFactor(20, 21) < 1);
});

test("every stored odds table is plausible", () => {
  // A brand-new game may have no table yet (odds: null); the app reads those on demand.
  const withOdds = data.games.filter((g) => g.odds);
  assert.ok(withOdds.length >= data.games.length * 0.8, "most games have odds tables");
  for (const g of withOdds) assert.deepEqual(oddsProblems(g.odds, g), [], `${g.num} ${g.name}`);
});

test("analyze: Millionaire Maker matches hand calculation", () => {
  const g = structuredClone(game(1843));
  g.tops = [{ prize: 1000000, claimed: 10, total: 19 }];
  const a = analyze(g);
  assert.equal(a.topPrize, 1000000);
  assert.equal(a.topLeft, 9);
  assert.ok(Math.abs(1 / a.pTop - 500000) < 1000, `1 in ${1 / a.pTop}`);
  assert.ok(a.returnRate > 0.8 && a.returnRate < 0.87, `return ${a.returnRate}`);
});

test("analyze: two-row game adjusts both listed prizes", () => {
  const a = analyze(game(1737));
  const adjusted = a.tiers.filter((t) => t.top).map((t) => t.prize);
  assert.deepEqual(adjusted, [1000000, 7000000]);
});

test("a game with every top prize claimed drops out of the jackpot ranking", () => {
  const g = structuredClone(game(1843));
  g.tops = [{ prize: 1000000, claimed: 19, total: 19 }];
  assert.equal(rank([analyze(g)], METRICS.jackpot.value).length, 0);
});

test("rankings are sorted and scored against the best", () => {
  const all = addSoldPriors(structuredClone(data.games)).map(analyze).filter(Boolean);
  for (const m of Object.values(METRICS)) {
    const rows = rank(all, m.value);
    assert.equal(rows[0].score, 100);
    for (let i = 1; i < rows.length; i++) assert.ok(rows[i - 1].v >= rows[i].v);
  }
  assert.ok(bestByPrize(all).every((b) => b.rows.length > 0));
});

test("page parser reads the embedded list and merges duplicate game rows", () => {
  const html = `<caption>Data as of Sunday, November 8, 2026</caption><script>x({ topPrizListArray  : JSON.stringify([` +
    Array.from({ length: 20 }, (_, i) => `{"gameId":"${2000 + i}","gameName":"G${i}","ticketPrice":"$5","topPrize":"$100,000","claimed":"1","total":"3"}`).join(",") +
    `,{"gameId":"1737 ","gameName":"Club**","ticketPrice":"$30","topPrize":"$1,000,000","claimed":"15","total":"22"}` +
    `,{"gameId":"1737","gameName":"Club**","ticketPrice":"$30","topPrize":"$7,000,000","claimed":"3","total":"4"}]) });</script>`;
  const { asOf, games } = parseTopPrizesPage(html);
  assert.equal(asOf, "Sunday, November 8, 2026");
  assert.equal(games.length, 21);
  const club = games.find((g) => g.num === 1737);
  assert.equal(club.name, "Club");
  assert.deepEqual(club.tops.map((t) => t.prize), [7000000, 1000000]);
});

test("age: of two games with the same claims, the older one is further sold and has better top-prize odds", () => {
  const mk = (num, claimed, total) => ({ num, name: "G" + num, price: 5, tops: [{ prize: 100000, claimed, total }] });
  // Launch order 1..20: old games mostly claimed out, new games barely touched.
  const games = Array.from({ length: 20 }, (_, i) => mk(i + 1, i < 10 ? 9 : 1, 10));
  const old = mk(0, 2, 4), young = mk(21, 2, 4);
  addSoldPriors([old, ...games, young]);
  assert.ok(old.soldPrior > 0.8 && young.soldPrior < 0.2, `${old.soldPrior} ${young.soldPrior}`);
  assert.ok(soldEstimate(old) > soldEstimate(young));
  assert.ok(topPrizeFactor(2, 4, soldEstimate(old)) > 1); // half the prizes left in well under half the tickets
  assert.ok(topPrizeFactor(2, 4, soldEstimate(young)) < 1);
});

test("age: a game with many top prizes relies on its own count, and sold share is capped", () => {
  const big = { num: 5, name: "Big", price: 5, tops: [{ prize: 500, claimed: 500, total: 1000 }], soldPrior: 0.9 };
  assert.ok(Math.abs(soldEstimate(big) - 0.5) < 0.01);
  const done = { num: 6, name: "Done", price: 5, tops: [{ prize: 500, claimed: 999, total: 1000 }], soldPrior: 0.99 };
  assert.equal(soldEstimate(done), 0.95);
  assert.equal(topPrizeFactor(3, 3, 0.5), 0);
});

test("age: every real game gets a prior and a sane factor", () => {
  const games = addSoldPriors(structuredClone(data.games));
  for (const g of games) assert.ok(g.soldPrior >= 0 && g.soldPrior <= 1, `${g.num}`);
  for (const a of games.map(analyze).filter(Boolean)) assert.ok(a.topFactor >= 0 && a.topFactor < 4, `${a.game.num} x${a.topFactor}`);
});

test("age: start date outranks game number when both are known", () => {
  const mk = (num, launch, claimed, total) => ({ num, name: "G" + num, price: 5, launch, tops: [{ prize: 100000, claimed, total }] });
  const old = Array.from({ length: 10 }, (_, i) => mk(100 + i, "2024-01-0" + (i % 9 + 1), 9, 10));
  const fresh = Array.from({ length: 10 }, (_, i) => mk(200 + i, "2026-10-0" + (i % 9 + 1), 1, 10));
  const reissue = mk(50, "2026-10-05", 0, 3); // low number, but only just went on sale
  addSoldPriors([...old, ...fresh, reissue]);
  assert.ok(reissue.soldPrior < 0.3, `${reissue.soldPrior}`);
});

test("mergeTile: ERROR tiles count as not buyable", () => {
  const t = (status, tickets_left = -1) => ({ status, tickets_left });
  assert.deepEqual(mergeTile(undefined, t("error")), { soldOut: false, error: true, left: -1 });
  assert.deepEqual(mergeTile(undefined, t("sold_out")), { soldOut: true, error: false, left: -1 });
  assert.deepEqual(mergeTile(undefined, t("available", 4)), { soldOut: false, error: false, left: 4 });
  assert.ok(isOut(mergeTile(undefined, t("error"))));
  assert.ok(!isOut(mergeTile(undefined, t("available"))));
  // Same game on two tiles in one scan: buyable if either tile is.
  assert.ok(!isOut(mergeTile(mergeTile(undefined, t("error")), t("available"), true)));
  assert.ok(!isOut(mergeTile(mergeTile(undefined, t("available")), t("error"), true)));
  // A later scan replaces an earlier one, so a game that has since errored drops out.
  assert.ok(isOut(mergeTile({ soldOut: false, error: false, left: -1 }, t("error"), false)));
  // And a game that was errored comes back once a new scan shows it buyable.
  assert.ok(!isOut(mergeTile({ soldOut: false, error: true, left: -1 }, t("available"), false)));
});

test("machine photo 2026-11-30: the two ERROR games leave the list", () => {
  // Tiles as they appear on the machine in the photo, keyed to game numbers.
  const photo = [
    [1737, "available"], [1770, "available"], [1423, "available"], [1900, "error"], // Mystery Box Giveaway
    [1921, "error"], // $500,000 Hollywood Riches
    [1927, "available"], [1835, "available"], [1907, "available"],
    [1908, "available"], [1918, "available"], [1897, "available"], [1411, "available"],
  ];
  // The same machine scanned earlier, before those two games errored.
  const selected = new Map(photo.map(([n]) => [n, { soldOut: false, error: false, left: -1 }]));
  const seen = new Set();
  for (const [n, status] of photo) {
    selected.set(n, mergeTile(selected.get(n), { status, tickets_left: -1 }, seen.has(n)));
    seen.add(n);
  }
  const buyable = [...selected].filter(([, s]) => !isOut(s)).map(([n]) => n);
  assert.equal(buyable.length, 10);
  assert.ok(!buyable.includes(1900) && !buyable.includes(1921));
  assert.ok(selected.get(1900).error && selected.get(1921).error);
  for (const n of [1900, 1921]) assert.ok(game(n), `game ${n} is in the active list`);
});
