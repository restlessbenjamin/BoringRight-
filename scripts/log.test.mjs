import test from "node:test";
import assert from "node:assert/strict";
import { visitDiff, totals, groupTotals, monthKey, toCsv, sortByDistance } from "../log.js";

const scan = (id, day, whole_screen = true) => ({ id, scanned_at: `2026-12-${day}T12:00:00Z`, whole_screen });
const tiles = (scan_id, ...nums) => nums.map((n) => ({ scan_id, game_num: n, name: `G${n}`, price: 2, status: "available" }));
const nums = (xs) => xs.map((x) => x.game_num);

test("visit: new and gone against the previous whole scan, whatever order scans arrive in", () => {
  const d = visitDiff([scan("b", "09"), scan("a", "02")], [...tiles("a", 1, 2), ...tiles("b", 2, 3)]);
  assert.deepEqual([nums(d.fresh), nums(d.gone), nums(d.notSeen)], [[3], [1], []]);
});

test("visit: a first scan has nothing new or gone", () => {
  assert.deepEqual(visitDiff([scan("a", "02")], tiles("a", 1)), { fresh: [], gone: [], notSeen: [] });
  assert.deepEqual(visitDiff([], []), { fresh: [], gone: [], notSeen: [] });
});

test("visit: a partial scan never says a game is gone", () => {
  const d = visitDiff([scan("a", "02"), scan("b", "09", false)], [...tiles("a", 1, 2), ...tiles("b", 2, 3)]);
  assert.deepEqual([nums(d.fresh), nums(d.gone), nums(d.notSeen)], [[3], [], [1]]);
});

test("visit: games missed by a partial scan are not called new next time", () => {
  const d = visitDiff([scan("a", "02"), scan("b", "05", false), scan("c", "09")], [...tiles("a", 1, 2), ...tiles("b", 2), ...tiles("c", 1, 2)]);
  assert.deepEqual([nums(d.fresh), nums(d.gone)], [[], []]);
});

test("visit: with only partial scans before, nothing can be called new", () => {
  const d = visitDiff([scan("a", "02", false), scan("b", "09")], [...tiles("a", 1), ...tiles("b", 2)]);
  assert.deepEqual([nums(d.fresh), nums(d.gone)], [[], [1]]);
});

test("visit: sold out is still on the machine, and several tiles of a game count once", () => {
  const b = tiles("b", 1, 2, 2);
  b[0].status = "sold_out";
  const d = visitDiff([scan("a", "02"), scan("b", "09")], [...tiles("a", 1), ...b]);
  assert.deepEqual([nums(d.fresh), nums(d.gone)], [[2], []]);
});

const T = (o) => ({ price: 5, was_free: false, result: "lost", won_amount: 0, won_free_ticket: false, bought_at: "2026-12-02T12:00:00Z", ...o });

test("totals: cash only, waiting kept apart, free tickets never counted twice", () => {
  const t = totals([
    T(), T({ result: "won", won_amount: 20 }),
    T({ result: "won", won_free_ticket: true }),
    T({ was_free: true, result: "won", won_amount: 10 }),
    T({ result: "waiting" }), T({ result: "waiting", was_free: true }),
  ]);
  assert.deepEqual(t, { count: 4, spent: 15, won: 30, net: 15, waiting: 2, waitingSpent: 5 });
  assert.equal(totals([T({ price: 0.1 }), T({ price: 0.2 })]).spent, 0.3);
  assert.equal(totals([T({ price: "5.00", result: "won", won_amount: "7.50" })]).net, 2.5);
});

test("totals: grouped, and months follow the local calendar", () => {
  const late = new Date(2026, 10, 30, 23, 30).toISOString();
  assert.equal(monthKey(T({ bought_at: late })), "2026-11");
  const g = groupTotals([T({ name: "A" }), T({ name: "B" }), T({ name: "A" })], (t) => t.name);
  assert.deepEqual(g.map((x) => [x.key, x.spent]), [["A", 10], ["B", 5]]);
});

test("csv: commas, quotes and line breaks hold, and text cannot run as a formula", () => {
  const csv = toCsv([{ a: 'He said "hi", ok', b: "=1+1", c: -5, d: null }, { a: "x\ny", b: "-2", c: 0, d: false }], ["a", "b", "c", "d"]);
  assert.equal(csv, 'a,b,c,d\r\n"He said ""hi"", ok",\'=1+1,-5,\r\n"x\ny",\'-2,0,false\r\n');
});

test("distance: nearest first, machines without coordinates last by name", () => {
  const out = sortByDistance([{ name: "Z" }, { name: "Far", lat: 34, lng: -84 }, { name: "Near", lat: 33.01, lng: -84 }, { name: "A", lat: null, lng: null }], { lat: 33, lng: -84 });
  assert.deepEqual(out.map((m) => m.name), ["Near", "Far", "A", "Z"]);
  assert.ok(out[0].miles > 0.6 && out[0].miles < 0.8);
  assert.equal(out[2].miles, null);
  assert.deepEqual(sortByDistance([{ name: "b" }, { name: "A" }], null).map((m) => m.name), ["A", "b"]);
});

test("visit: a game that dropped off the lottery's list is still the same game", () => {
  const d = visitDiff([scan("a", "02"), scan("b", "09")], [
    { scan_id: "a", game_num: 7, name: "100x The Money", price: 20, status: "available" },
    { scan_id: "b", game_num: null, name: "100X THE MONEY", price: 20, status: "available" },
  ]);
  assert.deepEqual(d, { fresh: [], gone: [], notSeen: [] });
});
