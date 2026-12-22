// The board file: load, migrate, save (under a lock, with an optimistic check beneath it), undo, watch.
// corral-board/bin/corral writes the same file by the same rules: change the lock, the format or the backups
// in both.
import { appHome, readTextFile, writeTextFile, exec, checking } from "herdr";

import { tidyUrl } from "./cache.js";
import { waitOf } from "./wait.js";

export const SCHEMA = 1;
export const DIR = () => `${appHome()}/corral`;
export const FILE = () => `${DIR()}/board.json`;
// The lock: a symlink whose target text is its owner's token, "<random>:<ms epoch>:<who>". Creating a symlink
// is atomic and carries its content, so there is never a lock without an owner.
export const LOCK = () => `${DIR()}/board.lock`;
const LOCK_WAIT = 3000;   // ms to wait for it before giving up
const LOCK_STALE = 15000; // ms after which its holder is taken for dead (it's held for milliseconds)
// Clearing a dead holder's lock takes a second lock, one at a time: see takeOver.
const GUARD = () => `${LOCK()}.takeover`;
// Every save copies the version it replaced here; oldBackups says which stay. Undo only reaches changes
// made since this window opened; anything older is undone by hand (or by an agent) from these.
export const BACKUPS = () => `${DIR()}/backups`;
const KEEP = 50;
const KEEP_DAYS = 30;
// What changed and who did it, a line each: see "the log" below.
const LOG = (old) => `${DIR()}/log${old ? ".1" : ""}.jsonl`;
const LOG_MAX = 512 * 1024; // put aside as log.1.jsonl past this, replacing the one before: two of them, 1 MiB
const LOG_LINE = 4000;      // bytes in one write, so lines written at the same moment never mix
const UNDO = 50; // undo steps kept in memory (this window only)

const DEFAULT_COLUMNS = [
  ["todo", "To do"], ["doing", "In progress"], ["others", "Waiting"], ["parked", "Parked"], ["done", "Done"],
].map(([id, name]) => ({ id, name }));

