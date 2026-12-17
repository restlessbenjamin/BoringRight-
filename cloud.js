// The only file that talks to the database. The key below is the public one: on its own it can read
// nothing, because the database only ever hands a signed-in person their own rows.
const PROJECT = "https://lijjcwhkuqwecikwdqfa.supabase.co";
const KEY = "sb_publishable_uAIzzUKx61fjxy_sXrJSdw_ssfLeJmN";
const LIB = "https://esm.sh/@supabase/supabase-js@2.120.1";
const PAGE = 1000;
// The prize table saved with each ticket is for later statistics, so the phone does not download it back.
const COLUMNS = { tickets: "id,owner,machine_id,game_num,name,price,was_free,bought_at,pack,ticket_no,result,won_amount,won_free_ticket,result_at,updated_at" };

let loading;
/** Loaded on first use, so the rest of the app never waits for it or breaks without it. */
function client() {
  loading ??= import(LIB).then((m) => m.createClient(PROJECT, KEY)).catch((e) => {
    loading = null;
    throw Object.assign(new Error("Could not reach the database. Check your connection."), { retry: true, cause: e });
  });
  return loading;
}

/** Problems that may clear up by themselves: no signal, login expired, too busy, database asleep. */
function fail({ error, status }) {
  const retry = !status || status === 401 || status === 408 || status === 429 || status >= 500;
  const message = error.code === "23505" ? "That ticket is already in your log." : error.message;
  throw Object.assign(new Error(message), { retry, code: error.code });
}

export const remote = {
  async upsert(table, rows) {
    const r = await (await client()).from(table).upsert(rows);
    if (r.error) fail(r);
  },
  async remove(table, id) {
    const r = await (await client()).from(table).delete().eq("id", id);
    if (r.error) fail(r);
  },
  async list(table) {
    const sb = await client(), out = [];
    for (let from = 0; ; from += PAGE) {
      const r = await sb.from(table).select(COLUMNS[table] || "*").order("id").range(from, from + PAGE - 1);
      if (r.error) fail(r);
      out.push(...r.data);
      if (r.data.length < PAGE) return out;
    }
  },
};

const person = (session) => (session?.user ? { id: session.user.id, email: session.user.email } : null);

export const auth = {
  async current() {
    return person((await (await client()).auth.getSession()).data.session);
  },
  async signIn(email, password) {
    const { data, error } = await (await client()).auth.signInWithPassword({ email, password });
    if (error) throw error;
    return person(data.session);
  },
  /** Returns null when the address has to be confirmed by email first. */
  async signUp(email, password) {
    const { data, error } = await (await client()).auth.signUp({ email, password, options: { emailRedirectTo: location.origin + location.pathname } });
    if (error) throw error;
    return person(data.session);
  },
  async signOut() {
    try { await (await client()).auth.signOut({ scope: "local" }); } catch {}
  },
};
