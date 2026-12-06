import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { analyze, addSoldPriors, standouts } from "../score.js";

const data = JSON.parse(fs.readFileSync(new URL("../data/games.json", import.meta.url), "utf8"));
const all = addSoldPriors(structuredClone(data.games)).map(analyze).filter(Boolean);
const pick = (nums) => nums.map((n) => all.find((a) => a.game.num === n)).filter(Boolean);

test("standouts: each crown goes to exactly one game on the machine", () => {
  const machine = pick([1843, 1876, 1813, 1707, 1919]);
  const flags = standouts(machine, all, { machine: true });
  assert.equal(flags.size, machine.length);
  for (const k of ["best-big", "best-jackpot", "best-ret", "best-any"])
    assert.equal([...flags.values()].filter((fs) => fs.some((f) => f.kind === k)).length, 1, k);
  for (const fs of flags.values()) for (const f of fs) assert.ok(f.label.length <= 26 && f.detail.length > 10, f.label);
  // Crowns come first on a game that has one.
  for (const fs of flags.values()) if (fs.some((f) => f.tone === "best")) assert.equal(fs[0].tone, "best");
});

test("standouts: no crowns without the machine option or with too few games", () => {
  const crowns = (m) => [...m.values()].flat().filter((f) => f.tone === "best").length;
  assert.equal(crowns(standouts(pick([1843, 1876, 1813]), all)), 0);
  assert.equal(crowns(standouts(pick([1843, 1876]), all, { machine: true })), 0);
});

test("standouts: a claimed-out game is flagged bad and gets no good top-prize flag", () => {
  const done = all.find((a) => a.topLeft === 0);
  assert.ok(done, "data has a claimed-out game");
  const k = standouts([done], all).get(done.game.num).map((f) => f.kind);
  assert.ok(k.includes("gone") && !k.includes("boost") && !k.includes("untouched"), k.join());
});

test("standouts: flags are selective, not on every game", () => {
  const flags = standouts(all, all);
  const count = (kind) => [...flags.values()].filter((fs) => fs.some((f) => f.kind === kind)).length;
  assert.ok(count("hot") > 3 && count("hot") < all.length * 0.5, `hot ${count("hot")} of ${all.length}`);
  assert.ok(count("payback-high") <= Math.ceil(all.length * 0.15));
  assert.ok(count("boost") > 0 && count("boost") < all.length * 0.4, `boost ${count("boost")}`);
});

test("standouts: a strong prize size really is at least twice the typical chance per dollar", () => {
  const flags = standouts(all, all);
  for (const a of all) {
    const hot = flags.get(a.game.num).find((f) => f.kind === "hot");
    if (hot) assert.match(hot.detail, /about ([2-9]|\d\d+)\.\d× the usual/, `${a.game.num} ${hot.detail}`);
  }
});
