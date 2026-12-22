// The board's own code (store.js, and main.js without a window), run by test_corral.py from a temporary copy.
import nodeTest from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { world } from "herdr";
import { text as said, handlers } from "gpui-kit";
import { boxes } from "gpui-base";
import { Store, mergeNotes, emptyBoard, oldBackups, DIR, FILE, LOCK, BACKUPS } from "./mod/store.js";
import { away, parseDay, dayOf } from "./mod/wait.js";
import Board from "./mod/main.js";

// Each of SHARDS processes runs every SHARDS-th test (test_corral.py starts them all, each with its own folder).
let turn = 0;
const test = (name, fn) => { if (turn++ % Number(process.env.SHARDS ?? 1) === Number(process.env.SHARD ?? 0)) nodeTest(name, fn); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const str = (b) => JSON.stringify(b, null, 1);
const task = (id, more = {}) => ({ id, title: id, notes: "", column: "todo", space: null, created: 1, updated: 1, agents: [], ...more });
const disk = async () => JSON.parse(await fs.readFile(FILE(), "utf8"));
const put = (b) => fs.writeFile(FILE(), typeof b === "string" ? b : str(b));
const locked = () => fs.readlink(LOCK()).catch(() => null);
// A change made outside this window, as the corral command or another copy makes it.
const outside = async (fn) => { const b = await disk(); fn(b); await put(b); };

// Boards an earlier test left at work: a save of theirs mustn't land in the next test's folder.
const atWork = new Set();
async function quiet() {
  for (const v of atWork) for (let i = 0; i < 3; i++) { await sleep(2); await v.store.queue(() => {}); }
  atWork.clear();
}

async function fresh(...tasks) {
  await quiet();
  Object.assign(world, { terminals: [], agents: [], spaces: [], calls: [], checking: false, gap: 0, exec: null, beforeWrite: null, overlay: null, closed: [], notes: [] });
  await fs.rm(DIR(), { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  await fs.mkdir(DIR(), { recursive: true });
  await put({ ...emptyBoard(), tasks });
  const s = new Store(sleep);
  await s.load();
  return s;
}

test("a save takes the lock, lets it go and keeps a backup; a change that does nothing isn't a step", async () => {
  const s = await fresh(task("a"));
  let during;
  world.beforeWrite = async (p) => { if (p === FILE()) during = await locked(); };
  assert.equal(await s.change((b) => { b.tasks[0].title = "x"; }), true);
  assert.match(during, /^\w+:\d+:board$/);
  assert.equal(await locked(), null);
  assert.equal((await fs.readdir(BACKUPS())).length, 1);
  assert.equal(await s.change(() => {}), true);
  assert.equal(s.history.length, 1);
  assert.equal(s.error, null);
});

test("a held lock fails the save after a while, applies nothing, and stays its owner's", async () => {
  const s = await fresh(task("a"));
  const token = `other:${Date.now()}:x`;
  await fs.symlink(token, LOCK());
  const at = Date.now();
  assert.equal(await s.change((b) => { b.tasks[0].title = "x"; }), false);
  assert.ok(Date.now() - at >= 2900 && Date.now() - at < 5000);
  assert.equal(s.why, "the board was busy");
  assert.equal(s.board.tasks[0].title, "a");
  assert.equal((await disk()).tasks[0].title, "a");
  assert.equal(await locked(), token);
  assert.equal(s.history.length, 0);
  assert.equal(await s.undo(), "failed"); // it can't tell what there is to undo
});

test("a dead holder's lock is taken over; so is one from the future or without a time", async () => {
  for (const token of [`other:${Date.now() - 16000}:x`, `other:${Date.now() + 3600000}:x`, "junk"]) {
    const s = await fresh(task("a"));
    await fs.symlink(token, LOCK());
    assert.equal(await s.change((b) => { b.tasks[0].title = "x"; }), true);
    assert.deepEqual((await fs.readdir(DIR())).sort(), ["backups", "board.json", "log.jsonl"]);
  }
});

test("a lock that changed hands since it was judged dead is left alone", async () => {
  const s = await fresh(task("a"));
  const live = `live:${Date.now()}:x`;
  await fs.symlink(live, LOCK());
  assert.equal(await s.takeOver("dead:1:x"), false);
  assert.equal(await locked(), live);
  await s.unlock("dead:1:x");
  assert.equal(await locked(), live);
  assert.deepEqual((await fs.readdir(DIR())).sort(), ["board.json", "board.lock"]);
});

test("one takeover at a time, and a guard whose holder died is cleared the same way", async () => {
  const s = await fresh(task("a"));
  const guard = `${LOCK()}.takeover`;
  await fs.symlink("dead:1:x", LOCK());
  await fs.symlink(`busy:${Date.now()}:x`, guard);
  assert.equal(await s.takeOver("dead:1:x"), false);
  assert.equal(await locked(), "dead:1:x");
  await fs.rm(guard);
  await fs.symlink("gone:2:x", guard);
  assert.equal(await s.change((b) => { b.tasks[0].title = "x"; }), true);
  assert.deepEqual((await fs.readdir(DIR())).sort(), ["backups", "board.json", "log.jsonl"]);
});

test("many stores on one dead lock: never two holders, no save lost", async () => {
  await fresh(task("a"));
  await fs.symlink("dead:1:x", LOCK());
  const stores = Array.from({ length: 6 }, () => new Store(sleep));
  let inside = 0; let most = 0;
  const saved = await Promise.all(stores.map((s, i) => s.guard(false, async () => {
    most = Math.max(most, ++inside); await sleep(15); inside--;
    return s.apply((b) => { b.tasks.push(task(`n${i}`)); }, false);
  })));
  assert.equal(most, 1);
  assert.equal((await disk()).tasks.length, 1 + saved.filter(Boolean).length);
  assert.ok(saved.filter(Boolean).length >= 3);
  assert.equal(await locked(), null);
});

test("a save whose lock was taken over meanwhile doesn't write", async () => {
  const s = await fresh(task("a"));
  const r = await s.guard(false, async () => {
    await fs.rm(LOCK()); await fs.symlink(`next:${Date.now()}:x`, LOCK());
    return s.apply((b) => { b.tasks = []; }, false);
  });
  assert.equal(r, false);
  assert.equal((await disk()).tasks.length, 1);
  assert.match(await locked(), /^next:/);
});

test("saves queued on a busy board share one wait; the reload behind them too", async () => {
  const s = await fresh(task("a"));
  await fs.symlink(`other:${Date.now()}:x`, LOCK());
  const at = Date.now();
  const all = await Promise.all([1, 2, 3, 4].map((i) => s.change((b) => { b.tasks[0].title = `x${i}`; })));
  await s.load();
  assert.deepEqual(all, [false, false, false, false]);
  assert.ok(Date.now() - at < 4500, `${Date.now() - at}ms`);
  setTimeout(() => fs.rm(LOCK()), 300);
  assert.equal(await s.change((b) => { b.tasks[0].title = "later"; }), true); // a new one waits again
});

test("the backup is made once the lock is let go", async () => {
  const s = await fresh(task("a"));
  let during;
  world.beforeWrite = async (p) => { if (p.startsWith(BACKUPS())) during = await locked(); };
  await s.change((b) => { b.tasks[0].title = "x"; });
  assert.equal(during, null);
});

test("backups: the newest 50 stay, and the first of each of the last 30 days", async () => {
  const s = await fresh(task("a"));
  const days = Array.from({ length: 40 }, (_x, i) => `board-${new Date(Date.UTC(2020, 0, 1 + i, 12)).toISOString().replace(/[:.]/g, "-")}.json`);
  const burst = Array.from({ length: 60 }, (_x, i) => `board-2020-03-01T00-00-00-${String(i).padStart(3, "0")}Z.json`);
  assert.deepEqual(oldBackups([...burst, "mine.json", "", ...days]), [...days.slice(0, 11), ...burst.slice(1, 10)]);
  await fs.mkdir(BACKUPS(), { recursive: true });
  for (const f of [...days, ...burst, "mine.json"]) await fs.writeFile(`${BACKUPS()}/${f}`, "");
  await s.change((b) => { b.tasks[0].title = "x"; });
  const names = (await fs.readdir(BACKUPS())).sort();
  assert.ok(names.includes("mine.json"));
  assert.deepEqual(names.filter((f) => f.startsWith("board-")).slice(0, -1), [...days.slice(-28), burst[0], ...burst.slice(-49)]);
});

test("closing lets the lock go and writes nothing more", async () => {
  const s = await fresh(task("a"));
  let closing;
  world.beforeWrite = async (p) => { if (p === FILE()) { closing = s.close(); await closing; assert.equal(await locked(), null); throw new Error("cancelled"); } };
  assert.equal(await s.change((b) => { b.tasks[0].title = "x"; }), false);
  world.beforeWrite = null;
  assert.equal(await s.change((b) => { b.tasks[0].title = "x"; }), false);
  assert.equal((await disk()).tasks[0].title, "a");
});

test("without a working ln, saves go on as before the lock", async () => {
  for (const ln of [() => Promise.reject(new Error("no ln")), () => Promise.resolve({ code: 1, stdout: "", stderr: "ln: Operation not permitted" })]) {
    const s = await fresh(task("a"));
    world.exec = (cmd) => (cmd === "ln" ? ln() : undefined);
    assert.equal(await s.change((b) => { b.tasks[0].title = "x"; }), true);
    assert.equal((await disk()).tasks[0].title, "x");
  }
});

test("a write by something without the lock is reloaded and both changes stay", async () => {
  const s = await fresh(task("a"));
  let once = true;
  world.beforeWrite = async (p) => { if (p === FILE() && once) { once = false; await outside((b) => { b.tasks[0].notes = "theirs"; }); } };
  assert.equal(await s.change((b) => { b.tasks[0].title = "mine"; }), true);
  const t = (await disk()).tasks[0];
  assert.deepEqual([t.title, t.notes], ["mine", "theirs"]);
  assert.equal(s.history.length, 2); // theirs is a step of its own
  await s.undo();
  assert.deepEqual([s.board.tasks[0].title, s.board.tasks[0].notes], ["a", "theirs"]);
});

test("a write that fails by itself says why", async () => {
  const s = await fresh(task("a"));
  world.beforeWrite = async (p) => { if (p === FILE()) throw new Error("disk full"); };
  assert.equal(await s.change((b) => { b.tasks[0].title = "x"; }), false);
  assert.equal(s.why, "disk full");
  assert.equal(await locked(), null);
});

test("`herdr-app check` never saves", async () => {
  const s = await fresh(task("a"));
  world.checking = true;
  assert.equal(await s.change((b) => { b.tasks = []; }), null);
  assert.equal((await disk()).tasks.length, 1);
});

test("undo and redo walk through your changes and an agent's, in order, to the letter", async () => {
  const s = await fresh(task("a"));
  const texts = [await fs.readFile(FILE(), "utf8")];
  const mark = async () => texts.push(await fs.readFile(FILE(), "utf8"));
  await s.change((b) => { b.tasks[0].title = "mine"; }); await mark();
  await outside((b) => { b.tasks[0].column = "doing"; b.tasks[0].by = { who: "Claude Code", address: "t4", at: 5, what: "moved from To do" }; }); await mark();
  assert.equal(await s.load(), true);
  await s.change((b) => { b.tasks[0].notes = "after"; }); await mark();
  assert.equal(s.history.length, 3);
  for (let i = 2; i >= 0; i--) {
    const r = await s.undo();
    assert.equal(await fs.readFile(FILE(), "utf8"), texts[i]);
    assert.deepEqual(r.agents.map((x) => x.by.address), i === 1 ? ["t4"] : []);
  }
  assert.equal(await s.undo(), null);
  for (let i = 1; i <= 3; i++) {
    const r = await s.redo();
    assert.equal(await fs.readFile(FILE(), "utf8"), texts[i]);
    assert.deepEqual(r.agents.map((x) => x.by.address), i === 2 ? ["t4"] : []);
  }
  assert.equal(await s.redo(), null);
});

test("undo right after an outside change nobody saw yet takes that one back; redo is dropped by one", async () => {
  const s = await fresh(task("a"));
  await s.change((b) => { b.tasks[0].title = "mine"; });
  await outside((b) => { b.tasks[0].notes = "theirs"; });
  await s.undo();
  assert.deepEqual([s.board.tasks[0].title, s.board.tasks[0].notes], ["mine", ""]);
  await outside((b) => { b.tasks[0].notes = "again"; });
  assert.equal(await s.redo(), "changed");
  assert.equal(s.board.tasks[0].notes, "again");
});

test("another copy's bookkeeping isn't a step, and undo keeps it", async () => {
  const s = await fresh(task("a", { agents: [{ address: "t1" }] }));
  await s.change((b) => { b.tasks[0].title = "mine"; });
  await s.change((b) => { b.tasks[0].agents.push({ address: "t2" }); }); // launched here
  await s.undo(); await s.redo();
  await outside((b) => { const a = b.tasks[0].agents; a[0].session = "s1"; a[1].session = "s2"; a.push({ address: "t3" }); });
  await s.load();
  assert.equal(s.history.length, 2);
  await s.undo();
  assert.deepEqual(s.board.tasks[0].agents, [{ address: "t1", session: "s1" }, { address: "t3" }]); // t2's launch is undone
  await outside((b) => { b.tasks[0].agents[0] = { address: "t9", session: "s1" }; }); // resumed in another copy
  await s.load();
  assert.equal(s.future.length, 1);
  await s.redo();
  assert.deepEqual(s.board.tasks[0].agents.map((r) => r.address).sort(), ["t2", "t3", "t9"]);
  await s.undo(); await s.undo();
  assert.equal(s.board.tasks[0].title, "a");
  assert.deepEqual(s.board.tasks[0].agents.map((r) => r.address), ["t9", "t3"]);
});

test("a row taken off a task, or moved to another, in another window is a step", async () => {
  for (const act of [(b) => { b.tasks[0].agents.shift(); }, (b) => { b.tasks[1].agents.push(b.tasks[0].agents.shift()); },
    (b) => { b.tasks[0].agents[0] = { address: "t9", session: "other" }; }]) {
    const s = await fresh(task("a", { agents: [{ address: "t1", session: "s1" }] }), task("b"));
    await s.change((b) => { b.tasks[0].title = "mine"; });
    await outside(act);
    await s.load();
    assert.equal(s.history.length, 2);
    await s.undo();
    assert.deepEqual(s.board.tasks.map((t) => [t.title, t.agents.length]), [["mine", 1], ["b", 0]]);
  }
});

test("a briefly broken file stops saves, then its repair is one step from the last good board", async () => {
  const s = await fresh(task("a"));
  await s.change((b) => { b.tasks[0].title = "mine"; });
  const good = await fs.readFile(FILE(), "utf8");
  await put(good.slice(0, 40));
  await s.load();
  assert.equal(s.readOnly, true);
  assert.equal(await s.change((b) => { b.tasks = []; }), null);
  await put(good);
  await s.load();
  assert.deepEqual([s.readOnly, s.error, s.history.length], [false, null, 1]);
  await put("{");
  await s.load();
  await put(good.replace("mine", "fixed"));
  await s.load();
  assert.equal(s.history.length, 2);
  await s.undo();
  assert.equal(s.board.tasks[0].title, "mine");
});

test("the first load and this window's own saves are never outside steps", async () => {
  const s = await fresh(task("a"));
  assert.equal(s.history.length, 0);
  const loads = [];
  for (let i = 0; i < 5; i++) { s.change((b) => { b.tasks[0].title = `x${i}`; }); loads.push(s.load()); }
  await Promise.all(loads);
  await s.load();
  assert.equal(s.history.length, 5);
});

test("notes: what was added while the box was open stays", () => {
  assert.equal(mergeNotes("a", "b", "a"), "b");
  assert.equal(mergeNotes("a", "ab", "a\nagent"), "ab\nagent");
  assert.equal(mergeNotes("", "mine", "agent"), "mine\nagent");
  assert.equal(mergeNotes("a", "", "a\nagent"), "agent");
  assert.equal(mergeNotes("a\nb", "a\nb!", "a\nx\nb"), "a\nb!\nx");
  assert.equal(mergeNotes("a", "a", "a\nagent"), "a\nagent");
});

// ---- the board itself, drawn by stubs ----

async function board(...tasks) {
  await fresh(...tasks);
  const v = new Board();
  atWork.add(v);
  const cx = { notify() {}, sleep, spawn: (fn) => { Promise.resolve(fn(cx)); }, focus_handle: () => ({ focus() {}, is_focused: () => false }), timer: { after: (ms, fn) => setTimeout(() => fn(cx), ms), every() {} } };
  v.init(null, cx);
  await v.ready;
  v.render(cx);
  return { v, cx, says: () => said(v.render(cx)), settled: async () => { await sleep(0); await v.store.queue(() => {}); await sleep(0); } };
}
const by = (more = {}) => ({ who: "Claude Code", address: "t4", at: Date.now() - 5 * 60000, what: "moved from To do", ...more });

test("the card says who changed it, for a day or until you move it", async () => {
  const { v, cx, says, settled } = await board(task("a", { by: by() }), task("b", { by: by({ address: "t5", at: Date.now() - 25 * 3600000 }) }), task("c", { by: "junk" }));
  assert.ok(says().includes("Claude Code (t4) moved it from To do · 5m"));
  assert.ok(!says().includes("t5"));
  v.change((b) => { b.tasks[0].notes = "n"; }, cx); await settled();
  assert.ok(says().includes("(t4)"));
  v.change((b) => v.place(b, "a", "doing", Infinity), cx); await settled();
  assert.ok(!says().includes("(t4)"));
  assert.equal((await disk()).tasks.find((t) => t.id === "a").by, undefined);
});

test("undoing an agent's change says so", async () => {
  const { v, cx, says } = await board(task("a"));
  await outside((b) => { b.tasks[0].column = "doing"; b.tasks[0].by = by(); });
  await v.store.load();
  v.undo(cx); await idle(v);
  assert.ok(says().includes("Undid t4's change to a"));
  assert.equal((await disk()).tasks[0].column, "todo");
});

test("a save that fails says so, puts labels back, and keeps the text of a note", async () => {
  const { v, cx, says, settled } = await board(task("a", { agents: [{ address: "t1" }], notes: "old" }), task("b"));
  await fs.symlink(`other:${Date.now() + 5000}:x`, LOCK());
  v.unlist("a", "t1", cx); await settled();
  assert.ok(says().includes("Couldn't save that change: the board was busy. Try again."));
  assert.deepEqual(world.calls.filter((c) => c[0] === "label").at(-1), ["label", "t1", "corral.task=a"]);
  assert.equal(v.board.tasks[0].agents.length, 1);
  v.startNotes(v.task("a"));
  v.notesEdit.state.set_value("old, and new");
  v.saveNotes(cx); await settled();
  assert.ok(says().includes("your text is kept"));
  await fs.rm(LOCK());
  v.startNotes(v.task("a"));
  assert.equal(v.notesEdit.state.value(), "old, and new");
  v.saveNotes(cx); await settled();
  assert.equal((await disk()).tasks[0].notes, "old, and new");
});

test("the board's own bookkeeping fails quietly", async () => {
  const { v, says } = await board(task("a"));
  world.terminals = [{ address: "t1", state: "live", title: "x", labels: { "corral.task": "a" }, report: { app: "claude-code" } }];
  await fs.symlink(`other:${Date.now() + 5000}:x`, LOCK());
  await v.adopt();
  assert.ok(!says().includes("Couldn't save"));
  await fs.rm(LOCK());
  await v.adopt();
  assert.equal((await disk()).tasks[0].agents[0].address, "t1");
});

test("saving, cancelling or closing the notes box never drops what an agent added", async () => {
  const add = () => outside((b) => { b.tasks[0].notes += "\nagent"; });
  const { v, cx, settled } = await board(task("a", { notes: "old" }));
  const open = (value) => { v.startNotes(v.task("a")); if (value) v.notesEdit.state.set_value(value); return v.notesEdit; };
  open("mine"); await add(); v.saveNotes(cx); await settled();
  assert.equal((await disk()).tasks[0].notes, "mine\nagent");
  open(); await add(); await v.store.load(); v.saveNotes(cx); await settled(); // nothing typed
  assert.equal((await disk()).tasks[0].notes, "mine\nagent\nagent");
  let ed = open("typed"); await add(); v.cancelNotes(ed, cx); await settled();
  assert.equal((await disk()).tasks[0].notes, "mine\nagent\nagent\nagent");
  await v.store.load();
  ed = open("typed"); await add(); v.saveNotes(cx, ed); v.cancelNotes(ed, cx); await settled(); // saved by the blur first
  assert.equal((await disk()).tasks[0].notes, "mine\nagent\nagent\nagent\nagent");
});

test("cancelling a note whose save failed leaves the notes as they were", async () => {
  const { v, cx, settled } = await board(task("a", { notes: "old" }));
  await fs.symlink(`other:${Date.now() + 1000}:x`, LOCK());
  v.startNotes(v.task("a"));
  const ed = v.notesEdit;
  ed.state.set_value("typed");
  v.saveNotes(cx); v.cancelNotes(ed, cx);
  await sleep(3500);
  await fs.rm(LOCK(), { force: true });
  await settled();
  assert.equal((await disk()).tasks[0].notes, "old");
  assert.equal(v.unsaved.size, 0);
});

test("a column an agent just moved a task into isn't deleted", async () => {
  const { v, cx, settled } = await board(task("a"));
  await outside((b) => { b.tasks[0].column = "parked"; });
  v.columnAction("delete", "parked", cx); await settled();
  assert.ok((await disk()).columns.some((c) => c.id === "parked"));
});

// ---- agents, their labels and rows ----

const busy = () => fs.symlink(`other:${Date.now() + 8000}:x`, LOCK());
const free = () => fs.rm(LOCK(), { force: true });
const rows = async () => Object.fromEntries((await disk()).tasks.map((t) => [t.id, t.agents.map((r) => r.address)]));
const last = (address) => world.calls.filter((c) => c[0] === "label" && c[1] === address).at(-1)?.[2];
const live = (address, on, more = {}) => ({ address, state: "live", title: "x", labels: on ? { "corral.task": on } : {}, report: { app: "claude-code" }, ...more });
const idle = async (v) => { while (v.working) await sleep(10); };
function drag(v, cx, address, from, to) { v.press = { kind: "agent", id: address, from }; v.over = to; v.drop(cx); v.press = v.over = null; }

test("a failed drag doesn't take the label from a later one that worked", async () => {
  const { v, cx } = await board(task("A", { agents: [{ address: "t1" }] }), task("B"));
  world.agents = [{ address: "t1", app: "claude-code", title: "x" }];
  world.terminals = [live("t1", "A")];
  await busy();
  drag(v, cx, "t1", "A", { task: "B" });
  await sleep(2900);
  v.store.queue(() => free()); // the first gives up, then the lock is free for the second
  drag(v, cx, "t1", "A", { task: "B" });
  await idle(v);
  assert.deepEqual(await rows(), { A: [], B: ["t1"] });
  assert.equal(last("t1"), "corral.task=B");
  world.terminals = [live("t1", "B")];
  await v.adopt();
  assert.deepEqual(await rows(), { A: [], B: ["t1"] });
});

test("a failed drag alone puts the old label back, even with an old row elsewhere", async () => {
  const { v, cx } = await board(task("old", { agents: [{ address: "t1" }] }), task("A", { agents: [{ address: "t1" }] }), task("B"));
  world.agents = [{ address: "t1", app: "claude-code", title: "x" }];
  world.terminals = [live("t1", "A")];
  await busy();
  drag(v, cx, "t1", "A", { task: "B" });
  await idle(v);
  assert.equal(last("t1"), "corral.task=A");
});

test("taking an old row off a card never touches the label of the agent's real one", async () => {
  const { v, cx } = await board(task("A", { agents: [{ address: "t1" }] }), task("B", { agents: [{ address: "t1" }] }));
  v.terms = new Map([["t1", live("t1", "B")]]);
  for (const hold of [busy, free]) {
    await hold();
    v.unlist("A", "t1", cx);
    await idle(v);
    assert.equal(last("t1"), undefined);
  }
  assert.deepEqual(await rows(), { A: [], B: ["t1"] });
});

test("a rejoin queued behind a failing drag adds no second row", async () => {
  const { v, cx } = await board(task("A", { agents: [{ address: "t1" }] }), task("B"));
  world.agents = [{ address: "t1", app: "claude-code", title: "x" }];
  world.terminals = [live("t1", "A")];
  await busy();
  drag(v, cx, "t1", "A", { task: "B" });
  const h = v.holds.get("t1");
  v.holds.delete("t1"); // the check looked just before the drag was asked for
  world.terminals = [live("t1", "B")];
  v.store.queue(() => free()); // after the drag gave up
  const joined = v.adopt();
  v.holds.set("t1", h);
  await joined; await idle(v);
  assert.deepEqual(await rows(), { A: ["t1"], B: [] });
});

test("an agent on a card that lost its label gets it back; one taken off by hand stays off", async () => {
  const { v, cx } = await board(task("A", { agents: [{ address: "t1", session: "S", started: 5000 }, { address: "t3", started: 5000 }, { address: "t5", started: 5000 }] }));
  world.terminals = [live("t1", null, { created_ms: 4000 }), live("t3", "A"), live("t5", null, { created_ms: 900000 })];
  await v.adopt(); await idle(v);
  assert.equal(last("t1"), "corral.task=A");
  assert.equal(last("t5"), undefined); // another terminal, with an old address
  v.terms = new Map(world.terminals.map((x) => [x.address, x]));
  v.unlist("A", "t3", cx); await idle(v);
  assert.equal(last("t3"), "corral.task=");
  for (const shown of ["A", null]) { world.terminals = [live("t3", shown)]; await v.adopt(); await idle(v); } // before and after Herdr shows it
  assert.equal(last("t3"), "corral.task=");
  assert.deepEqual(await rows(), { A: ["t1", "t5"] });
});

test("a resumed agent whose label call failed is labelled at the next check", async () => {
  const { v } = await board(task("A", { agents: [{ address: "t1", session: "S", app: "claude-code" }] }));
  world.terminals = [live("t2", null)];
  world.agents = [{ address: "t2", app: "claude-code" }];
  v.sessionOf = () => ({ session: "S", cwd: null, app: "claude-code" });
  await v.adopt(); await idle(v);
  assert.deepEqual(await rows(), { A: ["t2"] });
  world.calls.length = 0;
  v.sent.clear(); // as if that call had failed, a while ago
  await v.adopt(); await idle(v);
  assert.equal(last("t2"), "corral.task=A");
});

test("closing the popup waits for the saves under way", async () => {
  const { v, cx } = await board(task("a"));
  world.overlay = "o1";
  v.closePopup();
  assert.deepEqual(world.closed, ["o1"]); // nothing to wait for
  world.closed.length = 0;
  let atClose;
  world.beforeWrite = () => sleep(100);
  v.change((b) => v.place(b, "a", "doing", Infinity), cx);
  v.goTo({ pane: "p1" });
  assert.deepEqual(world.closed, []);
  while (!world.closed.length) await sleep(5);
  atClose = [(await disk()).tasks[0].column, await locked()];
  assert.deepEqual(atClose, ["doing", null]);
  assert.deepEqual(world.notes, []);
});

test("a busy lock can't keep the popup open, and the lost change is told", async () => {
  const { v, cx } = await board(task("a"));
  world.overlay = "o1";
  await busy();
  const at = Date.now();
  for (let i = 0; i < 3; i++) v.change((b) => v.place(b, "a", "doing", Infinity), cx);
  await v.closePopup();
  assert.ok(Date.now() - at < 4600);
  assert.deepEqual(world.closed, ["o1"]);
  assert.match(world.notes[0].body, /the board was busy/);
  await v.close();
});

test("a title or a name that couldn't be saved is back in its box", async () => {
  const { v, cx, says } = await board(task("a"));
  const type = (kind, id, value, fresh) => { v.startRename(kind, id, "", fresh); v.rename.state.set_value(value); v.finishRename(cx); };
  await busy();
  type("new", "todo", "First"); type("new", "todo", "Second"); type("task", "a", "Renamed"); type("column", "todo", "Backlog");
  await idle(v);
  assert.ok(says().includes("what you typed is kept"));
  assert.equal(v.board.tasks.length, 1);
  await free();
  v.startRename("task", "a", "a");
  assert.equal(v.rename.state.value(), "Renamed");
  v.finishRename(cx);
  v.startRename("column", "todo", "To do");
  assert.equal(v.rename.state.value(), "Backlog");
  v.cancelRename(cx);
  for (const want of ["First", "Second"]) { v.addTask("doing", cx); assert.equal(v.rename.state.value(), want); v.finishRename(cx); }
  v.addTask("doing", cx);
  assert.equal(v.rename.state.value(), ""); // each once
  v.cancelRename(cx);
  await idle(v);
  assert.deepEqual((await disk()).tasks.map((t) => t.title).sort(), ["First", "Renamed", "Second"]);
});

test("a column that couldn't be added takes its name box with it, not the name", async () => {
  const { v, cx } = await board(task("a"));
  await busy();
  v.columnAction("add", "todo", cx);
  v.rename.state.set_value("Ideas");
  await idle(v);
  assert.equal(v.rename, null);
  await free();
  v.columnAction("add", "todo", cx);
  assert.equal(v.rename.state.value(), "Ideas");
  await idle(v); // or its last save lands in the next test
});

// ---- the log ----

const log = async (old = "") => (await fs.readFile(`${DIR()}/log${old}.jsonl`, "utf8").catch(() => "")).split("\n").filter(Boolean).map((l) => JSON.parse(l));

test("the log says what you did, undid and redid, and whose change that was; bookkeeping isn't in it", async () => {
  const s = await fresh(task("a"), task("b"));
  await s.change((b) => { b.tasks[0].notes = "secret $(touch x) `y`"; });
  await s.change((b) => { b.tasks[0].title = "it's \"$HOME\" \\n `id`\nEOF"; });
  await s.change((b) => { b.tasks[0].agents.push({ address: "t1", session: "s" }); }, { auto: true });
  await outside((b) => { b.tasks[1].column = "doing"; b.tasks[1].by = by(); });
  await outside((b) => { b.tasks[1].title = "by hand"; });
  await s.load();
  await s.undo(); await s.undo(); await s.undo(); await s.redo(); await s.redo();
  await s.change(() => {});
  const all = await log();
  assert.ok(all.every((e) => e.by === "person" && Math.abs(e.at - Date.now()) < 60000));
  const codeDid = { who: "Claude Code", address: "t4" };
  const name = "it's \"$HOME\" \\n `id` EOF";
  // The two outside changes were read at once, so they are one step.
  assert.deepEqual(all.map(({ at, by, title, ...e }) => e), [
    { what: "note_added", task: "a" },
    { what: "renamed", task: "a", from: "a", to: name },
    { undid: codeDid, what: "moved", task: "b", from: "In progress", to: "To do" },
    { undid: codeDid, what: "renamed", task: "b", from: "by hand", to: "b" },
    { undid: "person", what: "renamed", task: "a", from: name, to: "a" },
    { undid: "person", what: "notes_edited", task: "a" },
    { redid: "person", what: "note_added", task: "a" },
    { redid: "person", what: "renamed", task: "a", from: "a", to: name },
  ]);
  assert.ok(!JSON.stringify(all).includes("secret"));
});

test("a log that can't be written fails no save; a full one is put aside by the next", async () => {
  const s = await fresh(task("a"));
  await fs.mkdir(`${DIR()}/log.jsonl`);
  assert.equal(await s.change((b) => { b.tasks[0].title = "x"; }), true);
  await fs.rmdir(`${DIR()}/log.jsonl`);
  await fs.writeFile(`${DIR()}/log.jsonl`, `${"x".repeat(512 * 1024)}\n`);
  await s.change((b) => { b.tasks[0].title = "y"; });
  await s.change((b) => { b.tasks[0].title = "z"; });
  assert.deepEqual((await log()).map((e) => e.to), ["z"]);
  assert.match(await fs.readFile(`${DIR()}/log.1.jsonl`, "utf8"), /^x+\n\{.*"to":"y".*\}\n$/);
});

test("many log lines at once, from several boards: each stays whole", async () => {
  await fresh(task("a"));
  const boards = await Promise.all(Array.from({ length: 8 }, async () => { const s = new Store(sleep); await s.load(); return s; }));
  const lines = (n) => Array.from({ length: 30 }, (_x, i) => JSON.stringify({ n, i, pad: "é☃".repeat(120) }));
  await Promise.all(boards.map((s, n) => s.log(lines(n))));
  const all = await log();
  assert.equal(all.length, 240);
  for (let n = 0; n < 8; n++) assert.deepEqual(all.filter((x) => x.n === n).map((x) => x.i), Array.from({ length: 30 }, (_x, i) => i));
});

// ---- a card's links ----

const key = (v, cx, ...keys) => { for (const k of keys) v.key({ keystroke: k }, cx); };

test("a card shows its links; keeping one an agent mentioned and taking it off are undo steps", async () => {
  const pr = "https://git.example.com/projects/P/repos/web/pull-requests/7";
  const { v, cx, says, settled } = await board(task("a", { links: ["https://x.example.com/browse/SHOP-306", "file:///etc/passwd", 5], agents: [{ address: "t1", name: "old", links: [{ u: pr, at: Date.now() }] }] }));
  assert.ok(says().includes("SHOP-306"));
  assert.ok(!says().includes("passwd"));
  v.setLink("a", `${pr}/overview`, true, cx); await settled();
  v.setLink("a", `${pr}/diff`, true, cx); await settled();
  assert.deepEqual((await disk()).tasks[0].links.slice(-1), [pr]);
  assert.ok(says().includes("web #7"));
  assert.equal(v.store.history.length, 1);
  v.setLink("a", "javascript:alert(1)", true, cx); await settled();
  assert.equal(v.store.history.length, 1);
  await v.store.undo();
  assert.equal((await disk()).tasks[0].links.length, 3);
  await v.store.redo();
  v.setLink("a", pr, false, cx); await settled();
  assert.deepEqual((await log()).map((e) => e.what), ["linked", "unlinked", "linked", "unlinked"]);
});

test("links by key: p and a digit opens, x takes off; on a picked agent, keeps", async () => {
  const pr = (n) => `https://github.com/o/web/pull/${n}`;
  const { v, cx, says, settled } = await board(task("a", { links: [pr(1), pr(2)], agents: [{ address: "t1", name: "old", links: [pr(3)] }] }));
  const opened = [];
  world.exec = (cmd, args) => { if (cmd !== "open") return undefined; opened.push(args[0]); return Promise.resolve({ code: 0, stdout: "", stderr: "" }); };
  v.sel = { c: 1, i: 0 };
  key(v, cx, "p");
  assert.ok(says().includes("Open:|1 web #1|2 web #2"));
  key(v, cx, "2");
  assert.deepEqual(opened, [pr(2)]);
  key(v, cx, "p", "x", "1"); await settled();
  assert.deepEqual((await disk()).tasks[0].links, [pr(2)]);
  key(v, cx, "enter", "p", "1"); await settled();
  assert.deepEqual((await disk()).tasks[0].links, [pr(2), pr(3)]);
  assert.equal(v.pickAgent, 0);
  assert.ok(says().includes("on card"));
  key(v, cx, "p", "1"); await settled();
  assert.deepEqual((await disk()).tasks[0].links, [pr(2)]);
  key(v, cx, "p", "escape", "1");
  assert.deepEqual(opened, [pr(2), pr(3)]);
});

const PRE = "Read your card first: `corral show a` (manual: `corral --skill`). If no task follows, only tell me where it stands.\n";
async function form(code = 0, machine = null) {
  const x = await board(task("a", { notes: "the notes" }));
  const calls = [];
  world.spaces = [{ id: "s", name: "s", machine, active: true }, { id: "far", name: "far", machine: "far" }];
  world.exec = (cmd, args) => {
    if (cmd === "herdr-app") { calls.push(JSON.parse(args[2])); return Promise.resolve({ code: 0, stdout: '{"terminal":"t9"}', stderr: "" }); }
    return args[1] === "command -v corral" ? Promise.resolve({ code, stdout: "", stderr: "" }) : undefined;
  };
  x.v.openTask(x.v.task("a"), x.cx, "launch"); await sleep(20);
  Object.assign(x.v.launch, { agent: "__custom", custom: { value: () => "claude" } });
  return { ...x, calls, L: x.v.launch };
}

test("the launch form's first message starts with where the card is, to edit, send alone or clear", async () => {
  for (const [typed, want] of [[(v) => v, PRE.trim()], [(v) => `${v}Fix it`, `${PRE}Fix it`], [() => "", undefined], [() => "Only this", "Only this"]]) {
    const { v, cx, calls, L } = await form();
    assert.equal(L.msg.value(), PRE);
    L.msg.set_value(typed(L.msg.value()));
    await v.doLaunch(v.task("a"), cx);
    assert.equal(calls[0].task, want);
    assert.deepEqual((await log()).map((e) => [e.what, e.agent]), [["agent_joined", "t9"]]);
  }
});

test("without the corral command, or on another machine, the first message starts empty", async () => {
  assert.equal((await form(1)).L.msg.value(), "");
  assert.equal((await form(0, "far")).L.msg.value(), "");
  const { v, cx, L } = await form();
  v.setSpace("far", cx);
  assert.equal(L.msg.value(), "");
  v.setSpace("s", cx);
  assert.equal(L.msg.value(), PRE);
  L.msg.set_value(`${PRE}mine`);
  v.setSpace("far", cx);
  assert.equal(L.msg.value(), `${PRE}mine`); // the person's own by now
});

test("a cleared or typed first message isn't filled in again; a reopened form starts over", async () => {
  const { v, cx, L } = await form();
  L.msg.set_value("");
  v.setSpace("far", cx); v.setSpace("s", cx);
  assert.equal(L.msg.value(), "");
  v.openTask(v.task("a"), cx, "launch"); // closes it
  assert.equal(v.launch, null);
  v.openTask(v.task("a"), cx, "launch");
  assert.equal(v.launch.msg.value(), PRE);
  // Typed before the check for the command came back.
  v.openTask(v.task("a"), cx, "launch");
  v.corral = false;
  v.openTask(v.task("a"), cx, "launch");
  v.launch.msg.set_value("quick");
  await sleep(20);
  assert.equal(v.launch.msg.value(), "quick");
});

// ---- an event's cx ends with its handler; a resume and a launch that may have worked ----

// Herdr refuses an event's cx once its handler returned. Notes every late use in `late`.
const late = [];
function event(cx) {
  let live = true;
  const names = ["notify", "spawn", "stop_propagation", "sleep", "focus_handle"];
  const ev = Object.fromEntries(names.map((k) => [k, (...a) => { if (!live) { late.push(`${k}: ${new Error().stack.split("\n")[2].trim()}`); throw new Error("stale context"); } return cx[k]?.(...a); }]));
  return { ev, end: () => { live = false; } };
}
const fire = (cx, fn) => { const { ev, end } = event(cx); try { return fn(ev); } finally { end(); } };

const full = () => [task("a", { links: ["https://github.com/o/r/pull/1"], notes: "n", agents: [{ address: "t1", name: "live", links: ["https://github.com/o/r/pull/2"] }, { address: "t2", name: "old", session: "s", started: 1 }] }), task("b", { column: "done" })];
async function busyBoard() {
  const x = await board(...full());
  await outside((b) => { b.archive = [{ ...task("z"), archived: 5 }]; });
  await x.v.store.load();
  world.spaces = [{ id: "s", name: "s", active: true, tabs: [] }, { id: "s2", name: "s2", tabs: [] }];
  world.agents = [{ address: "t1", app: "claude-code", title: "x", space: "s", status: "done" }, { address: "t3", app: "codex", title: "inbox", space: "s", status: "idle" }];
  world.terminals = [{ ...live("t1", "a") }, { ...live("t3", null), labels: {} }];
  world.exec = (cmd, args) => (cmd === "herdr-app" ? Promise.resolve({ code: 0, stdout: '{"terminal":"t9"}', stderr: "" }) : ["open", "xdg-open"].includes(cmd) || args[1] === "command -v corral" ? Promise.resolve({ code: 0, stdout: "", stderr: "" }) : undefined);
  return x;
}
const views = {
  card: () => {},
  picked: (v) => { v.sel = { c: 1, i: 0 }; v.pickAgent = 0; },
  form: (v, cx) => { v.sel = { c: 1, i: 0 }; v.openTask(v.task("a"), cx, "launch"); v.launch.worktree = true; },
  menus: (v) => { v.cardMenu = "a"; v.colMenu = "todo"; },
  editing: (v) => { v.startNotes(v.task("a")); },
  asking: (v) => { v.ask("Sure?", () => {}, { never: true }); v.alert = "x"; },
  archive: (v) => { v.archiveView = { i: 0 }; },
  naming: (v) => { v.startRename("task", "a", "a"); },
  waiting: (v, cx) => { v.startWait("a", cx); v.waitEdit.boxes[1].set_value("today"); v.board.tasks[1].column = "todo"; v.board.tasks[1].wait = { for: "x", since: 1, until: "2020-01-01" }; },
};

test("no handler uses its event's cx after it returned", async () => {
  const seen = new Set();
  const stray = (e) => late.push(String(e?.stack ?? e));
  process.on("unhandledRejection", stray);
  late.length = 0;
  let fired = 0;
  for (const [name, set] of Object.entries(views)) {
    for (let i = 0, n = 1; i < n; i++) {
      boxes.length = 0;
      const { v, cx } = await busyBoard();
      set(v, cx);
      v.render(cx);
      const all = [...handlers(v.render(cx)), ...boxes.flatMap((b) => Object.entries(b.on_).flatMap(([k, fns]) => fns.map((fn) => [k, fn])))];
      n = all.length;
      const [on, fn] = all[i];
      const code = `${name} ${on} ${fn}`;
      if (seen.has(code)) continue; // the same handler on another element
      seen.add(code);
      const e = { position: { x: 5, y: 5 }, bounds: { x: 0, y: 0, width: 9, height: 9 }, delta: { x: 0, y: 1 }, click_count: 1, width: 9, height: 9, pressed_button: "left", modifiers: {}, keystroke: "escape" };
      fire(cx, (ev) => fn(on === "on_hover" ? true : e, ev));
      fired++;
      await sleep(15);
      await idle(v);
    }
  }
  for (const k of ["a", "enter", "p", "x", "d", "u", "U", "n", "e", "i", "m", "space", "t", "c", "w", "A", "X", "s", "?", "/", "1", "L", "J", "escape"]) for (const more of [[], ["enter"], ["y"], ["1"], ["r"]]) {
    const { v, cx } = await busyBoard();
    v.sel = { c: 1, i: 0 };
    for (const x of [k, ...more]) { v.render(cx); fire(cx, (ev) => v.key({ keystroke: x }, ev)); }
    await sleep(5);
    await idle(v);
  }
  process.off("unhandledRejection", stray);
  assert.deepEqual(late, []);
  assert.ok(fired > 60, `only ${fired}`);
});

const TAB = (fn) => { const calls = []; world.exec = (cmd, args) => { if (cmd !== "herdr-app") return undefined; calls.push(JSON.parse(args[2])); return fn(calls.length); }; return calls; };
const opened = (t = "t9") => Promise.resolve({ code: 0, stdout: JSON.stringify({ terminal: t }), stderr: "" });
const ended = () => task("a", { agents: [{ address: "t1", name: "old", session: "s", app: "claude-code", started: 1 }] });
const at1 = async () => (await disk()).tasks[0].agents[0];

test("a resume claims its row first, so two windows start one agent; the claim isn't a step or in the log", async () => {
  const { v, cx } = await board(ended());
  world.spaces = [{ id: "s", name: "s", active: true, tabs: [] }];
  const w = new Board();
  w.init(null, cx); await w.ready;
  let during;
  const calls = TAB(async () => { during = await at1(); await sleep(50); return opened(); });
  await Promise.all([v.revive("a", v.task("a").agents[0], cx), w.revive("a", w.task("a").agents[0], cx)]);
  assert.equal(calls.length, 1);
  assert.match(during.resuming, /^\d+:/);
  const row = await at1();
  assert.deepEqual([row.address, "resuming" in row], ["t9", false]);
  assert.deepEqual((await log()).map((e) => e.what), ["agent_resumed"]);
  const one = v.store.history.length ? v : w;
  await one.store.load();
  assert.equal(one.store.history.length, 1);
  await one.store.undo();
  assert.deepEqual([(await at1()).address, "resuming" in await at1()], ["t1", false]);
  assert.equal(await one.store.undo(), null);
  assert.equal(typeof await one.store.redo(), "object");
  assert.equal((await at1()).address, "t9");
});

test("undoing past a claim: the step before it can still be undone", async () => {
  const s = await fresh(ended());
  await s.change((b) => { b.tasks[0].title = "one"; });
  await s.change((b) => { b.tasks[0].title = "two"; });
  await s.change((b) => { b.tasks[0].agents[0].resuming = `${Date.now()}:x`; }, { auto: true });
  assert.equal(typeof await s.undo(), "object");
  assert.deepEqual([(await disk()).tasks[0].title, "resuming" in await at1()], ["one", false]);
  const r = await s.undo();
  assert.equal(typeof r, "object", String(r));
  assert.equal((await disk()).tasks[0].title, "a");
});

test("a resume that failed for sure lets its claim go; one that may have started keeps it", async () => {
  for (const [answer, says_, kept] of [[() => Promise.resolve({ code: 1, stdout: '{"error":"no such space"}', stderr: "" }), "Couldn't resume: no such space", false],
    [() => Promise.reject(new Error("timed out")), "The agent may have started: timed out", true], [() => Promise.resolve({ code: 0, stdout: "", stderr: "" }), "may have started", true]]) {
    const { v, cx, says } = await board(ended());
    world.spaces = [{ id: "s", name: "s", active: true, tabs: [] }];
    const calls = TAB(answer);
    await v.revive("a", v.task("a").agents[0], cx);
    assert.ok(says().includes(says_), says());
    assert.equal("resuming" in await at1(), kept);
    assert.equal(says().includes("starting…"), kept);
    await v.revive("a", v.task("a").agents[0], cx);
    assert.equal(calls.length, kept ? 1 : 2);
  }
});

test("a conversation that runs or is starting isn't resumed, whatever the label says; a claim runs out", async () => {
  const cases = [
    [{ ...live("t1", null), labels: {} }, {}, "t1 still runs"],
    [{ ...live("t1", "b") }, {}, "t1 still runs"],
    [{ address: "t1", state: "live", labels: { "corral.task": "a" } }, { started: Date.now() - 5000 }, "started a moment ago"],
    [{ ...live("t1", null), labels: {}, created_ms: 9e6 }, {}, null], // another terminal with the old address
    [null, { resuming: `${Date.now() - 5000}:x` }, "being resumed already"],
    [null, { resuming: `${Date.now() - 95000}:x` }, null],
  ];
  for (const [term, more, why] of cases) {
    const t = ended();
    Object.assign(t.agents[0], more);
    const { v, cx, says } = await board(t, task("b"));
    world.spaces = [{ id: "s", name: "s", active: true, tabs: [] }];
    world.terminals = term ? [term] : [];
    const calls = TAB(() => opened());
    await v.revive("a", v.task("a").agents[0], cx);
    assert.equal(calls.length, why ? 0 : 1, String(why));
    if (why) assert.ok(says().includes(why), says());
  }
});

test("a launch that may have worked isn't repeated by Enter, only by a y", async () => {
  const { v, cx, says, L } = await form();
  const calls = TAB((n) => (n === 1 ? Promise.reject(new Error("timed out")) : opened()));
  L.msg.emit("submit", {}, cx); await sleep(20);
  assert.ok(says().includes("The agent may have started: timed out"));
  L.msg.emit("submit", {}, cx); await sleep(20);
  assert.ok(says().includes("Launch another one?"));
  key(v, cx, "enter"); L.msg.emit("submit", {}, cx); await sleep(20);
  assert.equal(calls.length, 1);
  key(v, cx, "n", "enter"); await sleep(20);
  assert.equal(calls.length, 1);
  assert.ok(says().includes("Launch another one?"));
  key(v, cx, "y"); await sleep(50); await idle(v);
  assert.equal(calls.length, 2);
  assert.deepEqual((await disk()).tasks[0].agents.map((r) => r.address), ["t9"]);
});

test("a launch refused for sure can be repeated at once", async () => {
  const { v, cx, L } = await form();
  const calls = TAB((n) => (n === 1 ? Promise.resolve({ code: 1, stdout: '{"error":"no"}', stderr: "" }) : opened()));
  L.msg.emit("submit", {}, cx); await sleep(20);
  assert.equal(L.error, "no");
  L.msg.emit("submit", {}, cx); await sleep(50); await idle(v);
  assert.equal(calls.length, 2);
});

test("a task you restore no longer says who archived it", async () => {
  const { v, cx, says, settled } = await board();
  await outside((b) => { b.archive = [{ ...task("z"), archived: 5, by: by({ what: "archived" }) }]; });
  await v.store.load();
  v.restore("z", cx); await settled();
  assert.ok(says().includes("z") && !says().includes("(t4)"));
  assert.deepEqual((await log()).map((e) => [e.what, e.by]), [["restored", "person"]]);
});

test("odd entries in the archive and the links stop nothing and stay", async () => {
  const odd = ["junk", null, 5, { title: "no id" }];
  const { v, cx, says, settled } = await board(task("a", { links: [5, "file:///x", "https://x.example.com/ok"] }), task("b"));
  await outside((b) => { b.archive = [...odd]; });
  await v.store.load();
  v.setLink("a", "https://y.example.com", true, cx); await settled();
  v.shelve(v.task("b"), cx); await settled();
  v.archiveView = { i: 0 }; says(); v.archiveView = null;
  v.restore("b", cx); await settled();
  const b = await disk();
  assert.deepEqual(b.archive, odd);
  assert.deepEqual(b.tasks[0].links, [5, "file:///x", "https://x.example.com/ok", "https://y.example.com"]);
  v.setLink("a", "https://x.example.com/ok", false, cx); await settled();
  assert.deepEqual((await disk()).tasks[0].links, [5, "file:///x", "https://y.example.com"]);
  assert.deepEqual((await log()).map((e) => e.what), ["linked", "archived", "restored", "unlinked"]);
});

test("one GitHub PR, however it is written, is one link", async () => {
  const { v, cx, settled } = await board(task("a", { links: ["https://github.com/Own/Repo/pull/3"], agents: [{ address: "t1", links: ["https://github.com/own/repo/pull/3"] }] }));
  v.setLink("a", "http://www.github.com/own/repo/pull/3/files", true, cx); await settled();
  assert.equal((await disk()).tasks[0].links.length, 1);
  v.sel = { c: 1, i: 0 }; v.render(cx);
  key(v, cx, "enter", "p", "1"); await settled(); // it is on the card: taken off
  assert.equal((await disk()).tasks[0].links, undefined);
});

// ---- what a card waits for ----

const DAY = 86400000;
const waitOn = async (id = "a") => (await disk()).tasks.find((t) => t.id === id).wait;
const onDay = (n) => parseDay(`+${n}d`, dayOf(Date.now()));
const type = (v, why, day) => { if (why != null) v.waitEdit.boxes[0].set_value(why); if (day != null) v.waitEdit.boxes[1].set_value(day); };
const until = (n) => ({ for: "", since: 1, until: n });

test("a card says what it waits for; a malformed wait is as none, and stays", async () => {
  const long = Date.now() - 12 * DAY - 1000;
  const { v, cx, says, settled } = await board(task("a", { column: "others", wait: { for: "Ana: PR 12", since: long, until: onDay(1) } }),
    task("b", { wait: 5 }), task("c", { wait: { for: 7, until: "2026-02-31" } }), task("d", { wait: "x" }), task("e", { wait: [] }));
  assert.match(says(), /Ana: PR 12 · waiting 12d ·\|check \d+ \w+ \(tomorrow\)/);
  assert.deepEqual(["2026-12-22", "2026-12-23", "2027-01-08", "2026-12-21", "2026-12-20"].map((d) => away(d, "2026-12-22")), ["today", "tomorrow", "in 17d", "yesterday", "2d ago"]);
  assert.ok(!says().includes("Check now"));
  v.change((b) => { b.tasks[1].title = "B"; }, cx); await settled();
  assert.deepEqual([await waitOn("b"), await waitOn("c")], [5, { for: 7, until: "2026-02-31" }]);
});

test("Check now: the due cards, oldest first; not in Done, and over at midnight", async () => {
  const { v, cx, says } = await board(task("a", { wait: until(onDay(0)) }), task("b", { column: "others", wait: until("2020-01-05") }), task("c", { column: "done", wait: until("2020-01-01") }), task("d", { wait: until(onDay(1)) }));
  assert.match(says(), /Check now\|\|?b\|check was 5 Jan 2020 \(\d+d ago\)\|a\|due today/);
  const now = Date.now();
  assert.deepEqual(v.due(now + DAY).map((t) => t.id), ["b", "a", "d"]);
  v.filter = "zzz"; v.spaceFilter = "s9"; v.archiveView = { i: 0 };
  v.showCard(v.task("b"), cx); v.render(cx);
  assert.deepEqual([v.filter, v.spaceFilter, v.archiveView, v.cols[v.sel.c].items[v.sel.i].id, v.task("b").column], ["", null, null, "b", "others"]);
  v.filter = "b";
  v.showCard(v.task("b"), cx);
  assert.equal(v.filter, "b"); // it doesn't hide the card
});

test("w edits it: Enter saves, a new date keeps since, empty boxes take it off; each is an undo step", async () => {
  const { v, cx, says, settled } = await board(task("a"));
  v.sel = { c: 1, i: 0 };
  key(v, cx, "w"); type(v, " Ana:  logo ", "+3d"); v.waitEdit.boxes[0].emit("submit", {}, cx); await settled();
  const first = await waitOn();
  assert.deepEqual([first.for, first.until], ["Ana: logo", onDay(3)]);
  assert.equal((await disk()).tasks[0].updated, 1);
  assert.ok(says().includes("Ana: logo"));
  await sleep(5);
  key(v, cx, "w"); type(v, null, "tomorrow"); v.saveWait(cx); await settled();
  assert.deepEqual(await waitOn(), { ...first, until: onDay(1) });
  key(v, cx, "w"); type(v, "Ben", null); v.saveWait(cx); await settled();
  assert.ok((await waitOn()).since > first.since);
  key(v, cx, "w"); type(v, "", ""); v.saveWait(cx); await settled();
  assert.equal(await waitOn(), undefined);
  assert.equal(v.store.history.length, 4);
  await v.store.undo();
  assert.equal((await waitOn()).for, "Ben");
  assert.deepEqual((await log()).map(({ what, from, to }) => [what, from, to]), [["wait_set", undefined, onDay(3)], ["wait_changed", onDay(3), onDay(1)], ["wait_changed", undefined, undefined], ["wait_cleared", undefined, undefined], ["wait_set", undefined, onDay(1)]]);
  assert.doesNotMatch(JSON.stringify(await log()), /Ana|Ben|logo/);
});

test("a date that can't be read keeps the box open and says so; esc asks before typed text goes", async () => {
  const { v, cx, says, settled } = await board(task("a"), task("b"));
  v.startWait("a", cx); type(v, "x", "someday"); v.saveWait(cx);
  assert.ok(says().includes("Can't read \"someday\""));
  const ed = v.waitEdit;
  v.startWait("b", cx); // another card's: the text is kept
  assert.ok(says().includes("your text is kept"));
  v.cancelWait(v.waitEdit, cx);
  v.startWait("a", cx);
  assert.notEqual(v.waitEdit, ed);
  assert.deepEqual(v.waitEdit.boxes.map((s) => s.value()), ["x", "someday"]);
  v.waitEdit.boxes[1].emit("focus", {}, cx);
  key(v, cx, "escape");
  assert.ok(says().includes("Discard what you typed?"));
  v.inputs.clear(); // the board has the keyboard for the answer
  key(v, cx, "n"); assert.ok(v.waitEdit);
  key(v, cx, "escape", "y"); assert.equal(v.waitEdit, null);
  v.startWait("a", cx); key(v, cx, "escape"); assert.equal(v.waitEdit, null); // nothing typed
  await settled();
  assert.equal(await waitOn(), undefined);
});

test("going from one box to the other saves nothing; clicking away saves", async () => {
  const { v, cx } = await board(task("a"));
  v.startWait("a", cx);
  const [why, day] = v.waitEdit.boxes;
  why.emit("focus", {}, cx); type(v, "x", null);
  key(v, cx, "down"); assert.equal(v.lastBox, day);
  why.emit("blur", {}, cx); day.emit("focus", {}, cx); await idle(v);
  key(v, cx, "up"); assert.equal(v.lastBox, why);
  assert.ok(v.waitEdit);
  day.emit("blur", {}, cx);
  assert.equal(v.working, 1); // closing the popup would wait
  await idle(v);
  assert.equal(v.waitEdit, null);
  assert.equal((await waitOn()).for, "x");
});

test("what couldn't be saved is back in the boxes; what an agent set meanwhile stays", async () => {
  const { v, cx, says, settled } = await board(task("a"));
  await fs.symlink(`other:${Date.now() + 5000}:x`, LOCK());
  v.startWait("a", cx); type(v, "x", "+2d"); v.saveWait(cx); await settled();
  assert.ok(says().includes("your text is kept"));
  await free();
  await outside((b) => { b.tasks[0].wait = { for: "agent", since: 5, until: "2030-01-01" }; });
  await v.store.load();
  v.startWait("a", cx);
  assert.deepEqual(v.waitEdit.boxes.map((s) => s.value()), ["x", "+2d"]);
  type(v, null, ""); v.saveWait(cx); await settled();
  const w = await waitOn();
  assert.deepEqual([w.for, w.until], ["x", "2030-01-01"]);
});

test("cancelling a wait that was saved already puts the old one back", async () => {
  const old = { for: "old", since: 5, until: null };
  const { v, cx, settled } = await board(task("a", { wait: old }));
  v.startWait("a", cx); const ed = v.waitEdit; type(v, "new", null);
  v.saveWait(cx); v.cancelWait(ed, cx); await settled();
  assert.deepEqual(await waitOn(), old);
});

test("into Waiting by m or by drag asks what for, H and L don't; out of it, or to Done, the wait goes", async () => {
  const w = { for: "x", since: 5, until: "2030-01-01" };
  const { v, cx, says, settled } = await board(task("a"), task("b", { wait: w }), task("c", { column: "others", wait: w }));
  const at = async (id) => { const t = (await disk()).tasks.find((x) => x.id === id); return [t.column, t.wait?.for]; };
  v.sel = { c: 1, i: 0 };
  key(v, cx, "m", "3");
  assert.equal(v.waitEdit.id, "a");
  type(v, "typed at once", null); v.saveWait(cx); await settled(); await idle(v);
  assert.deepEqual(await at("a"), ["others", "typed at once"]);
  const drop = (id, col) => { v.render(cx); v.press = { kind: "task", id }; v.over = { col, index: 0 }; v.drop(cx); v.press = v.over = null; };
  drop("b", "doing"); await idle(v);
  assert.equal(v.waitEdit, null);
  assert.deepEqual(await at("b"), ["doing", "x"]); // a deadline goes along
  drop("b", "others"); await idle(v);
  assert.deepEqual(v.waitEdit.boxes.map((s) => s.value()), ["x", "2030-01-01"]);
  v.saveWait(cx);
  drop("c", "others"); await idle(v); // within the column
  assert.equal(v.waitEdit, null);
  drop("c", "parked"); await idle(v);
  assert.deepEqual(await at("c"), ["parked", undefined]);
  await v.store.undo();
  assert.deepEqual((await disk()).tasks.find((t) => t.id === "c").wait, w);
  v.follow = { id: "c", c: 3 };
  key(v, cx, "H"); await idle(v);
  assert.deepEqual(await at("c"), ["doing", undefined]);
  key(v, cx, "L"); await idle(v);
  assert.deepEqual([...await at("c"), v.waitEdit], ["others", undefined, null]);
  assert.ok(says().includes("Waiting for… (w)"));
  await v.store.change((b) => { b.tasks.find((t) => t.id === "a").wait = w; v.place(b, "a", "done", Infinity); });
  assert.deepEqual(await at("a"), ["done", undefined]);
});

test("a move into Waiting that fails closes its box and keeps the text; an Inbox agent gets one too", async () => {
  const { v, cx } = await board(task("a"));
  world.agents = [{ address: "t1", app: "claude-code", title: "agent" }];
  world.terminals = [live("t1", null)];
  v.render(cx);
  await busy();
  v.sel = { c: 1, i: 0 };
  key(v, cx, "m", "3"); type(v, "Ana", null);
  await idle(v);
  assert.equal(v.waitEdit, null);
  await free();
  v.startWait("a", cx);
  assert.equal(v.waitEdit.boxes[0].value(), "Ana");
  v.cancelWait(v.waitEdit, cx);
  v.follow = null; v.sel = { c: 0, i: 0 };
  key(v, cx, "m", "3");
  v.render(cx); assert.ok(v.waitEdit); // its card isn't there yet
  type(v, "Ben", null); v.saveWait(cx); await idle(v);
  const made = (await disk()).tasks.find((t) => t.title === "agent");
  assert.deepEqual([made.column, made.wait.for], ["others", "Ben"]);
});

test("an Inbox agent's wait that couldn't be saved is back under w", async () => {
  const { v, cx } = await board(task("a"));
  world.agents = [{ address: "t1", app: "claude-code", title: "agent" }];
  world.terminals = [live("t1", null)];
  v.render(cx);
  v.sel = { c: 0, i: 0 };
  key(v, cx, "m", "3");
  const { id } = v.waitEdit;
  await idle(v); v.render(cx);
  assert.ok(v.task(id));
  await busy();
  type(v, "Ben", null); v.saveWait(cx); await idle(v);
  await free();
  v.startWait(id, cx);
  assert.equal(v.waitEdit.boxes[0].value(), "Ben");
});

test("a date that can't be read isn't lost with the popup: Close stays open, going to an agent tells", async () => {
  const { v, cx } = await board(task("a"));
  world.overlay = "o1";
  v.startWait("a", cx); type(v, "Ana", "next week"); v.saveWait(cx);
  await v.closePopup(true);
  assert.deepEqual([world.closed, world.notes.length, !!v.waitEdit], [[], 0, true]);
  await v.closePopup();
  assert.deepEqual(world.closed, ["o1"]);
  assert.match(world.notes[0].body, /next week/);
});

test("a card that goes to Done, or away, while its wait is edited", async () => {
  const { v, cx, says } = await board(task("a", { column: "others" }), task("b"));
  v.startWait("a", cx); type(v, "Ana", "+2d");
  await outside((b) => { b.tasks[0].column = "done"; });
  await v.store.load();
  v.saveWait(cx); await idle(v);
  assert.equal((await disk()).tasks.find((t) => t.id === "a").wait, undefined);
  assert.ok(says().includes("went to Done meanwhile"));
  v.startWait("b", cx); type(v, "Ben", "someday"); v.saveWait(cx);
  v.shelve(v.task("b"), cx); await idle(v); v.render(cx);
  assert.equal(v.waitEdit, null);
  v.undo(cx); await idle(v); v.render(cx);
  v.startWait("b", cx);
  assert.deepEqual(v.waitEdit.boxes.map((x) => x.value()), ["Ben", "someday"]);
});

test("closing the board during a save lets the lock go", async () => {
  const { v, cx } = await board(task("a"));
  let go;
  const held = new Promise((r) => { go = r; });
  const writing = new Promise((r) => { world.beforeWrite = async (p) => { if (p === FILE()) { r(); await held; } }; });
  v.change((b) => { b.tasks[0].title = "x"; }, cx);
  await writing;
  assert.ok(await locked());
  await v.close();
  assert.equal(await locked(), null);
  assert.equal(v.closed, true);
  world.beforeWrite = null; go(); await idle(v);
});

test("coming into a gap from the side drops there, not at the end", async () => {
  const { v } = await board(task("a"), task("b"), task("c"));
  const col = v.cols[1];
  for (const x of ["a", "b", "c"]) v.cardH.set(x, 100);
  v.bodyH.set(col.id, 600);
  v.viewBox = { x: 0, y: 0, width: 2000, height: 1000 };
  v.press = { kind: "task", id: "z" };
  const at = (y) => v.overAt({ x: 10 + 290 + 50, y: 42 + y });
  v.over = null;
  assert.deepEqual(at(107), { col: "todo", index: 1 });
  assert.deepEqual(at(500), { col: "todo", index: 3 });
  v.over = { col: "todo", index: 2 }; // from a card beside the gap: its spot holds
  assert.deepEqual(at(107), { col: "todo", index: 2 });
});

test("the filter finds a card by what it waits for; a wait changed elsewhere is an undo step", async () => {
  const { v, cx } = await board(task("a", { wait: { for: "Ana", since: 1, until: null } }), task("b"));
  v.filter = "ana"; v.render(cx);
  assert.deepEqual(v.cols[1].items.map((x) => x.id), ["a"]);
  await outside((b) => { b.tasks[1].wait = { for: "x", since: 1, until: null }; });
  await v.store.load();
  assert.equal(v.store.history.length, 1);
  await v.store.undo();
  assert.equal(await waitOn("b"), undefined);
});
