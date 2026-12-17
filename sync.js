// Keeps a copy of one person's log on the phone and sends changes when it can.
//
// `base` is the last copy received from the database. Changes wait in `queue` and are laid over it,
// so what the person sees is always base + refused changes + unsent changes. Rows carry ids made on
// the phone, so sending the same change twice still leaves one row.
//
// remote.upsert(table, rows), remote.remove(table, id) and remote.list(table) reject with
// { retry: true } when the change may go through later (no signal, signed out, database asleep).

export const TABLES = ["machines", "scans", "scan_tiles", "tickets"];
const empty = () => Object.fromEntries(TABLES.map((t) => [t, {}]));

/** Apply one change to a { table: { id: row } } copy, the way the database would. */
function apply(data, op) {
  if (op.kind === "upsert") {
    for (const r of op.rows) data[op.table][r.id] = { ...data[op.table][r.id], ...r };
    return;
  }
  delete data[op.table][op.id];
  if (op.table === "machines") {
    for (const s of Object.values(data.scans)) if (s.machine_id === op.id) apply(data, { kind: "remove", table: "scans", id: s.id });
    for (const t of Object.values(data.tickets)) if (t.machine_id === op.id) data.tickets[t.id] = { ...t, machine_id: null };
  }
  if (op.table === "scans")
    for (const x of Object.values(data.scan_tiles)) if (x.scan_id === op.id) delete data.scan_tiles[x.id];
}

export function createSync({ storage, remote, now = () => new Date().toISOString(), uuid = () => crypto.randomUUID(), onChange = () => {} }) {
  let user = null;
  const bases = new Map(); // also in memory, so a full phone can still show what was downloaded
  let chain = Promise.resolve();
  const exclusive = (fn) => (chain = chain.then(fn, fn));

  const key = (u, part) => `log:${u}:${part}`;
  const read = (u, part) => { try { return JSON.parse(storage.getItem(key(u, part))) || []; } catch { return []; } };
  function write(u, part, v) {
    try { storage.setItem(key(u, part), JSON.stringify(v)); }
    catch { throw new Error("This phone's storage is full, so that was not saved."); }
  }
  function base(u) {
    if (!bases.has(u)) {
      let b = null;
      try { b = JSON.parse(storage.getItem(key(u, "base"))); } catch {}
      bases.set(u, { ...empty(), ...b });
    }
    return bases.get(u);
  }
  function saveBase(u) { try { storage.setItem(key(u, "base"), JSON.stringify(bases.get(u))); } catch {} }

  const ids = (op) => (op.kind === "upsert" ? op.rows.map((r) => r.id) : [op.id]);
  function enqueue(op) {
    if (!user) throw new Error("Sign in to save this.");
    write(user, "queue", [...read(user, "queue"), op]);
    // A newer change to the same row makes an earlier refused one pointless.
    const failed = read(user, "failed");
    const left = failed.filter((f) => f.op.table !== op.table || !ids(f.op).some((id) => ids(op).includes(id)));
    if (left.length !== failed.length) write(user, "failed", left);
    onChange();
  }

  async function send(op) {
    if (op.kind === "remove") return remote.remove(op.table, op.id);
    try { return await remote.upsert(op.table, op.rows); }
    catch (e) {
      // The machine was deleted on another device: keep the ticket without it.
      if (e.code !== "23503" || op.table !== "tickets") throw e;
      op.rows = op.rows.map((r) => ({ ...r, machine_id: null }));
      return remote.upsert(op.table, op.rows);
    }
  }

  async function flushNow() {
    const u = user;
    while (u && user === u) {
      const op = read(u, "queue")[0];
      if (!op) break;
      try {
        await send(op);
        apply(base(u), op);
        saveBase(u);
      } catch (e) {
        if (e.retry) break;
        write(u, "failed", [...read(u, "failed"), { op, message: e.message }]);
      }
      write(u, "queue", read(u, "queue").filter((q) => q.opId !== op.opId));
      onChange();
    }
  }

  return {
    setUser(id) { user = id || null; },
    put(table, row) {
      const rows = (Array.isArray(row) ? row : [row]).map((r) => ({ ...r, id: r.id || uuid(), owner: user, updated_at: now() }));
      enqueue({ opId: uuid(), kind: "upsert", table, rows });
      return Array.isArray(row) ? rows : rows[0];
    },
    remove(table, id) { enqueue({ opId: uuid(), kind: "remove", table, id }); },
    all(table) {
      if (!user) return [];
      const data = structuredClone(base(user));
      for (const f of read(user, "failed")) apply(data, f.op);
      for (const op of read(user, "queue")) apply(data, op);
      return Object.values(data[table]);
    },
    pending: () => (user ? read(user, "queue").length : 0),
    failed: () => (user ? read(user, "failed") : []),
    retryFailed() {
      if (!user) return;
      write(user, "queue", [...read(user, "failed").map((f) => f.op), ...read(user, "queue")]);
      write(user, "failed", []);
      onChange();
    },
    flush: () => exclusive(flushNow),
    /** Send what is waiting, then replace the copy with what the database has. Returns false if it could not. */
    pull: () => exclusive(async () => {
      await flushNow();
      const u = user;
      if (!u) return false;
      try {
        const fresh = empty();
        for (const t of TABLES) for (const r of await remote.list(t)) fresh[t][r.id] = r;
        if (user !== u) return false;
        bases.set(u, fresh);
        saveBase(u);
        onChange();
        return true;
      } catch { return false; }
    }),
    clear() {
      if (!user) return;
      for (const part of ["base", "queue", "failed"]) storage.removeItem(key(user, part));
      bases.delete(user);
    },
  };
}