export const newId = (p) => `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// Which backups to drop: all but the newest KEEP and the first of each of the last KEEP_DAYS (UTC) days that have
// one. A day's first is the board as the days before left it, so an agent's burst of changes can't push that out.
export function oldBackups(files) {
  const names = files.filter((f) => /^board-.*\.json$/.test(f)).sort();
  const firsts = new Map();
  for (const f of names) { const day = f.slice(6, 16); if (!firsts.has(day)) firsts.set(day, f); }
  const keep = new Set([...names.slice(-KEEP), ...[...firsts.values()].slice(-KEEP_DAYS)]);
  return names.filter((f) => !keep.has(f));
}

export function emptyBoard() {
  return { schema: SCHEMA, columns: DEFAULT_COLUMNS.map((c) => ({ ...c })), tasks: [], archive: [], prefs: { confirmDone: true } };
}

// Each entry upgrades a board from schema n to n + 1.
const MIGRATIONS = {};

function migrate(b) {
  while (b.schema < SCHEMA) b = MIGRATIONS[b.schema](b);
  b.archive ??= [];
  return b;
}

// The lock is held by someone else, and stayed so for LOCK_WAIT.
class Busy extends Error {}

const newToken = () => `${newId("l").slice(2)}:${Date.now()}:board`;
// A token from the future (the clock was set back) or without a time is as dead as an old one.
const stale = (token) => !(Math.abs(Date.now() - Number(token.split(":")[1] || NaN)) < LOCK_STALE);

// How a task's rows went from `was` to `now`: `swap`, rows that changed their address in place (a resumed
// agent: the same conversation at another address), old address → new row; `gone`, whether any left.
function rowMoves(was, now) {
  const before = new Set(was.map((r) => r.address));
  const after = new Set(now.map((r) => r.address));
  const swap = new Map();
  let gone = false;
  was.forEach((r, i) => {
    if (after.has(r.address)) return;
    const x = now[i];
    if (x && !before.has(x.address) && r.session && r.session === x.session) swap.set(r.address, x);
    else gone = true;
  });
  return { swap, gone };
}

// The tasks whose agent rows alone differ between two boards, [{ id, was, now }], when that is another copy's
// bookkeeping: rows added (an agent rejoined), changed (sessions, links) or moved to a new address (resumed).
// Null when anything else differs, or a row left its task: only a person takes an agent off one.
function rowsOnly(a, b) {
  const rest = ({ tasks, ...x }) => JSON.stringify([x, tasks.map(({ agents, ...t }) => t)]);
  if (rest(a) !== rest(b)) return null;
  const ups = a.tasks.map((t, i) => ({ id: t.id, was: t.agents ?? [], now: b.tasks[i].agents ?? [] }))
    .filter((x) => JSON.stringify(x.was) !== JSON.stringify(x.now));
  return ups.some((x) => rowMoves(x.was, x.now).gone) ? null : ups;
}

// Applies such an update to another version of the same task's rows. Row by row, not the whole list: an older
// version from before an agent was launched must not gain that agent because its session was recorded later,
// or undoing the launch would leave it there.
function replayRows(rows, was, now) {
  const before = new Map(was.map((r) => [r.address, r]));
  const after = new Map(now.map((r) => [r.address, r]));
  const { swap } = rowMoves(was, now);
  const swapped = new Set([...swap.values()].map((r) => r.address));
  const out = rows.map((r) => {
    if (swap.has(r.address)) return swap.get(r.address);
    const x = after.get(r.address);
    return x && JSON.stringify(x) !== JSON.stringify(before.get(r.address)) ? x : r;
  });
  for (const r of now) if (!before.has(r.address) && !swapped.has(r.address) && !out.some((x) => x.address === r.address)) out.push(r);
  return out;
}

// What agents did (through the corral command) between two boards: [{ title, id, by }]. A task that merely
// came back from the archive with an old mark isn't one.
function agentChanges(before, after) {
  const old = new Map([...archived(before), ...before.tasks].map((t) => [t.id, t]));
  return after.tasks.filter((t) => t.by && JSON.stringify(t.by) !== JSON.stringify(old.get(t.id)?.by))
    .map((t) => ({ id: t.id, title: t.title, by: t.by }));
}

// A note box saves `mine`, opened on `base`, while the file now holds `cur`: what was added elsewhere
// meanwhile stays, after the person's own text.
export function mergeNotes(base, mine, cur) {
  if (cur === base) return mine;
  if (mine === base.trim()) return cur;
  let added;
  if (cur.startsWith(base) && (!base || base.endsWith("\n") || cur[base.length] === "\n")) added = cur.slice(base.length);
  else {
    // Not a plain addition at the end: keep every line the box didn't start with.
    const had = base.split("\n");
    added = cur.split("\n").filter((l) => { const i = had.indexOf(l); if (i >= 0) had.splice(i, 1); return i < 0; }).join("\n");
  }
  added = added.replace(/^\n+|\s+$/g, "");
  return !added ? mine : mine ? `${mine}\n${added}` : added;
}

// ---- what differs between two boards (as in bin/corral: change both) ----

const cleaned = (text) => String(text ?? "").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
const clipped = (text, n) => {
  const x = [...cleaned(text).split(/\s+/).filter(Boolean).join(" ")];
  return x.length <= n ? x.join("") : `${x.slice(0, n - 1).join("")}…`;
};
// The card's own links. Anything else an edit by hand put there stays in the file, but is left alone.
export const taskLinks = (task) => (Array.isArray(task?.links) ? task.links.filter((u) => typeof u === "string" && !/\s/.test(u) && tidyUrl(u)) : []);
// The archive's entries; the same goes for it.
export const archived = (board) => (Array.isArray(board.archive) ? board.archive.filter((t) => typeof t?.id === "string") : []);
const rowsOf = (task) => (Array.isArray(task.agents) ? task.agents.filter((a) => a && typeof a === "object") : []);

// While an agent is being resumed its row has `resuming`, "<ms epoch>:<random>" (corral does the same), written
// before the new terminal is asked for, so two at once don't both start the conversation. It runs out by itself.
const CLAIM = 90000;
export const claimed = (row) => { const m = /^(\d+):/.exec(String(row.resuming ?? "")); return !!m && Math.abs(Date.now() - Number(m[1])) < CLAIM; };
export const newClaim = () => `${Date.now()}:${newId("c").slice(2)}`;
// Undone, a resume leaves no claim behind.
function unclaimed(text) {
  if (!text.includes('"resuming"')) return text;
  const b = JSON.parse(text);
  for (const t of b.tasks) for (const r of rowsOf(t)) delete r.resuming;
  return JSON.stringify(b, null, 1);
}

// What is compared: not the bookkeeping (folders, links agents mentioned; a session only to know a resumed
// agent by). fresh: an agent just started, whose row a tick may have added a moment before; it counts as not
// there yet.
export function snapshot(board, fresh = null) {
  return {
    columns: board.columns.map((c) => ({ id: c.id, name: c.name ?? null })),
    tasks: new Map(board.tasks.map((t) => [t.id, {
      title: t.title ?? "", notes: t.notes || "", column: t.column ?? null, links: taskLinks(t),
      wait: waitOf(t) && { for: waitOf(t).for, until: waitOf(t).until },
      agents: rowsOf(t).filter((a) => !fresh || a.address !== fresh).map((a) => ({ address: a.address, name: a.name ?? null, session: a.session ?? null })),
    }])),
    archive: new Map(archived(board).map((t) => [t.id, { title: t.title ?? "", archived: t.archived ?? null, deleted: t.deleted ?? null }])),
  };
}

// The events that lead from one snapshot to another, each { what, task, title, from, to, ... }.
export function differences(old, now) {
  const out = [];
  const names = new Map([...old.columns, ...now.columns].map((c) => [c.id, c.name]));
  const nameOf = (id) => (names.has(id) ? names.get(id) : id);
  const event = (what, id, more = {}) => {
    const side = id && [now.tasks, now.archive, old.tasks, old.archive].find((x) => x.has(id));
    out.push({ what, ...(id ? { task: id, title: side.get(id).title } : {}), ...more });
  };
  const before = new Map(old.columns.map((c) => [c.id, c.name]));
  const after = new Map(now.columns.map((c) => [c.id, c.name]));
  for (const [i, name] of after) {
    if (!before.has(i)) event("column_added", null, { to: name });
    else if (before.get(i) !== name) event("column_renamed", null, { from: before.get(i), to: name });
  }
  for (const [i, name] of before) if (!after.has(i)) event("column_removed", null, { from: name });
  if ([...before.keys()].filter((i) => after.has(i)).join("\n") !== [...after.keys()].filter((i) => before.has(i)).join("\n")) {
    event("columns_reordered", null, { to: [...after.values()].join(", ") });
  }
  for (const [id, t] of now.tasks) {
    const was = old.tasks.get(id);
    if (!was) { event(old.archive.has(id) ? "restored" : "added", id, { to: nameOf(t.column) }); continue; }
    if (was.column !== t.column) event("moved", id, { from: nameOf(was.column), to: nameOf(t.column) });
    if (was.title !== t.title) event("renamed", id, { from: was.title, to: t.title });
    if (was.notes !== t.notes) event(!was.notes || t.notes.startsWith(`${was.notes.replace(/\n+$/, "")}\n`) ? "note_added" : "notes_edited", id);
    for (const url of t.links) if (!was.links.includes(url)) event("linked", id, { url });
    for (const url of was.links) if (!t.links.includes(url)) event("unlinked", id, { url });
    // The reason's own text isn't in an event: the log never has it.
    if (!was.wait !== !t.wait) event(t.wait ? "wait_set" : "wait_cleared", id, { to: t.wait?.until ?? null });
    else if (t.wait && (was.wait.for !== t.wait.for || was.wait.until !== t.wait.until)) {
      const day = was.wait.until !== t.wait.until;
      event("wait_changed", id, { from: day ? was.wait.until : null, to: day ? t.wait.until : null });
    }
    const gone = was.agents.filter((a) => !t.agents.some((x) => x.address === a.address));
    for (const a of t.agents) {
      if (was.agents.some((x) => x.address === a.address)) continue;
      const i = a.session ? gone.findIndex((g) => g.session === a.session) : -1;
      if (i >= 0) event("agent_resumed", id, { agent: a.address, name: a.name, from: gone.splice(i, 1)[0].address });
      else event("agent_joined", id, { agent: a.address, name: a.name });
    }
    for (const a of gone) event("agent_left", id, { agent: a.address, name: a.name });
  }
  for (const [id, t] of now.archive) {
    const x = old.archive.get(id);
    if (!now.tasks.has(id) && !(x && x.archived === t.archived && x.deleted === t.deleted)) event(t.deleted ? "deleted" : "archived", id);
  }
  // Gone from the file: a new card undone, or an edit by hand.
  for (const id of old.tasks.keys()) if (!now.tasks.has(id) && !now.archive.has(id)) event("removed", id);
  for (const col of after.keys()) {
    const ids = (x) => [...x.tasks].filter(([, t]) => t.column === col).map(([id]) => id);
    const all = [ids(old), ids(now)];
    const a = all[0].filter((id) => all[1].includes(id));
    const b = all[1].filter((id) => all[0].includes(id));
    const i = a.findIndex((id, n) => id !== b[n]);
    if (i < 0) continue;
    // The one card whose move explains it: the first that differs, on either side.
    const without = (list) => list.filter((id) => id !== b[i]).join("\n");
    event("reordered", without(a) === without(b) ? b[i] : a[i], { to: nameOf(col) });
  }
  return out;
}

// ---- the log: one line for each change saved, here and by the corral command (which `corral log` reads) ----

const LOG_KEYS = ["what", "task", "title", "from", "to", "url", "agent", "name"]; // never a note's text, or what a card waits for
const logLine = (e, more) => JSON.stringify({ ...more, ...Object.fromEntries(LOG_KEYS.filter((k) => e[k] != null).map((k) => [k, clipped(e[k], k === "url" ? 1000 : 200)])) });

// Who made the change that led from board a to b, for one of its tasks: the agent its mark names, else the
// person when it was made in this window; null when it isn't known (another window, a hand edit).
function whose(a, b, id, mine) {
  const mark = (x) => [...archived(x), ...x.tasks].filter((t) => t.id === id).pop()?.by;
  const by = id ? mark(b) : null;
  if (by && JSON.stringify(by) !== JSON.stringify(mark(a))) return { who: by.who, address: by.address };
  return mine ? "person" : null;
}

// Lines in groups small enough for one write each. A character is at most 3 bytes for each of its UTF-16 units.
function groups(lines) {
  const out = [];
  let size = Infinity;
  for (const l of lines) {
    const n = l.length + 1 + 2 * (l.match(/[^\x00-\x7f]/g)?.length ?? 0);
    if (size + n > LOG_LINE) { out.push(l); size = n; } else { out[out.length - 1] += `\n${l}`; size += n; }
  }
  return out;
}

export class Store {
  // sleep: (ms) → a promise. Mods have no setTimeout; the board passes its timer.
  constructor(sleep) {
    this.sleep = sleep;
    this.board = emptyBoard();
    this.text = null; // the file as last read or written: the expected value for the next write
    this.good = null; // the last text that was a valid board (this.text can be a half-saved hand edit)
    this.readOnly = false;
    this.error = null;
    this.why = "";     // why the last change() or undo() that failed did, for a message
    this.history = []; // changes since this window opened, newest last: { before, after } file texts, for undo
    this.future = [];  // steps undone, newest last, for redo; a new change drops them
    this.tail = Promise.resolve();
    this.token = null; // the lock's token while we hold it (or are taking it)
    this.busyAt = 0;   // when a save last gave up on a busy lock
    this.closed = false;
    this.lines = [];   // log lines of the save under way
    this.logFull = false;
  }

  // One at a time: this window's own saves don't contend for the lock, and a reload never sees a save of ours
  // halfway (it would take it for someone else's change).
  queue(job) {
    const p = this.tail.then(job);
    this.tail = p.catch(() => {});
    return p;
  }

  // The window is going away. Herdr gives this 250ms and cancels the save under way, so nothing more is
  // written and only the lock is let go, for the others not to wait it out. One program does it all, since a
  // started one runs on; it looks for a second, because our `ln` may still be running too.
  async close() {
    this.closed = true;
    if (!this.token) return;
    const sh = 'i=0; while [ $i -lt 10 ]; do if [ "$(readlink "$1")" = "$2" ]; then rm -f "$1"; exit; fi; sleep 0.1; i=$((i+1)); done';
    await exec("sh", ["-c", sh, "sh", LOCK(), this.token]).catch(() => {});
  }

  // Reloads the file. True when the board (or its error) changed.
  load() { return this.queue(() => this.read()); }

  async read() {
    let text;
    try { text = await readTextFile(FILE()); } catch (e) {
      this.text = undefined; // whatever it reads next is news
      this.error = `board.json can't be read: ${e?.message ?? e}`;
      this.readOnly = true;
      return true;
    }
    if (text === this.text && text !== null) return false;
    this.text = text;
    if (text === null) {
      this.board = emptyBoard(); this.good = null; this.history = []; this.future = [];
      this.error = null; this.readOnly = false;
      return true;
    }
    try {
      const b = JSON.parse(text);
      if ((b.schema ?? 0) > SCHEMA) { this.readOnly = true; this.error = null; this.board = b; return true; }
      if (!Array.isArray(b.tasks) || !Array.isArray(b.columns)) throw new Error("it has no tasks or columns");
      this.board = migrate(b);
      // A good read ends a read-only spell that a bad one (a hand edit half saved) started.
      this.error = null;
      this.readOnly = false;
    } catch (e) {
      this.error = `board.json is not valid JSON: ${e.message}`;
      this.readOnly = true;
      return true;
    }
    const old = this.good;
    this.good = text;
    if (old !== null && old !== text) this.outside(old, text);
    return true;
  }

  // The file changed outside this window: an agent's `corral` command, another window, a hand edit. That is an
  // undo step like your own, so undo walks back through all of them in order. Another copy's bookkeeping isn't:
  // it's replayed onto the history, as this copy's own is.
  outside(before, after) {
    let ups = null;
    try { ups = rowsOnly(JSON.parse(before), JSON.parse(after)); } catch (_e) { /* a step, then */ }
    if (!ups) { this.push(before, after); return; }
    this.replay((b) => {
      for (const u of ups) { const t = b.tasks.find((x) => x.id === u.id); if (t) t.agents = replayRows(t.agents ?? [], u.was, u.now); }
    }, after);
  }

  // mine: the person did it in this window.
  push(before, after, mine = false) {
    this.history.push({ before, after, mine });
    if (this.history.length > UNDO) this.history.shift();
    this.future = [];
  }

  // Applies fn to every version undo and redo can put back. The ones next to the present are the file as it
  // is now (`text`), exactly: a step compares texts before it writes.
  replay(fn, text) {
    const redo = (x) => { try { const b = JSON.parse(x); fn(b); return JSON.stringify(b, null, 1); } catch (_e) { return x; } };
    for (const h of [...this.history, ...this.future]) { h.before = redo(h.before); h.after = redo(h.after); }
    const top = this.history[this.history.length - 1];
    if (top) top.after = text;
    const next = this.future[this.future.length - 1];
    if (next) next.before = text;
  }

  // Applies fn to the board as it is on disk now, and saves. True when saved (or there was nothing to change),
  // false when it couldn't be (nothing changed; `why` says why), null when the board is read-only.
  // fresh: the address of an agent just started for this change, for the log (see snapshot).
  // auto: the board's own bookkeeping (agents rejoining, sessions and links recorded), not something the
  // person did: it isn't an undo step; it's applied to the undo history too, so undo keeps it.
  async change(fn, { auto = false, fresh = null } = {}) {
    // demo: a screenshot board, never saved. checking: `herdr-app check` runs init for real and quits at any
    // moment, which would leave the lock behind.
    if (this.demo || checking()) return null;
    return this.guard(false, () => this.apply(fn, auto, fresh));
  }

  // Runs a save alone, under the lock; `failed` is returned when that can't be had (or the save threw).
  guard(failed, job) {
    const asked = Date.now();
    return this.queue(async () => {
      this.replaced = null;
      this.lines = [];
      try {
        if (this.closed) throw new Busy();
        if (!this.dirReady) { await exec("mkdir", ["-p", DIR()]); this.dirReady = true; }
        // One wait for all: a save asked for while an earlier one waited in vain has waited too, and gets a
        // single try. Else five quick changes to a busy board would take 15s to fail, reloads behind them.
        await this.lock(asked < this.busyAt ? 0 : LOCK_WAIT);
        if (this.logFull) await this.turnLog();
        return await job();
      } catch (e) {
        if (e instanceof Busy) this.busyAt = Date.now();
        this.why = e instanceof Busy ? "the board was busy" : String(e?.message ?? e);
        return failed;
      } finally {
        if (this.token) await this.unlock(this.token);
        // After the lock is let go: neither needs it, and a backup takes longer than the save.
        await Promise.all([this.log(this.lines), this.replaced && this.backup(this.replaced)]);
      }
    });
  }

  // Writes the board file if it still holds `before`, and the lock is still ours: a computer that slept with
  // it held may wake up long after someone took it over.
  async write(text, before) {
    if (this.closed || (this.token && (await this.owner(LOCK())) !== this.token)) throw new Busy();
    await writeTextFile(FILE(), text, before);
    this.replaced = before;
  }

  async apply(fn, auto, fresh) {
    await this.read();
    for (let attempt = 0; attempt < 3; attempt++) {
      // The file can't be read now (a hand edit in progress): never write the old board over it.
      if (this.readOnly) return null;
      const next = JSON.parse(JSON.stringify(this.board));
      fn(next);
      const text = JSON.stringify(next, null, 1);
      const before = this.text;
      if (text === before) return true;
      try {
        await this.write(text, before);
      } catch (e) {
        if (e instanceof Busy) throw e;
        // Written meanwhile by something that doesn't take the lock (an older board, an editor): again, on that.
        await this.read();
        if (this.text === before) throw e; // it didn't change: the write itself fails
        continue;
      }
      if (!auto) this.record(this.board, next, fresh);
      this.board = next;
      this.text = this.good = text;
      if (before) {
        if (auto) this.replay(fn, text);
        else this.push(before, text, true);
      }
      return true;
    }
    this.why = "the board kept changing";
    return false;
  }

  // Puts back the board as it was before the last change, yours or an agent's. Returns { from, to, agents }
  // (the boards swapped, and what agents had done that this took back), null when there's nothing to undo,
  // "changed" when the file isn't what the step left, or "failed" when it couldn't be saved (see why).
  async undo() { return this.step("history", "future", "after", "before"); }

  // Puts back a step undo took back, under the same rule.
  async redo() { return this.step("future", "history", "before", "after"); }

  async step(from, to, have, want) {
    if (this.demo || checking()) return null;
    return this.guard("failed", async () => {
      const had = this[from].length;
      await this.read(); // a change not seen yet becomes a step of its own first (and drops what was to redo)
      if (this.readOnly) return null;
      const last = this[from][this[from].length - 1];
      if (!last) return had ? "changed" : null;
      if (this.text !== last[have]) { this.history = []; this.future = []; return "changed"; }
      const was = this.board;
      const text = unclaimed(last[want]);
      try {
        await this.write(text, last[have]);
      } catch (e) {
        if (e instanceof Busy) throw e;
        await this.read();
        if (this.text === last[have]) throw e;
        this.why = "the board kept changing";
        return "failed";
      }
      this[from].pop();
      last[want] = text;
      const next = this[from][this[from].length - 1];
      if (next) next[have] = text; // what the next step finds
      this.text = this.good = text;
      this.board = migrate(JSON.parse(last[want]));
      this[to].push(last);
      this.record(was, this.board, null, { [have === "after" ? "undid" : "redid"]: last });
      return { from: was, to: this.board, agents: have === "after" ? agentChanges(this.board, was) : agentChanges(was, this.board) };
    });
  }

  // Takes the lock (its token is then this.token), waiting up to `wait` ms. Throws Busy when someone holds it
  // all along. When locking doesn't work here at all (no `ln`, a folder without symlinks) the save goes ahead
  // with only the optimistic check, as boards did before the lock.
  async lock(wait = LOCK_WAIT) {
    const until = Date.now() + wait;
    let held = false; // whether a real lock was ever seen
    let odd = 0;
    let spare = 0; // a single try that just missed a lock being let go gets a few more
    for (;;) {
      const token = newToken();
      let r;
      this.token = token; // before the link is there: a window closing meanwhile still clears it
      try { r = await exec("ln", ["-s", token, LOCK()]); } catch (_e) { this.token = null; return null; } // rejects: no such program
      if (r.code === 0) return token;
      this.token = null;
      const owner = await this.owner(LOCK());
      if (owner !== null) {
        held = true;
        // Cleared: free to take, so try again even when the time is up.
        if (stale(owner) && await this.takeOver(owner) && !this.closed) continue;
      } else if (!/exist/i.test(r.stderr ?? "") && ++odd >= 3) return null;
      if (this.closed) throw new Busy();
      if (Date.now() >= until) {
        if (held) throw new Busy();
        if (wait || ++spare > 5) return null; // something is there that is no lock
      }
      await this.sleep(20 + Math.random() * 60);
    }
  }

  // The token in a lock, or null when there is none.
  async owner(path) {
    try { const r = await exec("readlink", [path]); return r.code === 0 ? r.stdout.replace(/\n$/, "") : null; } catch (_e) { return null; }
  }

  // Removes a dead holder's lock; true when it did. Only one may at a time, under a guard link of its own, and
  // it looks again under it: someone who judged the same lock dead a moment ago then finds a live one there and
  // leaves it. (Without the guard, two of them could remove each other's new lock.) A guard whose holder died is
  // a dead link like any other, removed the same way under a guard named after its token. Tokens never come
  // back, so whoever holds the guard for one knows nobody else is removing it.
  async takeOver(owner, path = LOCK(), guard = GUARD()) {
    const token = newToken();
    if ((await exec("ln", ["-s", token, guard])).code !== 0) {
      const other = await this.owner(guard);
      if (other !== null && stale(other)) await this.takeOver(other, guard, `${GUARD()}-${other.replace(/[^A-Za-z0-9.-]/g, "_").slice(0, 60)}`);
      return false; // the next try finds it gone, or someone at work
    }
    try {
      if ((await this.owner(path)) !== owner) return false;
      return (await exec("rm", ["-f", path])).code === 0;
    } finally { await this.unlock(token, guard); }
  }

  // Only our own: after a long sleep of the computer someone may have taken it over.
  async unlock(token, path = LOCK()) {
    try { if ((await this.owner(path)) === token) await exec("rm", ["-f", path]); } catch (_e) { /* it goes stale */ }
    if (this.token === token) this.token = null;
  }

  // Notes the person's change for the log: written once the lock is let go. undid, redid: the step taken back
  // or done again, to say whose change that was.
  record(was, now, fresh, { undid, redid } = {}) {
    try {
      const step = undid ?? redid;
      const [a, b] = step ? [JSON.parse(step.before), JSON.parse(step.after)] : [];
      const at = Date.now();
      this.lines = differences(snapshot(was, fresh), snapshot(now))
        .map((e) => logLine(e, { at, by: "person", ...(step ? { [undid ? "undid" : "redid"]: whose(a, b, e.task, step.mine) } : {}) }));
    } catch (_e) { this.lines = []; }
  }

  // Appends lines to the log. As an argument, never as shell text; `cat` passes a small text on in one write,
  // so lines that the corral command adds at the same moment stay whole. It says the size, for turnLog.
  // A failed write never fails the save.
  async log(lines) {
    try {
      for (const g of groups(lines)) {
        const r = await exec("sh", ["-c", 'cat >> "$2" <<EOF\n$1\nEOF\nwc -c < "$2"', "sh", g, LOG()]);
        this.logFull = Number(r.stdout) > LOG_MAX;
      }
    } catch (_e) { /* best effort */ }
  }

  // Puts a full log aside, under the lock, so only one does it. Whoever writes to it just then writes into the
  // file put aside: nothing is lost.
  async turnLog() {
    this.logFull = false;
    await exec("sh", ["-c", '[ "$(wc -c < "$1")" -gt "$3" ] && mv -f "$1" "$2"', "sh", LOG(), LOG(true), String(LOG_MAX)]).catch(() => {});
  }

  // Keeps the replaced version as backups/board-<time>.json, then drops the old ones (oldBackups).
  // A failed backup never fails the save.
  async backup(text) {
    try {
      if (!this.backupsReady) { await exec("mkdir", ["-p", BACKUPS()]); this.backupsReady = true; }
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      await writeTextFile(`${BACKUPS()}/board-${stamp}.json`, text, null);
      const list = await exec("ls", ["-1", BACKUPS()]);
      const old = oldBackups(list.stdout.split("\n"));
      if (old.length) await exec("rm", ["-f", ...old.map((f) => `${BACKUPS()}/${f}`)]);
    } catch (_e) { /* best effort */ }
  }
}
