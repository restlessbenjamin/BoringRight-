import test from "node:test";
import assert from "node:assert/strict";
import { createSync } from "../sync.js";

function setup() {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => { if (storage.full) throw new Error("quota"); mem.set(k, v); }, removeItem: (k) => mem.delete(k) };
  const db = { machines: new Map(), scans: new Map(), scan_tiles: new Map(), tickets: new Map() };
  const calls = [];
  const remote = {
    online: true, loseReply: false, reject: () => null,
    async upsert(table, rows) {
      await null;
      if (!remote.online) throw Object.assign(new Error("offline"), { retry: true });
      calls.push([table, ...rows.map((r) => r.id)]);
      const e = remote.reject(table, rows);
      if (e) throw e;
      for (const r of rows) db[table].set(r.id, { ...db[table].get(r.id), ...r });
      if (remote.loseReply) { remote.loseReply = false; throw Object.assign(new Error("lost"), { retry: true }); }
    },
    async remove(table, id) { await null; if (!remote.online) throw Object.assign(new Error("offline"), { retry: true }); calls.push(["-" + table, id]); db[table].delete(id); },
    async list(table) { await null; if (!remote.online) throw Object.assign(new Error("offline"), { retry: true }); return [...db[table].values()]; },
  };
  let n = 0;
  const make = () => createSync({ storage, remote, now: () => `t${++n}`, uuid: () => `id${++n}` });
  const s = make();
  s.setUser("ann");
  return { s, storage, remote, db, calls, make, mem };
}

test("sync: saves offline, survives a reload, then sends in order", async () => {
  const { s, remote, calls, make } = setup();
  remote.online = false;
  s.put("machines", { id: "m", name: "Kroger" });
  s.put("tickets", { id: "t", machine_id: "m" });
  await s.flush();
  assert.equal(s.pending(), 2);
  const again = make();
  again.setUser("ann");
  assert.equal(again.all("machines")[0].name, "Kroger");
  remote.online = true;
  await again.flush();
  assert.deepEqual(calls, [["machines", "m"], ["tickets", "t"]]);
  assert.equal(again.pending(), 0);
  assert.equal(again.all("tickets").length, 1);
});

test("sync: a lost reply does not make a second row", async () => {
  const { s, remote, db } = setup();
  remote.loseReply = true;
  s.put("tickets", { name: "x" });
  await s.flush();
  assert.equal(s.pending(), 1);
  await s.flush();
  assert.equal(db.tickets.size, 1);
  assert.equal(s.pending(), 0);
});

test("sync: a refused change is set aside, stays visible, and does not block later ones", async () => {
  const { s, remote, db } = setup();
  remote.reject = (t, rows) => (rows[0].id === "bad" ? Object.assign(new Error("duplicate"), { code: "23505" }) : null);
  s.put("tickets", { id: "bad" });
  s.put("tickets", { id: "good" });
  await s.flush();
  assert.ok(db.tickets.has("good"));
  assert.deepEqual([s.pending(), s.failed().length, s.failed()[0].message], [0, 1, "duplicate"]);
  await s.pull();
  assert.equal(s.all("tickets").length, 2);
  remote.reject = () => null;
  s.retryFailed();
  await s.flush();
  assert.equal(s.failed().length, 0);
  assert.ok(db.tickets.has("bad"));
});

test("sync: editing or deleting a refused row replaces the refused change", async () => {
  const { s, remote } = setup();
  remote.reject = () => new Error("no");
  s.put("tickets", { id: "a" });
  s.put("tickets", { id: "b" });
  await s.flush();
  remote.reject = () => null;
  s.put("tickets", { id: "a", name: "fixed" });
  s.remove("tickets", "b");
  await s.flush();
  assert.equal(s.failed().length, 0);
  assert.deepEqual(s.all("tickets").map((t) => t.name), ["fixed"]);
});

test("sync: another person on the same phone sees and sends nothing of the first's", async () => {
  const { s, remote, calls } = setup();
  remote.online = false;
  s.put("tickets", { id: "t" });
  s.setUser("bob");
  remote.online = true;
  assert.equal(s.all("tickets").length, 0);
  await s.flush();
  assert.deepEqual(calls, []);
  s.setUser("ann");
  assert.equal(s.pending(), 1);
  assert.equal(s.all("tickets")[0].owner, "ann");
});

test("sync: switching person part way through a send stops it", async () => {
  const { s, calls } = setup();
  s.put("tickets", { id: "1" });
  s.put("tickets", { id: "2" });
  const f = s.flush();
  s.setUser("bob");
  await f;
  assert.ok(calls.length <= 1);
  s.setUser("ann");
  assert.ok(s.pending() >= 1);
});

test("sync: signed out, nothing can be saved", () => {
  const { s } = setup();
  s.setUser(null);
  assert.throws(() => s.put("tickets", {}), /sign in/i);
  assert.deepEqual(s.all("tickets"), []);
});

test("sync: refreshing keeps unsent edits and drops rows deleted elsewhere", async () => {
  const { s, remote, db } = setup();
  s.put("machines", { id: "m", name: "old" });
  s.put("machines", { id: "gone", name: "x" });
  await s.flush();
  db.machines.delete("gone");
  remote.reject = () => Object.assign(new Error("busy"), { retry: true });
  s.put("machines", { id: "m", name: "new" });
  await s.flush();
  await s.pull();
  assert.deepEqual(s.all("machines").map((m) => m.name), ["new"]);
});

test("sync: two sends at once send each change once", async () => {
  const { s, calls } = setup();
  s.put("tickets", { id: "t" });
  await Promise.all([s.flush(), s.flush(), s.pull()]);
  assert.equal(calls.length, 1);
});

test("sync: deleting a machine drops its scans and keeps its tickets", () => {
  const { s } = setup();
  s.put("machines", { id: "m" });
  s.put("scans", { id: "s", machine_id: "m" });
  s.put("scan_tiles", [{ id: "x", scan_id: "s" }, { id: "y", scan_id: "s" }]);
  s.put("tickets", { id: "t", machine_id: "m" });
  s.remove("machines", "m");
  assert.deepEqual([s.all("scans").length, s.all("scan_tiles").length, s.all("tickets")[0].machine_id], [0, 0, null]);
});

test("sync: a ticket for a machine deleted on another device is kept without the machine", async () => {
  const { s, remote, db } = setup();
  remote.reject = (t, rows) => (rows[0].machine_id ? Object.assign(new Error("fk"), { code: "23503" }) : null);
  s.put("tickets", { id: "t", machine_id: "gone" });
  await s.flush();
  assert.equal(db.tickets.get("t").machine_id, null);
  assert.equal(s.failed().length, 0);
});

test("sync: a full phone says so instead of losing the save quietly", () => {
  const { s, storage } = setup();
  storage.full = true;
  assert.throws(() => s.put("tickets", {}), /storage/i);
  assert.equal(s.all("tickets").length, 0);
});

test("sync: clear wipes this person's copy from the phone", async () => {
  const { s, mem } = setup();
  s.put("tickets", {});
  await s.flush();
  s.clear();
  assert.equal(s.all("tickets").length, 0);
  assert.ok(![...mem.values()].some((v) => v.includes("ann")));
});
