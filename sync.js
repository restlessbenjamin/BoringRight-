// Keeps a copy of one person's log on the phone and sends changes when it can.
//
// `base` is the last copy received from the database. Changes wait in `queue` and are laid over it,
// so what the person sees is always base + waiting changes. Rows carry ids made on the phone, so sending
// the same change twice still leaves one row. A change the database refuses stays in the queue, marked,
// and is passed over until the person fixes, retries or discards it.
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
  let wiped = 0; // goes up on every clear, so a reply that arrives afterwards is not written back
  const refusedHere = new Map(); // opId -> message, in case a full phone cannot record the mark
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

  const refusal = (op) => op.refused ?? refusedHere.get(op.opId);
  const ids = (op) => (op.kind === "upsert" ? op.rows.map((r) => r.id) : [op.id]);

  /** Add changes in one write, so they are all kept or none. */
  function enqueue(ops) {
    if (!user) throw new Error("Sign in to save this.");
    const changed = (table, id) => ops.some((o) => o.table === table && ids(o).includes(id));
    // A newer change to the same row makes its part of an earlier refused one pointless.
    const queue = read(user, "queue").flatMap((q) => {
      if (refusal(q) == null) return [q];
      if (q.kind === "remove") return changed(q.table, q.id) ? [] : [q];
      const rows = q.rows.filter((r) => !changed(q.table, r.id));
      return rows.length ? [{ ...q, rows }] : [];
    });
    write(user, "queue", [...queue, ...ops]);
    onChange();
  }

  function stamp(table, row) {
    const old = row.id && all(table).find((r) => r.id === row.id);
    const t = now(), before = Date.parse(old?.updated_at);
    // The database ignores changes older than the row, so a slow clock must not make this one look old.
    const updated_at = before >= Date.parse(t) ? new Date(before + 1).toISOString() : t;
    return { ...row, id: row.id || uuid(), owner: user, updated_at };
  }
  const upsert = (table, rows) => ({ opId: uuid(), kind: "upsert", table, rows: rows.map((r) => stamp(table, r)) });
  /** The row as it stands, when saving `row` would change nothing in it. */
  function unchanged(table, row) {
    const old = row.id && all(table).find((r) => r.id === row.id);
    const same = (k) => k === "updated_at" || k === "owner" || JSON.stringify(row[k] ?? null) === JSON.stringify(old[k] ?? null);
    return old && Object.keys(row).every(same) ? old : null;
  }

  function all(table) {
    if (!user) return [];
    const data = structuredClone(base(user));
    for (const op of read(user, "queue")) apply(data, op);
    return Object.values(data[table]);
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
    const u = user, era = wiped;
    while (u && user === u) {
      const op = read(u, "queue").find((q) => refusal(q) == null);
      if (!op) break;
      let error = null;
      try { await send(op); } catch (e) { error = e; }
      if (wiped !== era || error?.retry) break;
      if (error) {
        refusedHere.set(op.opId, error.message);
        try { write(u, "queue", read(u, "queue").map((q) => (q.opId === op.opId ? { ...q, refused: error.message } : q))); } catch {}
      } else {
        apply(base(u), op);
        saveBase(u);
        write(u, "queue", read(u, "queue").filter((q) => q.opId !== op.opId));
      }
      onChange();
    }
  }

  return {
    setUser(id) { user = id || null; },
    put(table, row) {
      if (!user) throw new Error("Sign in to save this.");
      // Saving with nothing changed is not a change to send.
      const list = Array.isArray(row) ? row : [row];
      const olds = list.map((r) => unchanged(table, r));
      const op = upsert(table, list.filter((_, i) => !olds[i]));
      if (op.rows.length) enqueue([op]);
      let n = 0;
      const out = olds.map((o) => o || op.rows[n++]);
      return Array.isArray(row) ? out : out[0];
    },
    /** Save [table, row or rows] pairs together: all are kept or none. */
    putAll(changes) { enqueue(changes.map(([table, row]) => upsert(table, Array.isArray(row) ? row : [row]))); },
    remove(table, id) { enqueue([{ opId: uuid(), kind: "remove", table, id }]); },
    all,
    pending: () => (user ? read(user, "queue").filter((q) => refusal(q) == null).length : 0),
    failed: () => (user ? read(user, "queue").filter((q) => refusal(q) != null).map((op) => ({ op, message: refusal(op) })) : []),
    retryFailed() {
      if (!user) return;
      write(user, "queue", read(user, "queue").map(({ refused, ...op }) => op));
      refusedHere.clear();
      onChange();
    },
    discardFailed() {
      if (!user) return;
      write(user, "queue", read(user, "queue").filter((q) => refusal(q) == null));
      onChange();
    },
    flush: () => exclusive(flushNow),
    /** Send what is waiting, then replace the copy with what the database has. Returns false if it could not. */
    pull: () => exclusive(async () => {
      await flushNow();
      const u = user, era = wiped;
      if (!u) return false;
      try {
        const fresh = empty();
        for (const t of TABLES) for (const r of await remote.list(t)) fresh[t][r.id] = r;
        if (user !== u || wiped !== era) return false;
        bases.set(u, fresh);
        saveBase(u);
        onChange();
        return true;
      } catch { return false; }
    }),
    clear() {
      if (!user) return;
      wiped++;
      for (const part of ["base", "queue"]) storage.removeItem(key(user, part));
      bases.delete(user);
    },
  };
}
