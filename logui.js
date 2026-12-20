// Screens for machines, tickets and totals. Draws into one element and keeps its own state.
import { visitDiff, totals, groupTotals, monthKey, toCsv, sortByDistance } from "./log.js?v=1";
import { createSync } from "./sync.js?v=2";
import { remote, auth } from "./cloud.js?v=1";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const cash = (n) => (n < 0 ? "-" : "") + "$" + Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 });
const day = (iso) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: new Date(iso).getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
const forInput = (d) => new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const price = (t) => (t.price == null ? "" : ` <span class="price">${cash(Number(t.price))}</span>`);
const newest = (xs, k) => [...xs].sort((a, b) => Date.parse(b[k]) - Date.parse(a[k]));
const GOT_IT = "Got it. This spot is saved with the machine.";
const keyOf = (g) => String(g.game_num ?? "name:" + g.name);

/**
 * app: { el, store, show(view), games() -> Map, visit() -> { tiles, photos, failed, at }, clearVisit(), busy(), snapshot(num), storage }
 */
export function createLog(app) {
  const { el, store } = app;
  let me = store.get("logUser", null);
  let online = false;   // has the login been confirmed since the page opened?
  let view = { name: "home" };
  let here = null;      // the phone's position, only after the person taps for it
  let spot = null;      // position to save with the machine being added or edited
  let qty = new Map();  // log form: key -> { game, n }
  let note = "";

  const sync = createSync({ storage: app.storage, remote, onChange: () => softRender() });
  sync.setUser(me?.id);

  const byId = (table, id) => sync.all(table).find((r) => r.id === id);
  const send = () => sync.flush().catch((e) => say(e.message));
  const typing = () => el.contains(document.activeElement) && /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName);

  function say(msg) {
    note = msg;
    const n = el.querySelector("#logNote");
    if (n) n.textContent = msg;
  }
  function go(name, more = {}) {
    view = { name, ...more };
    note = "";
    render();
    scrollTo(0, 0);
  }

  // Sending in the background must never wipe a half-filled form.
  function softRender() {
    const bar = el.querySelector("#logBar");
    if (!bar) return;
    bar.innerHTML = syncBar();
    if (["home", "machine"].includes(view.name) && !typing()) render();
  }

  function syncBar() {
    if (!me) return "";
    const bad = sync.failed(), bits = [];
    if (sync.pending()) bits.push(`<span class="flag">${plural(sync.pending(), "change")} not saved online yet</span>`);
    if (!online && sync.pending()) bits.push(`<button class="ghost" data-do="signin">Sign in again</button>`);
    if (bad.length) bits.push(`<span class="flag">${plural(bad.length, "change")} refused: ${esc(bad[0].message)}</span> <button class="ghost" data-do="retry">Try again</button><button class="ghost" data-do="discard">Discard</button>`);
    return bits.join(" ");
  }

  // ---------- pieces ----------
  const field = (label, input) => `<label class="field"><span>${label}</span>${input}</label>`;
  const check = (id, on, label) => `<label class="check"><input id="${id}" type="checkbox" ${on ? "checked" : ""}> ${label}</label>`;
  const machineLabel = (m) => `${esc(m.name)}${m.note ? ` (${esc(m.note)})` : ""}${m.miles != null ? ` · ${m.miles.toFixed(1)} mi` : ""}`;
  const machineOptions = (machines, picked) => machines.map((m) => `<option value="${m.id}" ${m.id === picked ? "selected" : ""}>${machineLabel(m)}</option>`).join("");
  const head = (title, back = true) => `<div class="row" style="justify-content:space-between;margin-top:8px"><h2 style="margin:0">${title}</h2>${back ? `<button class="ghost" data-do="home">Back to my log</button>` : ""}</div>`;
  const netWord = (t) => (t.net < 0 ? `down ${cash(-t.net)}` : t.net > 0 ? `up ${cash(t.net)}` : "even");
  const sums = (t) => `spent ${cash(t.spent)} · won ${cash(t.won)} · ${netWord(t)}${t.waiting ? ` · ${t.waiting} waiting (${cash(t.waitingSpent)})` : ""}`;
  const outcome = (t) => (t.result === "lost" ? "lost" : [Number(t.won_amount) ? `won ${cash(Number(t.won_amount))}` : "", t.won_free_ticket ? "won a free ticket" : ""].filter(Boolean).join(" and "));

  function history(machineId) {
    const scans = newest(sync.all("scans").filter((s) => s.machine_id === machineId), "scanned_at");
    const ids = new Set(scans.map((s) => s.id));
    return { scans, tiles: sync.all("scan_tiles").filter((t) => ids.has(t.scan_id)) };
  }

  function diffLines({ scans, tiles }) {
    const d = visitDiff(scans, tiles);
    const line = (word, xs) => (xs.length ? `<div class="stat"><b>${word}:</b> ${xs.map((x) => esc(x.name) + price(x)).join(", ")}</div>` : "");
    const quiet = scans.length > 1 ? "No changes since the scan before." : scans.length ? "First scan. Changes show after the next one." : "Not scanned yet.";
    return line("New", d.fresh) + line("Gone", d.gone) + line("Not seen in the last, partial scan", d.notSeen) || `<div class="sub">${quiet}</div>`;
  }

  /** One entry per game on the latest scan, buyable ones first. */
  function latestGames(machineId) {
    const { scans, tiles } = history(machineId);
    const out = new Map();
    for (const t of tiles.filter((x) => x.scan_id === scans[0]?.id)) {
      const old = out.get(keyOf(t));
      if (!old || (t.status === "available" && old.status !== "available")) out.set(keyOf(t), t);
    }
    return [...out.values()].sort((a, b) => (a.status !== "available") - (b.status !== "available") || a.price - b.price || a.name.localeCompare(b.name));
  }

  function machineFields(m) {
    return `${field("Name", `<input id="m-name" type="text" placeholder="Kroger, Main St" value="${esc(m.name)}">`)}
      ${field("Note (optional)", `<input id="m-note" type="text" placeholder="Left of the entrance" value="${esc(m.note)}">`)}
      ${field("Address (optional)", `<input id="m-address" type="text" value="${esc(m.address)}">`)}
      <div class="row" style="margin-top:8px"><button data-do="locate">I'm at the machine: use my location</button></div>
      <div class="sub" id="spot">${spot ? GOT_IT : m.lat != null ? "Location saved." : ""}</div>`;
  }

  function waitingCard(t, names) {
    return `<div class="card"><div class="top"><span class="name">${esc(t.name)}</span>${price(t)}</div>
      <div class="sub">${day(t.bought_at)}${names.has(t.machine_id) ? ` · ${esc(names.get(t.machine_id))}` : ""}${t.was_free ? " · free ticket" : ""}</div>
      <div class="row" style="margin-top:8px"><button data-do="lost" data-id="${t.id}">Lost</button>
        <input class="amount" id="won-${t.id}" type="text" inputmode="decimal" placeholder="$ won" aria-label="Amount won on ${esc(t.name)}"><button data-do="won" data-id="${t.id}">Won</button>
        <button data-do="wonfree" data-id="${t.id}">Won a free ticket</button><button class="ghost" data-do="ticket" data-id="${t.id}">Edit</button></div></div>`;
  }

  function totalsTable(title, rows) {
    return `<details><summary>${title}</summary><table><tr><th></th><th>Spent</th><th>Won</th><th>Net</th></tr>${rows
      .map((r) => `<tr><td>${esc(r.label)}</td><td>${cash(r.spent)}</td><td>${cash(r.won)}</td><td>${cash(r.net)}</td></tr>`).join("")}</table></details>`;
  }

  // ---------- screens ----------
  const screens = {
    signin() {
      return `${head("Sign in", !!me)}<div class="panel"><p class="hint">Your machines, tickets and winnings are private to your login. The rest of the app works without one.</p>
        ${field("Email", `<input id="email" type="email" autocomplete="username" value="${esc(me?.email)}">`)}
        ${field("Password", `<input id="password" type="password" autocomplete="current-password">`)}
        <div class="row" style="margin-top:12px"><button class="primary" data-do="dosignin">Sign in</button><button data-do="dosignup">Create account</button></div></div>`;
    },

    home() {
      const tickets = sync.all("tickets"), machines = sortByDistance(sync.all("machines"), here);
      const names = new Map(machines.map((m) => [m.id, m.name + (m.note ? ` (${m.note})` : "")]));
      const waiting = newest(tickets.filter((t) => t.result === "waiting"), "bought_at");
      const done = newest(tickets.filter((t) => t.result !== "waiting"), "bought_at");
      const bySpend = (fn, label) => groupTotals(tickets, fn).sort((a, b) => b.spent - a.spent).map((g) => ({ ...g, label: label(g.key) }));
      const months = groupTotals(tickets, monthKey).sort((a, b) => b.key.localeCompare(a.key))
        .map((g) => ({ ...g, label: new Date(g.key + "-15T12:00").toLocaleDateString("en-US", { month: "short", year: "numeric" }) }));
      const overall = sums(totals(tickets));
      const scans = sync.all("scans");
      const lastScan = (id) => newest(scans.filter((s) => s.machine_id === id), "scanned_at")[0];
      const machineCard = (m) => `<button class="card machine" data-do="machine" data-id="${m.id}"><span class="top"><span class="name">${esc(m.name)}</span>${m.miles != null ? `<span class="price">${m.miles.toFixed(1)} mi</span>` : ""}</span>
        <span class="sub">${m.note ? esc(m.note) + " · " : ""}${lastScan(m.id) ? `last scan ${day(lastScan(m.id).scanned_at)}` : "not scanned yet"}</span></button>`;
      const doneCard = (t) => `<button class="card machine" data-do="ticket" data-id="${t.id}"><span class="top"><span class="name">${esc(t.name)}</span>${price(t)}</span><span class="sub">${day(t.bought_at)} · ${outcome(t)}</span></button>`;
      return `${head("My log", false)}
        <div class="row" style="margin-top:8px"><button class="primary" data-do="log">Log tickets</button><button data-do="newmachine">Add a machine</button></div>
        ${waiting.length ? `<h2>Waiting on a result (${waiting.length})</h2>${waiting.map((t) => waitingCard(t, names)).join("")}` : ""}
        <h2>Totals</h2><div class="card"><div class="stat">${tickets.length ? overall[0].toUpperCase() + overall.slice(1) : "No tickets logged yet."}</div>
          ${tickets.length ? totalsTable("By month", months) + totalsTable("By game", bySpend((t) => t.name, (k) => k)) + totalsTable("By machine", bySpend((t) => t.machine_id || "", (k) => names.get(k) || "No machine")) : ""}</div>
        <h2>Machines</h2>${machines.some((m) => m.lat != null) ? `<button class="ghost" data-do="nearest">Sort by nearest</button>` : ""}
        ${machines.map(machineCard).join("") || `<div class="sub">Scan a machine on the Odds screen, then tap "Save to a machine".</div>`}
        ${done.length ? `<details><summary>Past tickets (${done.length})</summary>${done.slice(0, 200).map(doneCard).join("")}${done.length > 200 ? `<div class="sub">Showing the latest 200. The export has them all.</div>` : ""}</details>` : ""}
        <div class="row" style="margin-top:22px"><button data-do="export">Export spreadsheets</button><button class="ghost" data-do="signout">Sign out</button></div>
        <div class="sub">Signed in as ${esc(me.email)}</div>`;
    },

    machine() {
      const m = byId("machines", view.id);
      if (!m) return screens.home();
      const h = history(m.id);
      const tickets = sync.all("tickets").filter((t) => t.machine_id === m.id);
      const status = { available: "", sold_out: "sold out", error: "error" };
      const scanCard = (s) => {
        const tiles = h.tiles.filter((t) => t.scan_id === s.id);
        return `<details class="card"><summary>${day(s.scanned_at)} · ${plural(tiles.length, "tile")}${s.whole_screen ? "" : " · partial"}</summary>
          <table>${tiles.map((t) => `<tr><td>${esc(t.name)}${price(t)}</td><td>${status[t.status]}</td><td>${t.tickets_left != null ? `${t.tickets_left} left` : ""}</td></tr>`).join("")}</table>
          <button class="ghost" data-do="delscan" data-id="${s.id}">Delete this scan</button></details>`;
      };
      return `${head(esc(m.name))}<div class="sub">${[m.note, m.address, h.scans[0] && `last scan ${day(h.scans[0].scanned_at)}`].filter(Boolean).map(esc).join(" · ")}</div>
        <div class="card">${diffLines(h)}<div class="sub" style="margin-top:6px">${tickets.length ? `You here: ${sums(totals(tickets))}` : "No tickets from here yet."}</div></div>
        <div class="row" style="margin-top:12px"><button data-do="scan">Scan machine</button><button class="primary" data-do="log" data-id="${m.id}">Log tickets</button><button class="ghost" data-do="editmachine" data-id="${m.id}">Edit</button></div>
        <h2>Scans</h2>${h.scans.map(scanCard).join("") || `<div class="sub">None yet.</div>`}`;
    },

    save() {
      const v = app.visit(), machines = sortByDistance(sync.all("machines"), here);
      const picked = machines.find((m) => m.id === view.machine)?.id || machines[0]?.id || "new";
      return `${head("Save this scan")}<div class="panel"><div class="sub">${plural(v.tiles.length, "tile")} from ${plural(v.photos, "photo")}</div>
        ${field("Machine", `<select id="pick-machine">${machineOptions(machines, picked)}<option value="new" ${picked === "new" ? "selected" : ""}>New machine…</option></select>`)}
        ${machines.some((m) => m.lat != null) ? `<button class="ghost" data-do="nearest">Put the nearest first</button>` : ""}
        <div id="new-machine" ${picked === "new" ? "" : "hidden"}>${machineFields({})}</div>
        ${check("whole", !v.failed, "I got the whole screen")}
        ${field("Photo taken", `<input id="scan-when" type="datetime-local" value="${forInput(new Date(v.at || Date.now()))}">`)}
        <div class="sub">Untick this if some tickets were out of the photos, so they are not marked as gone.</div>
        <div class="row" style="margin-top:12px"><button class="primary" data-do="savevisit">Save</button></div></div>`;
    },

    editmachine() {
      const m = view.id ? byId("machines", view.id) : {};
      if (!m) return screens.home();
      return `${head(view.id ? "Edit machine" : "Add a machine")}<div class="panel">${machineFields(m)}
        <div class="row" style="margin-top:12px"><button class="primary" data-do="savemachine">Save</button>${view.id ? `<button class="ghost" data-do="delmachine">Delete machine</button>` : ""}</div></div>`;
    },

    log() {
      const rows = (view.id ? latestGames(view.id) : []).map((t) => ({ game_num: t.game_num, name: t.name, price: t.price, off: t.status !== "available" }));
      for (const { game } of qty.values()) if (!rows.some((r) => keyOf(r) === keyOf(game))) rows.unshift(game);
      view.rows = new Map(rows.map((r) => [keyOf(r), r]));
      const n = [...qty.values()].reduce((s, q) => s + q.n, 0);
      const step = (r) => `<div class="step"><span class="name">${esc(r.name)}${price(r)}${r.off ? ` <small class="flag">can't buy at last scan</small>` : ""}</span>
        <button data-do="less" data-key="${esc(keyOf(r))}" aria-label="One fewer ${esc(r.name)}">−</button><b>${qty.get(keyOf(r))?.n || 0}</b><button data-do="more" data-key="${esc(keyOf(r))}" aria-label="One more ${esc(r.name)}">+</button></div>`;
      return `${head("Log tickets")}<div class="panel">
        ${field("Machine", `<select id="log-machine"><option value="">No machine</option>${machineOptions(sortByDistance(sync.all("machines"), here), view.id)}</select>`)}
        ${field("Bought", `<input id="log-when" type="datetime-local" value="${view.when || forInput(new Date())}">`)}
        ${check("log-free", view.free, "Free tickets, claimed from an earlier win ($0)")}</div>
        <div class="panel"><input id="log-search" type="search" placeholder="Find another game by name or number" autocomplete="off" aria-label="Find a game"><div class="suggest" id="log-suggest" hidden></div></div>
        ${rows.map(step).join("") || `<div class="sub" style="margin-top:12px">Pick a scanned machine, or find the game above.</div>`}
        <div class="row savebar"><button class="primary" data-do="savetickets" ${n ? "" : "disabled"}>Save ${plural(n, "ticket")}</button></div>`;
    },

    ticket() {
      const t = byId("tickets", view.id);
      if (!t) return screens.home();
      const results = [["waiting", "Waiting"], ["lost", "Lost"], ["won", "Won"]];
      return `${head(esc(t.name))}<div class="panel">
        ${field("Machine", `<select id="t-machine"><option value="">No machine</option>${machineOptions(sortByDistance(sync.all("machines"), here), t.machine_id)}</select>`)}
        ${field("Bought", `<input id="t-when" type="datetime-local" value="${forInput(new Date(t.bought_at))}">`)}
        ${field("Printed price", `<input id="t-price" type="text" inputmode="decimal" value="${Number(t.price)}">`)}
        ${check("t-wasfree", t.was_free, "This was a free ticket")}
        ${field("Pack number", `<input id="t-pack" type="text" value="${esc(t.pack)}">`)}
        ${field("Ticket number", `<input id="t-no" type="text" value="${esc(t.ticket_no)}">`)}
        ${field("Result", `<select id="t-result">${results.map(([k, l]) => `<option value="${k}" ${t.result === k ? "selected" : ""}>${l}</option>`).join("")}</select>`)}
        ${field("Amount won", `<input id="t-won" type="text" inputmode="decimal" value="${Number(t.won_amount) || ""}">`)}
        ${check("t-wonfree", t.won_free_ticket, "Won a free ticket")}
        <div class="row" style="margin-top:12px"><button class="primary" data-do="saveticket">Save</button><button class="ghost" data-do="delticket">Delete ticket</button></div></div>`;
    },
  };

  // ---------- reading forms ----------
  const val = (id) => el.querySelector("#" + CSS.escape(id))?.value.trim() ?? "";
  const ticked = (id) => !!el.querySelector("#" + id)?.checked;

  function amount(text, what) {
    const s = text.replace(/[$,\s]/g, "");
    if (!/^\d{1,8}(\.\d{1,2})?$/.test(s)) throw new Error(`Enter ${what} as a number, like 5 or 12.50.`);
    return Number(s);
  }
  function when(id) {
    const d = new Date(val(id));
    if (isNaN(d) || d.getFullYear() < 2000 || d > Date.now() + 864e5) throw new Error("Check the date and time it was bought.");
    return d.toISOString();
  }
  function readMachine(old = {}) {
    if (!val("m-name")) throw new Error("Give the machine a name, such as the store and street.");
    return {
      ...old, name: val("m-name"), note: val("m-note") || null, address: val("m-address") || null,
      lat: spot?.lat ?? old.lat ?? null, lng: spot?.lng ?? old.lng ?? null, created_at: old.created_at || new Date().toISOString(),
    };
  }
  const position = () => new Promise((ok, no) => {
    if (!navigator.geolocation) return no(new Error("This browser cannot share a location. Type the address instead."));
    navigator.geolocation.getCurrentPosition(
      (p) => ok({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => no(new Error("No location received. Type the address instead, or leave it blank.")),
      { enableHighAccuracy: true, timeout: 15000 });
  });
  function keepLogForm() {
    view.id = val("log-machine") || null;
    view.when = val("log-when");
    view.free = ticked("log-free");
  }
  function changeQty(game, by) {
    const k = keyOf(game), n = (qty.get(k)?.n || 0) + by;
    keepLogForm();
    if (n > 0) qty.set(k, { game, n }); else qty.delete(k);
    render();
  }
  function setResult(id, more) {
    sync.put("tickets", { ...byId("tickets", id), won_amount: 0, won_free_ticket: false, result_at: new Date().toISOString(), ...more });
    render();
    send();
  }

  async function signedIn(p) {
    const then = view.then || "home";
    if (me && me.id !== p.id) { qty.clear(); here = null; }
    me = p;
    online = true;
    store.set("logUser", me);
    sync.setUser(me.id);
    go(then);
    if (!(await sync.pull())) say("Could not download your log just now. It will try again next time.");
    else if (then === "save" && !typing()) render({ repick: true }); // now the machine list is here
  }

  const ask = (what) => confirm(`${what} This cannot be undone.`);

  const actions = {
    home: () => go("home"),
    signin: () => go("signin", { then: "home" }),
    async dosignin() {
      say("Signing in…");
      await signedIn(await auth.signIn(val("email"), val("password")));
    },
    async dosignup() {
      if (val("password").length < 8) throw new Error("Use a password of at least 8 characters.");
      say("Creating your account…");
      const p = await auth.signUp(val("email"), val("password"));
      if (p) await signedIn(p);
      else say("Check your email for a confirmation link, then come back here and sign in.");
    },
    async signout() {
      const left = sync.pending() + sync.failed().length;
      if (left && !confirm(`${plural(left, "change")} never reached the database and will be lost. Sign out anyway?`)) return;
      sync.clear();
      sync.setUser(null);
      me = null; online = false; here = null; qty.clear();
      store.del("logUser");
      go("signin");
      await auth.signOut();
    },
    retry() { sync.retryFailed(); send(); },
    discard() { if (ask("Throw away the refused changes?")) sync.discardFailed(); },

    machine: (b) => go("machine", { id: b.dataset.id }),
    newmachine() { spot = null; go("editmachine"); },
    editmachine(b) { spot = null; go("editmachine", { id: b.dataset.id }); },
    scan() { store.set("scanFor", view.id); app.show("odds"); },
    async locate() {
      const tell = (msg) => { const s = el.querySelector("#spot"); if (s) s.textContent = msg; };
      tell("Finding you…");
      try { spot = await position(); tell(GOT_IT); } catch (e) { tell(e.message); }
    },
    async nearest() { here = await position(); view.machine = null; render({ repick: true }); },
    savemachine() {
      const m = sync.put("machines", readMachine(view.id ? byId("machines", view.id) : {}));
      go("machine", { id: m.id });
      send();
    },
    delmachine() {
      if (!ask("Delete this machine and its scans? Tickets you bought here are kept.")) return;
      sync.remove("machines", view.id);
      go("home");
      send();
    },
    delscan(b) {
      if (!ask("Delete this scan?")) return;
      sync.remove("scans", b.dataset.id);
      render();
      send();
    },
    savevisit() {
      if (app.busy()) throw new Error("Still reading photos. Save once they are done.");
      const v = app.visit();
      if (!v.tiles.length) throw new Error("There is nothing to save yet. Scan a machine first.");
      const picked = val("pick-machine");
      const when = new Date(val("scan-when") || v.at || Date.now());
      if (isNaN(when)) throw new Error("Enter when the photo was taken.");
      if (when > Date.now() + 60000) throw new Error("The photo date cannot be in the future.");
      const machine_id = picked === "new" ? crypto.randomUUID() : picked, scan_id = crypto.randomUUID();
      sync.putAll([
        ...(picked === "new" ? [["machines", { ...readMachine(), id: machine_id }]] : []),
        ["scans", { id: scan_id, machine_id, scanned_at: when.toISOString(), whole_screen: ticked("whole"), photo_count: v.photos }],
        ["scan_tiles", v.tiles.map((t) => ({ ...t, scan_id }))],
      ]);
      app.clearVisit();
      store.del("scanFor");
      go("machine", { id: machine_id });
      send();
    },

    log(b) { qty.clear(); go("log", { id: b.dataset.id || null }); },
    more: (b) => changeQty(view.rows.get(b.dataset.key), 1),
    less: (b) => changeQty(view.rows.get(b.dataset.key), -1),
    addgame(b) { const g = app.games().get(+b.dataset.num); changeQty({ game_num: g.num, name: g.name, price: g.price }, 1); },
    savetickets() {
      const bought_at = when("log-when");
      keepLogForm();
      const ticket = (game) => ({
        machine_id: view.id, game_num: game.game_num ?? null, name: game.name, price: Number(game.price) || 0, was_free: view.free, bought_at,
        result: "waiting", won_amount: 0, won_free_ticket: false, game_snapshot: app.snapshot(game.game_num),
      });
      sync.put("tickets", [...qty.values()].flatMap(({ game, n }) => Array.from({ length: n }, () => ticket(game))));
      qty.clear();
      go("home");
      send();
    },

    lost: (b) => setResult(b.dataset.id, { result: "lost" }),
    wonfree: (b) => setResult(b.dataset.id, { result: "won", won_free_ticket: true }),
    won(b) {
      const won_amount = amount(val("won-" + b.dataset.id), "what it won");
      if (!won_amount) throw new Error("Enter what it won, or tap Lost.");
      setResult(b.dataset.id, { result: "won", won_amount });
    },
    ticket: (b) => go("ticket", { id: b.dataset.id }),
    saveticket() {
      const old = byId("tickets", view.id), result = val("t-result"), won = result === "won";
      const t = {
        ...old, machine_id: val("t-machine") || null, bought_at: when("t-when"), price: amount(val("t-price"), "the price"), was_free: ticked("t-wasfree"),
        pack: val("t-pack") || null, ticket_no: val("t-no") || null, result,
        won_amount: won && val("t-won") ? amount(val("t-won"), "what it won") : 0, won_free_ticket: won && ticked("t-wonfree"),
        result_at: result === "waiting" ? null : old.result === result ? old.result_at : new Date().toISOString(),
      };
      if (!won && (Number(val("t-won")) !== 0 || ticked("t-wonfree"))) throw new Error("This has a win entered. Set the result to Won, or clear the win.");
      if (won && !t.won_amount && !t.won_free_ticket) throw new Error("Enter what it won, or tick the free ticket box.");
      const same = (o) => o.id !== t.id && o.game_num === t.game_num && o.pack === t.pack && o.ticket_no === t.ticket_no;
      if (t.pack && t.ticket_no && sync.all("tickets").some(same)) throw new Error("That ticket is already in your log.");
      sync.put("tickets", t);
      go("home");
      send();
    },
    delticket() {
      if (!ask("Delete this ticket?")) return;
      sync.remove("tickets", view.id);
      go("home");
      send();
    },

    async export() {
      const machines = sync.all("machines"), names = new Map(machines.map((m) => [m.id, m.name + (m.note ? ` (${m.note})` : "")])), scans = new Map(sync.all("scans").map((s) => [s.id, s]));
      const tiles = sync.all("scan_tiles").map((t) => {
        const s = scans.get(t.scan_id) || {};
        return { ...t, scanned_at: s.scanned_at, whole_screen: s.whole_screen, photo_count: s.photo_count, machine: names.get(s.machine_id) };
      });
      const tickets = sync.all("tickets").map((t) => ({ ...t, machine: names.get(t.machine_id) }));
      const files = {
        machines: toCsv(machines, ["name", "note", "address", "lat", "lng", "created_at"]),
        scans: toCsv(newest(tiles, "scanned_at"), ["scanned_at", "machine", "whole_screen", "photo_count", "photo_index", "game_num", "name", "price", "status", "tickets_left", "source", "scan_id"]),
        tickets: toCsv(newest(tickets, "bought_at"), ["bought_at", "machine", "game_num", "name", "price", "was_free", "pack", "ticket_no", "result", "won_amount", "won_free_ticket", "result_at"]),
      };
      for (const [name, text] of Object.entries(files)) {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob(["﻿" + text], { type: "text/csv" }));
        a.download = `boringright-${name}.csv`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 10000);
        await new Promise((r) => setTimeout(r, 400)); // some phones drop downloads that start together
      }
    },
  };

  // Drawing the same screen again keeps whatever the person has typed, ticked or picked on it.
  let drawn = null;
  function render({ repick = false } = {}) {
    const kept = drawn === view ? [...el.querySelectorAll("input[id], select[id]")].filter((i) => i.type !== "search" && i.type !== "password") : [];
    // Let the machine choice move to the nearest, unless a new machine is being typed in.
    const skip = repick && !(val("pick-machine") === "new" && val("m-name")) ? "pick-machine" : null;
    draw();
    drawn = view;
    for (const i of kept) {
      const n = i.id !== skip && el.querySelector("#" + CSS.escape(i.id));
      if (!n) continue;
      if (i.type === "checkbox") n.checked = i.checked;
      else if (n.tagName !== "SELECT" || [...n.options].some((o) => o.value === i.value)) n.value = i.value;
    }
    const pick = el.querySelector("#pick-machine");
    if (pick) el.querySelector("#new-machine").hidden = pick.value !== "new";
  }

  function draw() {
    if (!me && view.name !== "signin") view = { name: "signin", then: view.name === "save" ? "save" : "home" };
    el.innerHTML = `<div id="logBar" class="sub">${syncBar()}</div>${screens[view.name]()}<div id="logNote" class="status err" role="status">${esc(note)}</div>`;
  }

  el.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-do]");
    if (!b) return;
    say("");
    try { await actions[b.dataset.do](b); } catch (err) { say(err.message || String(err)); }
  });
  el.addEventListener("change", (e) => {
    if (e.target.id === "pick-machine") el.querySelector("#new-machine").hidden = e.target.value !== "new";
    if (e.target.id === "log-machine") { keepLogForm(); render(); }
  });
  el.addEventListener("input", (e) => {
    if (e.target.id !== "log-search") return;
    const q = e.target.value.trim().toLowerCase(), box = el.querySelector("#log-suggest");
    const hits = q.length < 2 ? [] : [...app.games().values()].filter((g) => g.name.toLowerCase().includes(q) || String(g.num).includes(q)).slice(0, 6);
    box.hidden = !hits.length;
    box.innerHTML = hits.map((g) => `<button data-do="addgame" data-num="${g.num}">${esc(g.name)} · $${g.price} · #${g.num}</button>`).join("");
  });

  /** Check the login, send and refresh. Only reaches out for someone who has signed in on this phone. */
  async function connect() {
    if (!me) return;
    try {
      const p = await auth.current();
      online = !!p && p.id === me?.id;
      if (online) await sync.pull();
      softRender();
    } catch {} // no signal: the phone's copy still works
  }
  window.addEventListener("online", connect);
  // Someone signed in or out in another tab: start over rather than show the wrong person's log.
  window.addEventListener("storage", (e) => { if (e.key === "logUser" && store.get("logUser", null)?.id !== me?.id) location.reload(); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) connect(); });
  connect();

  return {
    open() { render(); },
    save() { spot = null; go("save", { machine: store.get("scanFor", null) }); },
  };
}
