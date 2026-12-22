// Corral Board: your tasks in your columns, each holding the agents you started for it.
// See RECIPE.md. Props: none → the board; { role: "pill" } → the corral layout's toggle.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { agents, terminals, spaces, panes, machines, theme, run, exec, hc, props, layout, closeOverlay, nextCommand, knownAgents, watchFolder, focused, shared, setShared, readTextFile, settings, notify } from "herdr";
import { Store, newId, mergeNotes, taskLinks, archived, claimed, newClaim, DIR } from "./store.js";
import { Cache, warmth, warmthColor, prLinks, prLabel, linkGroup, linkLabel, linkKey, tidyUrl, repoOf, groupUrl } from "./cache.js";
import { Codex } from "./codex.js";
import { GhPrs } from "./gh.js";
import { ago, away, dayOf, dayText, parseDay, oneLine, waitOf, setWait, leaveWait, isDue, waitParts, waitingColumn, doneColumn } from "./wait.js";

const ICONS = "mods/workspace-chrome";
const COL_W = 320;
const GAP = 14;       // between cards in a column: clearly more than the 6px between the parts of a card
// Autoscroll while dragging: within EDGE px of the columns area's left or right side, or of a column's top
// or bottom, the board (or that column) scrolls, faster nearer the edge: from 2 up to AUTO_MAX px a frame.
const EDGE = 48;
const AUTO_MAX = 18;
const FRAME = 16;     // ms between autoscroll steps
// Event positions and on_size_change sizes are window px; what we write (.w(320), our scroll offsets) is
// scaled by the zoom. Divide by this, read live (the zoom can change), before mixing the two.
const zoom = () => Number(settings()?.zoom) || 1;
const INBOX = "inbox";
const CUSTOM = "__custom";
// In notes and the first message, Enter saves / launches and Shift+Enter is a new line, as in Claude Code.
// Bump on every change: shown in the header and the ? bar, to see which build is running.
const BUILD = "0.1.21";

// Demo mode, for screenshots: with corral/demo.json present the board shows that file's board, spaces and
// agents instead of the real ones, and saves, labels and polls nothing. See RECIPE "Demo mode".
let DEMO = null;
const src = {
  agents: () => (DEMO ? DEMO.agents : agents()),
  terminals: () => (DEMO ? DEMO.terms : terminals()),
  spaces: () => (DEMO ? DEMO.spaces : spaces()),
};

// demo.json: { board, spaces: [{ id, name, color }], agents: [{ address, task?, title, app, space, status,
// cache?: { min, ttl } }] }. Program icons are borrowed from a real agent of the same app, when one runs.
// A task's wait is given in days from now, so it never goes stale: { for, days (ago), in (days ahead) }.
function loadDemo(d) {
  const real = agents();
  const now = Date.now();
  const space = (id) => d.spaces.find((x) => x.id === id);
  DEMO = {
    spaces: d.spaces,
    agents: d.agents.map((a) => ({ address: a.address, title: a.title, status: a.status, app: a.app, space: a.space, space_name: space(a.space)?.name ?? "",
      program: real.find((x) => x.app === a.app && x.program)?.program ?? { name: a.app } })),
    terms: d.agents.map((a) => ({ address: a.address, state: "live", report: { app: a.app }, labels: a.task ? { "corral.task": a.task } : {}, foreground: { pid: 1 },
      status_ms: now - (a.waited ?? 3) * 60000,
      demo: a.cache ? { expires: now + a.cache.min * 60000, ttl: a.cache.ttl ?? "1h", waitingFor: null } : null })),
  };
  for (const t of d.board.tasks) {
    if (t.wait) t.wait = { for: t.wait.for ?? "", since: now - (t.wait.days ?? 0) * 86400000, until: t.wait.in == null ? null : parseDay(`+${t.wait.in}d`, dayOf(now)) };
  }
  return d.board;
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const c of node?.children ?? []) { const f = find(c, id); if (f) return f; }
  return null;
}

// Asks the board for the keyboard again once the flip has applied: the first ask (in flip) re-renders
// the board while the stack still shows the terminals, and a hidden board ignores it.
function askFocusSoon(cx) {
  cx.spawn(async (cx) => {
    await cx.sleep(120);
    if (find(layout(), "corral-view")?.active === "board") setShared("corral.focusAt", Date.now());
  });
}

// Flips the corral layout's work area between the terminals and the board.
function flip(to, refocus = true) {
  const stack = find(layout(), "corral-view");
  if (!stack) return false;
  const child = to ?? (stack.active === "board" ? "main" : "board");
  run("layout.select", { stack: "corral-view", child });
  // The keyboard follows: the board takes it when it renders next; the terminals get their focused pane back.
  if (child === "board") {
    setShared("corral.focusAt", Date.now());
    // The agent you were on, for the board to select when it shows: read now, while the terminal pane is
    // still the focused one (shared, because this runs in the Board button's copy).
    // No window id in the API: the focused space and tab stand for this window (the board isn't a pane, so
    // they stay the same once it shows), and another window's board, focused elsewhere, ignores it.
    const f = focused();
    setShared("corral.from", { at: Date.now(), ids: f ? [f.agent, f.shown, f.terminal].filter(Boolean) : [], space: f?.space, tab: f?.tab });
  }
  // A plain switch back gives the keyboard to the focused pane; callers that just focused an agent pass
  // refocus = false, or this would focus the previous pane again (focused() hasn't caught up yet).
  else if (refocus) { const f = focused(); if (f?.pane) run("pane.focus", { pane: f.pane }); }
  return true;
}

// A theme color with this alpha (two hex digits). Theme colors may already carry one (#rrggbbaa).
const alpha = (c, a) => (c ?? "#000000").slice(0, 7) + a;

// Text you read at length (notes, what a card waits for): softer than a title, clearly stronger than `muted`.
const prose = (t) => alpha(t.foreground, "cc");

// A card's fill over the theme's surface, which is almost the canvas: a thin layer of the text color, so it stands
// out in dark and light themes. The card must be `relative()`, and this its first child.
const lift = (t) => div().absolute().top(0).left(0).right(0).bottom(0).rounded(7).bg(alpha(t.foreground, "0f"));

// A space's tile, as Herdr's spaces sidebar draws it: its first letter on its color. The spaces mod assigns
// the colors (shared "space.colors": space id → ansiN); MARK is that mod's own table of them. Without the
// spaces mod no color is assigned and every tile shows its default.
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };
function spaceTile(t, space, size = 14) {
  if (!space) return div();
  const color = space.color ?? shared("space.colors")?.[space.id] ?? "ansi6";
  const fill = color.startsWith("#") ? color : (MARK[color] ?? t[color]);
  return h_flex().size(size).flex_none().rounded(size * 0.28).bg(fill).items_center().justify_center()
    .text_size(size * 0.6).font_bold().text_color("#ffffff").child([...space.name][0]?.toUpperCase() ?? "?");
}

const machineOf = (addr) => (addr.includes("/") ? addr.split("/")[0] : null);

// Opens a link in the browser on this computer.
function openUrl(url) {
  exec("open", [url]).catch(() => exec("xdg-open", [url]).catch(() => {}));
}

// Where a space is now: its first terminal's live folder, else where it was made (as the worktree mod reads it).
function placeOf(s) {
  const tabs = new Set((s?.tabs ?? []).map((c) => c.id));
  return panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s?.folder || null;
}
const slug = (branch) => branch.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");

// Since when an agent has been waiting on you, as plain words (never a pill, so it can't be read as the
// cache badge): "waiting 6m", for needs you or done and not looked at. Null otherwise: Herdr's status_ms is
// when the agent's own status last changed, and looking at a done agent (done → idle) doesn't move it, so
// an idle agent's time would be when it finished, not how long it has sat seen.
function waited(status, term, now) {
  const at = term?.status_ms;
  if (!at || (status !== "blocked" && status !== "done")) return null;
  return `waiting ${ago(at, now)}`;
}

// The last thing an agent did to a task with the `corral` command, for a day: "Claude Code (t4) moved it from
// To do · 5m". Null when there's none, or the person moved the card since (place drops the mark).
function byLine(by, now) {
  if (!by?.what || typeof by.at !== "number" || now - by.at > 86400000) return null;
  const what = String(by.what).replace(/^(moved|created|renamed|restored)\b/, "$1 it");
  return `${by.who || "corral"}${by.address ? ` (${by.address})` : ""} ${what} · ${ago(by.at, now)}`;
}

// What an undo took back, for the bar: "t4's change to Fix login".
function agentsDid(list) {
  const who = [...new Set(list.map((x) => x.by.address ?? x.by.who ?? "corral"))].join(", ");
  const title = [...list[0].title];
  return list.length === 1 ? `${who}'s change to ${title.length > 60 ? `${title.slice(0, 59).join("")}…` : list[0].title}` : `changes to ${list.length} tasks by ${who}`;
}

// When an agent was started but its row couldn't be saved. Not "try again": that would start a second one. It
// is labelled, so the next check puts it on the card.
const started = (why) => `The agent runs, but its card couldn't be updated: ${why}. It shows up there within a minute.`;

// A GitHub PR's chip takes GitHub's own color for its state (a draft: the theme's muted).
const PR_COLOR = { open: "#3fae6a", merged: "#8b7cf6", closed: "#f85149" };

// A row's links, oldest mention first: { u, at } (at: last mentioned, ms). Older boards stored bare URLs.
const linksOf = (r) => (r.links ?? []).map((l) => (typeof l === "string" ? { u: l, at: null } : l));

// What may have made a tab although Herdr's answer didn't come (too late, say): not to be tried again blindly.
class MaybeStarted extends Error {}

// A new tab with an agent; its terminal's address.
async function openTab(args) {
  let r;
  try { r = await exec("herdr-app", ["do", "tab.new", JSON.stringify(args)], { timeout: 60000 }); } catch (e) { throw new MaybeStarted(String(e?.message ?? e)); }
  let res = {};
  try { res = JSON.parse(r.stdout || "{}") ?? {}; } catch (_e) { /* cut off */ }
  if (r.code === 0 && res.terminal) return res.terminal;
  const why = res.error?.message ?? res.error ?? (r.stderr || "Herdr named no terminal");
  // Stopped on the way (a signal, or 128 and up as shells say it), or done without naming the terminal.
  throw new (r.code > 0 && r.code < 124 ? Error : MaybeStarted)(why);
}

// Whether a live terminal can still be this row's: one much younger is another that got the same address.
const itsOwn = (row, term) => term?.state === "live" && !(term.created_ms > row.started + 60000);
// A terminal opened for this row under a minute ago, whose agent hasn't reported yet.
const isStarting = (row, term) => itsOwn(row, term) && !term.report?.app && Math.abs(Date.now() - row.started) < 60000;

// The links shown on a row that isn't picked: the newest of each repository (or Jira project), newest
// first, at most three. Picked: all of them, newest first, each numbered.
function rowLinks(r, all) {
  const list = linksOf(r).reverse();
  if (all) return linkGroups(r).flatMap((g) => g.links).slice(0, 9);
  const seen = new Set();
  return list.filter((l) => { const g = linkGroup(l.u); if (seen.has(g)) return false; seen.add(g); return true; }).slice(0, 3);
}

// A row's links by repository (or Jira project), the group with the newest link first, newest first within.
function linkGroups(r) {
  const groups = [];
  for (const l of linksOf(r).reverse()) {
    const g = linkGroup(l.u);
    let x = groups.find((y) => y.g === g);
    if (!x) groups.push((x = { g, name: repoOf(l.u) ?? `${g} (Jira)`, links: [] }));
    x.links.push(l);
  }
  return groups;
}

// A link's short name inside its group: "#412", "!7", or the Jira key.
const shortLabel = (u) => (repoOf(u) ? prLabel(u).slice(repoOf(u).length + 1) : prLabel(u));

const NAV = ["h", "l", "j", "k", "g", "G", "shift-g", "left", "right", "up", "down"];

// What a person calls an agent: its own title, unless that only names the program.
function agentName(a) {
  if (a.title && a.title !== a.program?.name) return a.title;
  if (a.tab_name && !/^\d+$/.test(a.tab_name)) return a.tab_name;
  return a.space_name || a.program?.name || a.address;
}

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

// The column menu (⋯, or c): action, label, its key while the menu is open.
const COL_MENU = [["rename", "Rename", "r"], ["left", "Move left", "h"], ["right", "Move right", "l"], ["before", "Add column before", "b"], ["add", "Add column after", "a"], ["delete", "Delete column", "d"]];

export default class Board extends View {
  init(_props, cx) {
    this.role = props()?.role ?? "board";
    if (this.role === "pill") {
      cx.spawn(async (cx) => { for (;;) { if ((await nextCommand()) === "toggle") { flip(); askFocusSoon(cx); } cx.notify(); } });
      return;
    }
    const timer = cx.timer;
    this.store = new Store((ms) => new Promise((resolve) => { timer.after(ms, () => resolve()); }));
    this.cache = new Cache();
    this.codex = new Codex();
    this.gh = new GhPrs();
    this.focus = cx.focus_handle();
    this.sel = { c: 1, i: 0 };
    this.open = null;      // the opened task's id
    this.inputs = new Set(); // text boxes holding the keyboard (board keys stay off): see typing
    this.press = null;     // a press that may become a drag
    this.drag = null;
    this.over = null;      // where a drag would land: { col, index } or { task }
    // Each column scrolls vertically by our own offset: a ScrollHandle can reveal a child and read the offset
    // but not set one, and autoscroll needs to move a column a few px a frame. Offsets, content and viewport
    // heights, card heights, all in written px.
    this.scrollY = new Map(); // column id → px
    this.contentH = new Map();
    this.bodyH = new Map();
    this.cardH = new Map();   // card (or draft-<column>) → px
    this.bar = null;       // the bottom prompt: confirm, move picker or help
    this.alert = null;     // a change that couldn't be saved, said in its own bar (a question may be open in the other)
    this.unsaved = new Map(); // task id → { text, before }: notes that couldn't be saved, back in the box when it opens
    this.unsavedWait = new Map(); // the same for what a card waits for: { why, day, before }
    this.waitEdit = null;  // the open editor of what a card waits for: see startWait
    this.names = new Map(); // the same for names: "new", "newcolumn" or "<kind>:<id>" → the texts typed, oldest first
    this.holds = new Map(); // address → { n, was }: changes that label this agent, not done yet, and its label before them
    this.sent = new Map();  // address → { id, at }: the label last asked for, which Herdr's data may not show yet
    this.labelTail = Promise.resolve();
    this.working = 0;       // saves and label calls not done yet: see work and closePopup
    this.known = {};       // knownAgents per machine
    this.launch = null;    // the open card's launch form
    this.colMenu = null;
    this.rename = null;    // { kind: "task" | "column" | "inbox", id, state }
    this.archiveView = null; // { i }: the Archive view, its selected row
    this.attach = null;    // { address, name }: an Inbox agent being added to a task by key (t)
    this.screenLinks = new Map(); // address → PR links seen on a (non-Claude) agent's screen
    // No cx.bind_keys: its bindings are app-wide and outlive a reload (a removed one fails as an unknown
    // command until Herdr restarts). Enter variants arrive as the textarea's "submit" event instead.
    this.filterState = this.input("Filter tasks  ( / )", "", (s) => { this.filter = s.value().toLowerCase(); });
    this.filter = "";
    // The 30s tick waits for this: in demo mode it must never touch the real board.
    this.ready = new Promise((resolve) => { this.isReady = () => { this.loaded = true; resolve(); }; });
    cx.spawn(async (cx) => {
      const demo = await readTextFile(`${DIR()}/demo.json`).catch(() => null);
      if (demo) {
        this.store.board = loadDemo(JSON.parse(demo));
        this.store.demo = true;
        this.cache.info = (term) => term?.demo ?? null;
        this.isReady();
        cx.notify();
        return;
      }
      await this.store.load();
      this.isReady();
      await this.adopt();
      cx.notify();
      for (;;) {
        try { await watchFolder(DIR()); } catch (_e) { await cx.sleep(5000); }
        if (await this.store.load()) cx.notify();
      }
    });
    // Focus can only move from a task, and tasks spawned during render don't run: render wakes this one.
    cx.spawn(async (cx) => {
      for (;;) {
        await new Promise((resolve) => { this.wakeFocus = resolve; });
        this.wakeFocus = null;
        // Never out of a text box that has (or was just given) the keyboard.
        for (const ms of [0, 60, 200]) {
          if (ms) await cx.sleep(ms);
          if (this.inputs.size || this.rename || this.notesEdit || (this.waitEdit && !this.waitEdit.error) || this.boxJustFocused()) break;
          this.focus.focus();
        }
        cx.notify();
      }
    });
    const tick = (cx) => cx.spawn(async (cx) => {
      await this.ready;
      if (DEMO) return;
      await this.cache.refresh(src.terminals(), cx, () => {});
      await this.codex.refresh(src.terminals(), new Set(machines().filter((m) => m.name && m.layout === "ready").map((m) => m.name)));
      // Every copy asks for its own PR states (they live in memory only), newest links first.
      await this.gh.refresh(this.board.tasks.filter((x) => !x.archived).flatMap((x) => [...x.agents.flatMap((r) => linksOf(r).map((l) => l.u)), ...taskLinks(x)]).reverse());
      // With several copies open (a popup over the layout's board, boards in two windows), one keeps the
      // board's records: two writing them at once would only do the same work twice. A copy takes over
      // once the keeper has been quiet for two ticks (closed).
      this.copyId ??= newId("v");
      const keeper = shared("corral.keeper");
      if (keeper && keeper.id !== this.copyId && Date.now() - keeper.at < 75000) { cx.notify(); return; }
      setShared("corral.keeper", { id: this.copyId, at: Date.now() });
      await this.adopt();
      await this.recordSessions();
      await this.scanScreens();
      await this.recordLinks();
      cx.notify();
    });
    tick(cx);
    cx.timer.every(30000, tick);
    this.timer = cx.timer;
  }

  // An InputState that keeps board keys off while it has the keyboard.
  input(placeholder, value, onChange, multi = false) {
    const s = multi ? TextareaState.new({ placeholder, value }) : InputState.new({ placeholder, value });
    s.on("focus", (_e, cx) => { this.inputs.add(s); cx.notify(); });
    s.on("blur", (_e, cx) => { this.inputs.delete(s); cx.notify(); });
    if (onChange) s.on("change", (_e, cx) => { onChange(s); cx.notify(); });
    return s;
  }

  // Whether a text box has the keyboard. A box that disappears while focused (its card closed, the branch
  // field hidden, an undo) sends no blur, so the board holding the keyboard itself overrules the set.
  get typing() {
    if (this.inputs.size && this.focus.is_focused()) this.inputs.clear();
    return this.inputs.size > 0;
  }

  // The text boxes on screen now; one that holds the keyboard but isn't among them hands it back to the board.
  liveInputs() {
    const L = this.open && this.launch;
    return new Set([this.filterState, this.open && this.openMode === "info" && this.notes, this.notesEdit && this.task(this.notesEdit.id) && this.notesEdit.state, this.rename?.state,
      ...(this.waitEdit?.boxes ?? []),
      L && L.msg, L && L.agent === CUSTOM && L.custom, L && L.worktree && L.branch].filter(Boolean));
  }

  get board() { return this.store.board; }
  // Gives a text box the keyboard. For a moment after, the board doesn't take it back: the box that just
  // lost it saves and would refocus the board, and so would the focus retries after a flip.
  focusBox(s) { this.boxAt = Date.now(); this.lastBox = s; s.focus(); }
  // Puts the cursor after the text, where you'd continue typing, with the end in view. A box only scrolls to
  // its cursor when the cursor moves after the box is drawn, so it moves there again a moment later (while
  // `still()`: the box is still open).
  toEnd(s, value, still) {
    const end = value.length;
    s.set_selected_range({ start: end, end });
    this.timer?.after(50, () => { if (still()) { s.set_selected_range({ start: 0, end: 0 }); s.set_selected_range({ start: end, end }); } });
  }
  boxJustFocused() { return Date.now() - (this.boxAt ?? 0) < 400; }
  // The board takes the keyboard back from a box that closed, unless another box was just given it.
  refocus(closing) {
    const shown = !!props()?.overlay || find(layout(), "corral-view")?.active === "board";
    if (shown && (!this.boxJustFocused() || this.lastBox === closing)) this.focus.focus();
  }
  task(id) { return this.board.tasks.find((t) => t.id === id); }
  // A change the person made, in the background. addrs: the agents it labels (labels are set at once, so the
  // card is right before the save is done). failed: runs when it couldn't be saved. say: what the bar says then.
  change(fn, cx, how) {
    for (const a of how?.addrs ?? []) {
      const h = this.holds.get(a);
      if (h) h.n++;
      else this.holds.set(a, { n: 1, was: src.terminals().find((x) => x.address === a)?.labels?.["corral.task"] ?? null });
    }
    this.work(cx, async (cx) => { await this.save(fn, how); cx.notify(); });
  }

  // Runs a save in the background, counted from the moment it's asked for: closing the popup waits for it.
  work(cx, fn) {
    this.working++;
    cx.spawn(async (cx) => { try { await fn(cx); } finally { this.working--; } });
  }

  // Saves a change the person made; one that couldn't be saved isn't applied, and the bottom bar says so.
  // fresh: see Store.change.
  async save(fn, { addrs = [], fresh, failed, say = (why) => `Couldn't save that change: ${why}. Try again.` } = {}) {
    const ok = await this.store.change(fn, { fresh });
    for (const a of addrs) this.settle(a);
    if (ok === true) return true;
    this.follow = null;
    if (ok === false) this.alert = say(this.store.why);
    failed?.();
    return false;
  }

  // A change that labels this agent is done. After the last of them its label follows the board as it now
  // stands: some may have failed, and the 30s rejoin goes by the label. Not after each: an earlier one that
  // failed would undo the label of a later one still to be saved.
  settle(address) {
    const h = this.holds.get(address);
    if (!h || --h.n > 0) return;
    this.holds.delete(address);
    const on = this.board.tasks.filter((t) => t.agents.some((r) => r.address === address)).map((t) => t.id);
    // Another task may hold an old row of it: the one asked for counts, else the one it was on.
    const want = this.sent.get(address)?.id ?? null;
    this.label(address, on.includes(want) ? want : on.includes(h.was) ? h.was : on[0] ?? null);
  }

  // Closes the popup once its saves are done: closing cancels them. A lock someone holds can't keep it open
  // (4s at most); a change that failed meanwhile is told in a notification, as its bar goes too.
  // stay (the Close button): an editor whose date can't be read keeps the popup open; else that is told as well.
  async closePopup(stay = false) {
    const id = props()?.overlay;
    if (!id || this.closing) return;
    if (this.working) {
      this.closing = true;
      this.alert = null;
      for (const until = Date.now() + 4000; this.working && Date.now() < until;) await this.store.sleep(20);
      const lost = this.alert ?? (this.working ? "Changes made just before the board closed may not have been saved: the board was busy." : null);
      if (lost) notify({ title: "Corral Board", body: lost, level: "error" });
      this.closing = false;
    }
    const ed = this.waitEdit;
    if (ed?.error) {
      if (stay) { this.focusBox(ed.boxes[1]); return; }
      notify({ title: "Corral Board", body: `Not saved: what "${this.task(ed.id)?.title ?? "the card"}" waits for. ${ed.error}.`, level: "error" });
    }
    closeOverlay(id);
  }

  // Herdr's last call as this copy goes, however it was closed.
  async close(_cx) { this.closed = true; await this.store?.close(); }

  // The task an agent's label names, counting one just set that Herdr's data doesn't show yet.
  labelOf(term) {
    const shown = term?.labels?.["corral.task"] || null;
    const s = this.sent.get(term?.address);
    if (!s) return shown;
    if (s.id === shown || Date.now() - s.at > 10000) { this.sent.delete(term.address); return shown; }
    return s.id;
  }

  // Live terminals labelled for a task rejoin it, even if the file lost them; one that is on a task but lost its
  // label gets it back.
  async adopt() {
    const missing = [];
    const bare = new Set();
    for (const t of src.terminals()) {
      // Only terminals running an agent rejoin: a shell left after its agent exited is not one. An agent whose
      // change isn't saved yet waits for that.
      if (t.state !== "live" || !t.report?.app || this.holds.has(t.address)) continue;
      const id = this.labelOf(t);
      const task = id && this.task(id);
      if (task) { if (!task.agents.some((a) => a.address === t.address)) missing.push([id, t]); continue; }
      // On a card without its label (the label call failed after a launch or a resume): it would show as ended
      // for good. Taken off a task by hand, its row is gone, so it stays in the Inbox. A terminal younger than
      // the row is another one that got the same address.
      const on = this.board.tasks.find((x) => x.agents.some((r) => r.address === t.address && !(t.created_ms > r.started + 60000)));
      if (on) { bare.add(t.address); this.label(t.address, on.id); }
    }
    // An agent in no task that runs the conversation of an ended row (resumed by hand: `claude --resume <id>`)
    // goes back on that row instead of waiting in the Inbox.
    const terms = new Map(src.terminals().map((x) => [x.address, x]));
    const ags = new Map(src.agents().map((a) => [a.address, a]));
    const back = [];
    for (const t of terms.values()) {
      const lb = this.labelOf(t);
      if (t.state !== "live" || t.parent || bare.has(t.address) || this.holds.has(t.address) || (lb && this.task(lb))) continue;
      const s = this.sessionOf(t);
      if (!s) continue;
      for (const task of this.board.tasks) {
        const r = task.agents.find((x) => x.session === s.session && x.address !== t.address && !bare.has(x.address) && this.rowState(task, x, terms, ags).state === "ended");
        if (r && !back.some((x) => x[1] === r.address)) { back.push([task.id, r.address, t]); break; }
      }
    }
    if (!missing.length && !back.length) return;
    // This may have waited behind other saves: whatever was found above is looked at again on the board being
    // saved, or an agent just moved (or put back, its move having failed) would get a second row.
    const now = (t) => (this.holds.has(t.address) ? undefined : this.labelOf(src.terminals().find((x) => x.address === t.address)));
    let done = [];
    const saved = await this.store.change((b) => {
      done = [];
      for (const [id, t] of missing) {
        const task = b.tasks.find((x) => x.id === id);
        if (now(t) !== id) continue;
        // A terminal can have no title yet (just started): fall back to its program, then the task.
        if (task && !task.agents.some((a) => a.address === t.address)) task.agents.push({ address: t.address, app: t.report?.app ?? null, name: t.title || t.program?.name || task.title, space: t.labels?.["herdr.space"] ?? null, started: t.created_ms ?? Date.now(), ...this.sessionOf(t) });
      }
      for (const [id, addr, t] of back) {
        const lb = now(t);
        if (lb === undefined || (lb && b.tasks.some((x) => x.id === lb)) || b.tasks.some((x) => x.agents.some((a) => a.address === t.address))) continue;
        const r = b.tasks.find((x) => x.id === id)?.agents.find((a) => a.address === addr);
        if (r) { delete r.resuming; r.address = t.address; r.space = t.labels?.["herdr.space"] ?? r.space; r.started = t.created_ms ?? Date.now(); done.push([id, t]); }
      }
    }, { auto: true });
    // Labelled only once saved: a label without its row would come back as a second row at the next check.
    if (saved) for (const [id, t] of done) await this.label(t.address, id);
  }

  // The conversation a live Claude or Codex terminal runs, as row fields ({ session, cwd, app }), or null.
  // Claude: only once it's on disk (written with the first message; `claude --resume` refuses a session
  // that has none). Codex writes its session file at start.
  sessionOf(term) {
    const app = term?.report?.app;
    const c = app === "claude-code" ? this.cache.info(term) : app === "codex" ? this.codex.info(term) : null;
    return c?.sid && (app !== "claude-code" || c.path) ? { session: c.sid, cwd: c.cwd ?? null, app } : null;
  }

  // Remembers each live Claude or Codex agent's session and folder on its row: what resuming needs later.
  async recordSessions() {
    const terms = new Map(src.terminals().map((x) => [x.address, x]));
    const ups = [];
    for (const t of this.board.tasks) for (const r of t.agents) {
      const term = terms.get(r.address);
      if (term?.labels?.["corral.task"] !== t.id) continue;
      const s = this.sessionOf(term);
      if (s && (r.session !== s.session || r.cwd !== s.cwd || r.app !== s.app)) ups.push([t.id, r.address, s.session, s.cwd, s.app]);
    }
    if (!ups.length) return;
    await this.store.change((b) => {
      for (const [tid, addr, sid, cwd, app] of ups) {
        const r = b.tasks.find((x) => x.id === tid)?.agents.find((x) => x.address === addr);
        if (r) { r.session = sid; r.cwd = cwd; r.app = app; }
      }
    }, { auto: true });
  }

  // PR links an agent printed: Claude's come from its transcript (cache.js), other agents' from their
  // screen (a link must be on screen at a 30s tick to be seen; a wrapped one may be missed).
  async scanScreens() {
    const terms = new Map(src.terminals().map((x) => [x.address, x]));
    for (const t of this.board.tasks) for (const r of t.agents) {
      const term = terms.get(r.address);
      if (term?.state !== "live" || !term.report?.app || term.report.app === "claude-code") continue;
      try {
        const x = await hc(["read", r.address, "--json"]);
        const found = prLinks(JSON.parse(x.stdout || "{}").text ?? "");
        if (found.length) this.screenLinks.set(r.address, found);
      } catch (_e) { /* gone meanwhile */ }
    }
  }

  // Keeps the last ten links of each agent on its row (in mention order, each with when it was last mentioned),
  // so they stay after the agent ends.
  async recordLinks() {
    const terms = new Map(src.terminals().map((x) => [x.address, x]));
    const ups = [];
    for (const t of this.board.tasks) for (const r of t.agents) {
      const term = terms.get(r.address);
      if (term?.labels?.["corral.task"] !== t.id) continue;
      const claude = term.report?.app === "claude-code";
      const found = claude ? this.cache.info(term)?.prs : this.screenLinks.get(r.address);
      if (!found?.length) continue;
      const said = claude ? this.cache.info(term)?.prAt : null;
      const old = linksOf(r);
      const urls = prLinks([...old.map((l) => l.u), ...found].join(" ")).slice(-10);
      const now = Date.now();
      const oi = (u) => old.findIndex((l) => l.u === u);
      const links = urls.map((u, i) => {
        const was = old[oi(u)];
        // Claude's transcript says when each mention was. A screen doesn't: a link counts as mentioned again
        // when it moved after one that came after it before.
        const again = !said && was && urls.slice(0, i).some((v) => oi(v) > oi(u));
        const at = said?.get(u) ? Math.max(said.get(u), was?.at ?? 0) : again ? now : was?.at ?? now;
        return { u, at };
      });
      if (JSON.stringify(links) === JSON.stringify(r.links ?? [])) continue;
      ups.push([t.id, r.address, links]);
    }
    if (!ups.length) return;
    await this.store.change((b) => {
      for (const [tid, addr, links] of ups) {
        const r = b.tasks.find((x) => x.id === tid)?.agents.find((x) => x.address === addr);
        if (r) r.links = links;
      }
    }, { auto: true });
  }

  // Archives a task, or deletes it: both go to the archive (the Archive view restores them); deleted ones
  // are marked and dropped after 30 days.
  shelve(task, cx, deleted = false) {
    const now = Date.now();
    this.change((b) => {
      const tk = b.tasks.find((x) => x.id === task.id);
      if (!tk) return;
      b.tasks = b.tasks.filter((x) => x.id !== task.id);
      b.archive.push({ ...tk, archived: now, ...(deleted ? { deleted: now } : {}) });
      b.archive = b.archive.filter((x) => !x?.deleted || now - x.deleted < 30 * 86400000);
    }, cx);
  }

  restore(id, cx) {
    this.change((b) => {
      let i = b.archive.length - 1;
      while (i >= 0 && b.archive[i]?.id !== id) i--;
      if (i < 0) return;
      const [x] = b.archive.splice(i, 1);
      delete x.archived; delete x.deleted;
      delete x.by; // you did this: the card no longer says who archived it
      if (!b.columns.some((c) => c.id === x.column)) x.column = b.columns[0].id;
      x.updated = Date.now();
      b.tasks.push(x);
    }, cx);
  }

  // Undoes the last change to the board since this window opened, yours or an agent's. Terminal labels follow,
  // or the 30s rejoin would put an agent back where the undo took it from.
  // The board keeps the keyboard, and a task the step moved (or brought back) is selected.
  undo(cx, redo = false) {
    this.work(cx, async (cx) => {
      const r = await (redo ? this.store.redo() : this.store.undo());
      this.focus.focus();
      const word = redo ? "redo" : "undo";
      if (r === "failed") { this.alert = `Couldn't ${word}: ${this.store.why}. Try again.`; cx.notify(); return; }
      if (!r || r === "changed") {
        this.bar = { kind: "note", text: r ? `The board changed elsewhere since, so ${word} stopped. Older versions are in corral/backups.` : redo ? "Nothing to redo." : "Nothing to undo (only changes since this window opened)." };
        cx.notify(); return;
      }
      if (r.agents.length) this.bar = { kind: "note", text: `${redo ? "Redid" : "Undid"} ${agentsDid(r.agents)}` };
      // The task the step moved: back, to another column, or within one (its "updated" changes when placed).
      const moved = r.to.tasks.find((x) => { const o = r.from.tasks.find((y) => y.id === x.id); return !o || o.column !== x.column || o.updated !== x.updated; })
        ?? r.to.tasks.find((x) => r.agents.some((y) => y.id === x.id));
      const c = moved ? r.to.columns.findIndex((col) => col.id === moved.column) + 1 : 0;
      if (c > 0) { this.follow = { id: moved.id, c }; this.sel = { c, i: Infinity }; this.pickAgent = null; }
      const owner = (b) => { const m = new Map(); for (const t of b.tasks) for (const a of t.agents) m.set(a.address, t.id); return m; };
      const was = owner(r.from);
      const now = owner(r.to);
      const live = new Set(src.terminals().map((x) => x.address));
      for (const addr of new Set([...was.keys(), ...now.keys()])) if (was.get(addr) !== now.get(addr) && live.has(addr)) this.label(addr, now.get(addr) ?? null);
      cx.notify();
    });
  }

  // The Archive view's rows: newest first, through the filter.
  archived() {
    const f = this.filter;
    return archived(this.board).reverse().filter((x) => !f || `${x.title}\n${x.notes ?? ""}\n${waitOf(x)?.for ?? ""}\n${(x.agents ?? []).map((a) => a.name).join("\n")}`.toLowerCase().includes(f));
  }

  archiveKey(k, cx) {
    const list = this.archived();
    const v = this.archiveView;
    if (k === "j" || k === "down") v.i++;
    else if (k === "k" || k === "up") v.i--;
    else if (k === "g") v.i = 0;
    else if (k === "G" || k === "shift-g") v.i = list.length - 1;
    else if ((k === "r" || k === "enter") && list[v.i]) this.restore(list[v.i].id, cx);
    else if (k === "u") this.undo(cx);
    else if (k === "U" || k === "shift-u" || k === "ctrl-r") this.undo(cx, true);
    else if (k === "/") this.focusBox(this.filterState);
    else if (k === "escape" || k === "A" || k === "shift-a") this.archiveView = null;
    if (this.archiveView) v.i = Math.max(0, Math.min(list.length - 1, v.i));
    cx.notify();
  }

  // Starts an ended agent again with its conversation, in its folder: `claude --resume <session>` or
  // `codex resume <session>`.
  async revive(taskId, row, cx) {
    if (DEMO) { this.bar = { kind: "note", text: "Demo mode: nothing is started." }; cx.notify(); return; }
    // A second click while the first resume is still starting would open a second agent on the conversation.
    const key = `${taskId}|${row.session}`;
    this.reviving ??= new Set();
    if (this.reviving.has(key)) return;
    this.reviving.add(key);
    try { await this.reviveNow(taskId, row, cx); } finally { this.reviving.delete(key); }
  }

  async reviveNow(taskId, row, cx) {
    const task = this.task(taskId);
    // The conversation lives on the machine the agent ran on: resume there, never on another machine.
    const m = machineOf(row.address);
    const here = src.spaces().filter((s) => (s.machine ?? null) === m);
    const space = here.find((s) => s.id === (row.space ?? task?.space)) ?? here.find((s) => s.active) ?? here[0];
    if (!task || !row.session) return;
    const cant = (why) => { this.bar = { kind: "note", text: `Couldn't resume: ${why}` }; cx.notify(); };
    if (!space) { cant(`no space open on ${m ?? "this computer"}`); return; }
    const busy = this.running(row);
    if (busy) { cant(busy); return; }
    // Claimed first, in the file: another window or `corral resume` may be about to start the same one.
    const token = newClaim();
    const mine = () => this.task(taskId)?.agents.find((a) => a.resuming === token);
    const ok = await this.store.change((b) => {
      const x = b.tasks.find((t) => t.id === taskId)?.agents.find((a) => a.address === row.address && a.session === row.session);
      if (x && !b.tasks.some((t) => t.agents.some((a) => a.session === row.session && claimed(a)))) x.resuming = token;
    }, { auto: true });
    if (!ok || !mine()) { cant(ok ? "it was resumed or taken off the card just now" : ok === false ? this.store.why : "the board can't be saved"); return; }
    try {
      const argv = row.app === "codex" ? ["codex", "resume", row.session] : ["claude", "--resume", row.session];
      const args = { space: space.id, name: row.name, argv };
      if (row.cwd) args.folder = row.cwd;
      const terminal = await openTab(args);
      await hc(["label", terminal, `corral.task=${taskId}`]);
      await this.save((b) => {
        const tk = b.tasks.find((t) => t.id === taskId);
        const x = tk?.agents.find((a) => a.address === row.address && a.session === row.session);
        if (!x) { for (const a of tk?.agents ?? []) if (a.address === terminal) delete a.resuming; return; }
        delete x.resuming;
        // The 30s check may have added the new terminal (it is labelled) while this waited to save.
        tk.agents = tk.agents.filter((a) => a.address !== terminal);
        x.address = terminal; x.space = space.id; x.started = Date.now();
      }, { fresh: terminal, say: started });
      this.press = this.drag = this.over = this.outside = null;
      run("pane.focus", { terminal });
      if (props()?.overlay) this.closePopup();
      else flip("main", false);
    } catch (e) {
      // Not started for sure: the claim goes. Else it stays a while, and keeps a second click from starting another.
      if (e instanceof MaybeStarted) this.bar = { kind: "note", text: `The agent may have started: ${e.message}. Look for its tab before you resume it again.` };
      else {
        cant(e?.message ?? e);
        await this.store.change((b) => { for (const t of b.tasks) for (const a of t.agents) if (a.resuming === token) delete a.resuming; }, { auto: true });
      }
    }
    cx.notify();
  }

  // Why a row's conversation can't be resumed now, as it runs or may run, or null. Whatever the label says: an
  // agent without one, or on another card, runs all the same.
  running(row) {
    const terms = new Map(src.terminals().map((x) => [x.address, x]));
    for (const t of this.board.tasks) for (const r of t.agents) {
      if (r.session !== row.session) continue;
      const term = terms.get(r.address);
      if (claimed(r)) return `${r.address} is being resumed already`;
      if (itsOwn(r, term) && term.report?.app) return `${r.address} still runs`;
      if (isStarting(r, term)) return `${r.address} was started a moment ago`;
    }
    for (const term of terms.values()) if (term.state === "live" && this.sessionOf(term)?.session === row.session) return `the conversation already runs in ${term.address}`;
    return null;
  }

  // Takes an agent row off a task. The terminal's label is cleared only while it still points at this task:
  // a stale row (the agent moved on to another task since) must not pull it off that one.
  unlist(taskId, address, cx) {
    const ours = (this.terms?.get(address)?.labels?.["corral.task"] ?? taskId) === taskId;
    if (ours) this.label(address, null);
    // Off for good: an old row of it on another card would pull it there at the next check.
    this.change((b) => { for (const tk of b.tasks) if (ours || tk.id === taskId) tk.agents = tk.agents.filter((r) => r.address !== address); }, cx, ours ? { addrs: [address] } : {});
  }

  // One agent row's live facts: "live" with its agent, "starting", "ended", or "unknown" (its machine is away).
  rowState(task, row, terms, ags) {
    const term = terms.get(row.address);
    const m = machineOf(row.address);
    if (claimed(row)) return { state: "starting" };
    if (!term) {
      const away = m && machines().find((x) => x.name === m)?.layout !== "ready";
      return { state: away ? "unknown" : "ended" };
    }
    const lb = term.labels?.["corral.task"];
    // Live but on another task now (this row came back with an older copy of the task, say): not resumable.
    if (term.state === "live" && lb && lb !== task.id && this.task(lb)) return { state: "ended", elsewhere: true };
    if (isStarting(row, term)) return { state: "starting" };
    if (term.state !== "live" || lb !== task.id) return { state: "ended" };
    const a = ags.get(row.address);
    return a ? { state: "live", agent: a, term } : { state: "ended" };
  }

  // The spaces a task belongs to: its own, and each of its agents' (where it runs now, else where it ran).
  spacesOf(task, ags) {
    const out = new Set(task.space ? [task.space] : []);
    for (const r of task.agents) { const s = ags.get(r.address)?.space ?? r.space; if (s) out.add(s); }
    return out;
  }

  // The space chips: each space with something on the board, in the sidebar's order, with how many tasks
  // (and Inbox agents) it has and whether an agent there waits for you. Only with two spaces or more.
  spaceChips(t) {
    const ags = this.ags;
    const count = new Map();
    const add = (id) => count.set(id, (count.get(id) ?? 0) + 1);
    for (const tk of this.board.tasks) for (const id of this.spacesOf(tk, ags)) add(id);
    for (const a of this.inboxAll ?? []) add(a.space);
    const list = src.spaces().filter((s) => count.has(s.id));
    if (list.length < 2 && !this.spaceFilter) return null;
    const waiting = new Set([...ags.values()].filter((a) => a.status === "blocked" || a.status === "done").map((a) => a.space));
    const chip = (id, label, n, sp) => {
      const on = this.spaceFilter === id;
      return h_flex().id(`sf-${id ?? "all"}`).flex_none().h(22).px(7).gap(5).items_center().rounded(6).cursor_pointer().text_size(11.5)
        .bg(on ? t.selected : alpha(t.foreground, "0a")).text_color(on ? t.foreground : t.muted).hover((el) => el.bg(t.hover))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.spaceFilter = on ? null : id; this.focus.focus(); cx.notify(); })
        .when(!!sp, (el) => el.child(spaceTile(t, sp, 12)))
        .child(label)
        .child(div().text_color(t.dim).child(String(n)))
        .when(!!id && waiting.has(id), (el) => el.child(div().size(6).rounded(3).bg(t.blocked)));
    };
    return h_flex().id("spacechips").flex_none().h(34).px(14).gap(6).items_center().border_b(1).border_color(t.border).overflow_hidden()
      .child(this.kbd(t, "s"))
      .child(chip(null, "All", this.board.tasks.length + (this.inboxAll?.length ?? 0), null))
      .children(list.map((s) => chip(s.id, s.name, count.get(s.id), s)));
  }

  // Whether a task passes the text filter, and the space filter.
  textMatch(t) {
    return !this.filter || `${t.title}\n${t.notes ?? ""}\n${waitOf(t)?.for ?? ""}\n${t.agents.map((a) => a.name).join("\n")}`.toLowerCase().includes(this.filter);
  }
  spaceMatch(t, ags) { return !this.spaceFilter || this.spacesOf(t, ags).has(this.spaceFilter); }

  // Columns as shown: Inbox first (agents in no task), then the board's, filtered.
  shown(terms, ags) {
    const claimed = new Set();
    for (const t of this.board.tasks) for (const r of t.agents) if (this.rowState(t, r, terms, ags).state !== "ended") claimed.add(r.address);
    const inbox = [...ags.values()].filter((a) => !claimed.has(a.address) && !terms.get(a.address)?.parent);
    this.inboxAll = inbox; // before any filter: the space chips count from it
    const f = this.filter;
    const sf = this.spaceFilter;
    const match = (t) => this.textMatch(t) && this.spaceMatch(t, ags);
    return [
      { id: INBOX, name: "Inbox", items: inbox.filter((a) => (!f || agentName(a).toLowerCase().includes(f)) && (!sf || a.space === sf)).map((a) => ({ kind: "inbox", id: a.address, agent: a })) },
      ...this.board.columns.map((c) => ({ id: c.id, name: c.name, items: this.board.tasks.filter((t) => t.column === c.id && match(t)).map((t) => ({ kind: "task", id: t.id, task: t })) })),
    ];
  }

  // ---- changes ----

  // The Done column: the board's own, else one named "Done". None: space, X and Clear aren't offered.
  doneColumn() { return doneColumn(this.board); }
  askClearDone() {
    const done = this.doneColumn();
    if (!done) { this.bar = { kind: "note", text: "No Done column: name a column Done." }; return; }
    const n = this.board.tasks.filter((t) => t.column === done.id).length;
    if (n) this.ask(`Archive all ${n} task${n === 1 ? "" : "s"} in ${done.name}?`, (cx) => this.clearDone(cx));
  }

  // Puts a task in a column before the item now at `index` among that column's tasks.
  place(b, taskId, col, index) {
    const from = b.tasks.findIndex((t) => t.id === taskId);
    if (from < 0) return; // gone meanwhile
    const [task] = b.tasks.splice(from, 1);
    const was = task.column;
    task.column = col;
    leaveWait(b, task, was);
    task.updated = Date.now();
    delete task.by; // you moved it: the card no longer says who did before
    const inCol = b.tasks.filter((t) => t.column === col);
    const before = inCol[index];
    if (before) b.tasks.splice(b.tasks.indexOf(before), 0, task);
    else if (inCol.length) b.tasks.splice(b.tasks.indexOf(inCol.at(-1)) + 1, 0, task);
    else b.tasks.push(task);
  }

  // K / J pressed faster than the board saves: each press acts on the order as already pressed (the last
  // move applied on top of what's shown), not on the order last saved, or it moved the wrong card.
  order(col) {
    const ids = col.items.map((x) => x.id);
    const p = this.reordering;
    if (p && p.col === col.id) { const j = ids.indexOf(p.id); if (j >= 0) { ids.splice(j, 1); ids.splice(p.i, 0, p.id); } }
    return ids;
  }

  reorder(col, id, before, after, i, cx) {
    if (!id) return;
    const n = (this.reordering?.n ?? 0) + 1;
    this.reordering = { col: col.id, id, i, n };
    this.work(cx, async (cx) => {
      await this.save((b) => this.placeNear(b, id, col.id, before, after));
      if (this.reordering?.n === n) this.reordering = null;
      cx.notify();
    });
  }

  // Puts a task in a column just before task `before`, or just after task `after` (the cards shown around
  // the spot, so hidden ones don't shift it), or at the column's end.
  placeNear(b, taskId, col, before, after) {
    if (before === taskId || after === taskId) return;
    const from = b.tasks.findIndex((t) => t.id === taskId);
    if (from < 0) return;
    const [task] = b.tasks.splice(from, 1);
    const was = task.column;
    task.column = col;
    leaveWait(b, task, was);
    task.updated = Date.now();
    delete task.by;
    const at = (id) => (id ? b.tasks.findIndex((t) => t.id === id && t.column === col) : -1);
    let k = at(before);
    if (k < 0 && at(after) >= 0) k = at(after) + 1;
    if (k < 0) { const inCol = b.tasks.filter((t) => t.column === col); k = inCol.length ? b.tasks.indexOf(inCol.at(-1)) + 1 : b.tasks.length; }
    b.tasks.splice(k, 0, task);
  }

  newTask(b, col, title, agent) {
    const now = Date.now();
    const task = { id: newId("t"), title, notes: "", column: col, space: agent?.space ?? null, created: now, updated: now, agents: [] };
    if (agent) task.agents.push(this.rowFrom(agent));
    b.tasks.push(task);
    return task;
  }

  // A row for an agent joining a task, with its conversation when known already: an agent that ends before
  // the next 30s check can still be resumed.
  rowFrom(a) {
    const s = this.sessionOf(src.terminals().find((x) => x.address === a.address));
    return { address: a.address, app: a.app ?? null, name: agentName(a), space: a.space ?? null, started: Date.now(), ...s };
  }

  // A label value of "" removes the label.
  // One after another: two calls at once for one agent could land the wrong way round.
  label(address, taskId) {
    if (DEMO) return Promise.resolve();
    this.sent.set(address, { id: taskId || null, at: Date.now() });
    this.working++;
    this.labelTail = this.labelTail.then(() => hc(["label", address, `corral.task=${taskId ?? ""}`])).catch(() => {}).finally(() => { this.working--; });
    return this.labelTail;
  }

  drop(cx) {
    const { press, over } = this;
    if (!press || !over) return;
    const colAt = (id) => (this.cols ?? []).findIndex((c) => c.id === id);
    if (press.kind === "task") {
      if (!over.col || over.col === INBOX) return;
      // Before the card shown at that spot (or after the last one shown): dropping a card further down its
      // own column, or past cards a filter hides, lands where the line was.
      const items = (this.cols ?? [])[colAt(over.col)]?.items ?? [];
      const before = items[over.index]?.id ?? null;
      const after = before ? null : items.at(-1)?.id ?? null;
      const move = (how) => { if (before !== press.id && after !== press.id) this.change((b) => this.placeNear(b, press.id, over.col, before, after), cx, how); };
      this.follow = { id: press.id, c: colAt(over.col) };
      this.intoWaiting(press.id, over.col, press.id, cx, move);
      return;
    }
    // An agent: from the Inbox, or a row of a task (press.from).
    const a = src.agents().find((x) => x.address === press.id);
    const from = press.from ?? null;
    const unhook = (b) => { const s = from && b.tasks.find((t) => t.id === from); if (s) s.agents = s.agents.filter((r) => r.address !== press.id); };
    // A row moved from another task keeps what it knew (its session for resume, its links); an Inbox agent
    // gets a new row. Either way the task lists the agent once.
    const take = (b) => {
      const old = from && b.tasks.find((t) => t.id === from)?.agents.find((r) => r.address === press.id);
      unhook(b);
      return old ? { ...old } : this.rowFrom(a);
    };
    if (over.task) {
      if (over.task === from || !a) return;
      this.label(press.id, over.task);
      this.change((b) => {
        const row = take(b);
        const tk = b.tasks.find((t) => t.id === over.task);
        if (tk) { tk.agents = tk.agents.filter((r) => r.address !== press.id); tk.agents.push(row); }
      }, cx, { addrs: [press.id] });
      const tk = this.task(over.task);
      if (tk) this.follow = { id: tk.id, c: colAt(tk.column) };
    } else if (over.col === INBOX) {
      if (!from) return;
      this.unlist(from, press.id, cx);
    } else if (over.col && a) {
      const id = newId("t");
      this.label(a.address, id);
      const items = (this.cols ?? [])[colAt(over.col)]?.items ?? [];
      const before = items[over.index]?.id ?? null;
      const after = before ? null : items.at(-1)?.id ?? null;
      this.follow = { id, c: colAt(over.col) };
      this.intoWaiting(id, over.col, a.address, cx, (how) => this.change((b) => { const row = take(b); const tk = this.newTask(b, over.col, agentName(a), a); tk.id = id; tk.agents = [row]; this.placeNear(b, id, over.col, before, after); }, cx, { addrs: [a.address], ...how }));
    }
  }

  async doLaunch(task, cx) {
    const L = this.launch;
    if (DEMO) { L.error = "Demo mode: nothing is started."; cx.notify(); return; }
    const space = src.spaces().find((s) => s.id === L.space);
    let argv;
    if (L.agent === CUSTOM) {
      const cmd = L.custom.value().trim();
      argv = cmd.match(/"[^"]*"|'[^']*'|\S+/g)?.map((w) => w.replace(/^(["'])(.*)\1$/, "$2"));
    } else {
      argv = (this.known[space?.machine ?? ""] ?? []).find((k) => k.key === L.agent)?.run;
    }
    if (!space || !argv?.length) { L.error = "Pick a space and an agent."; cx.notify(); return; }
    const message = L.msg.value().trim();
    // A second agent on the task gets a number, so their tabs and rows differ.
    const n = task.agents.length;
    const name = n ? `${task.title} ${n + 1}` : task.title;
    const args = { space: space.id, name, argv };
    if (message) args.task = message;
    L.busy = true; L.error = null; cx.notify();
    try {
      if (L.worktree) args.folder = await this.makeWorktree(space, L.branch.value().trim());
      const terminal = await openTab(args);
      await hc(["label", terminal, `corral.task=${task.id}`]);
      await this.save((b) => {
        const t = b.tasks.find((x) => x.id === task.id);
        if (!t) return; // archived meanwhile: the agent waits in the Inbox
        t.space = space.id;
        t.agents = t.agents.filter((r) => r.address !== terminal); // that check may have been first
        t.agents.push({ address: terminal, app: null, name, space: space.id, started: Date.now() });
        if (L.agent === CUSTOM) b.prefs = { ...b.prefs, customCommand: L.custom.value().trim() };
      }, { fresh: terminal, say: started });
      L.busy = false;
      this.open = null;
      this.press = this.drag = this.over = this.outside = null;
      run("pane.focus", { terminal });
      if (props()?.overlay) this.closePopup();
      else flip("main", false);
    } catch (e) {
      L.busy = false;
      L.maybe = e instanceof MaybeStarted;
      L.error = L.maybe ? `The agent may have started: ${e.message}. Look for its tab before you launch again.` : String(e?.message ?? e);
    }
    cx.notify();
  }

  // Launches from the form. After a launch that may have worked, only on a y: Enter comes too easily.
  goLaunch(task, cx) {
    const L = this.launch;
    if (!L || L.busy) return;
    if (!L.maybe) { cx.spawn((cx) => this.doLaunch(task, cx)); return; }
    this.ask("The agent may have started already. Launch another one?", (cx) => { if (this.launch === L) { L.maybe = false; this.goLaunch(task, cx); } }, { strict: true });
    this.focus.focus(); // for the answer
  }

  // The launch form's first message starts with where to find the card, when the corral command is installed
  // (asked until it is) and the space is on this computer (another has no board). It is text like any other: what
  // the person changed, typed or cleared is theirs, and isn't touched again. By id, not `me`: the terminal gets
  // its label only once it runs.
  prefill(cx) {
    const L = this.launch;
    const task = this.open;
    const fill = (cx) => {
      if (this.launch !== L || L.msg.value() !== L.pre) return;
      const here = this.corral && !src.spaces().find((s) => s.id === L.space)?.machine;
      const text = here ? `Read your card first: \`corral show ${task}\` (manual: \`corral --skill\`). If no task follows, only tell me where it stands.\n` : "";
      if (text === L.pre) return;
      L.pre = text;
      L.msg.set_value(text);
      this.toEnd(L.msg, text, () => this.launch === L && L.msg.value() === text);
      cx.notify();
    };
    fill(cx);
    if (this.corral || DEMO) return;
    // In a task of its own: an event's cx is stale once its handler returned.
    cx.spawn(async (cx) => {
      this.corral = await exec("sh", ["-c", "command -v corral"]).then((r) => r.code === 0, () => false);
      fill(cx);
    });
  }

  // Another space for the launch form: its machine may have other agents, and no board.
  setSpace(id, cx) {
    this.launch.space = id;
    this.launch.agent = null;
    this.loadAgents(id, cx);
    this.prefill(cx);
  }

  // Keeps a link an agent mentioned on the card, or takes a card's link off it.
  setLink(taskId, url, on, cx) {
    const u = tidyUrl(url);
    this.change((b) => {
      const tk = b.tasks.find((x) => x.id === taskId);
      if (!tk) return;
      const old = Array.isArray(tk.links) ? tk.links : [];
      const same = (x) => typeof x === "string" && linkKey(x) === linkKey(url);
      if (on && (!u || old.some(same))) return;
      const links = on ? [...old, u] : old.filter((x) => !same(x));
      if (links.length) tk.links = links;
      else delete tk.links;
    }, cx);
  }

  // A git worktree to launch in, where Herdr's worktree mod keeps them (~/.herdr/worktrees/<repo>/<branch>),
  // so its open and remove find it. Made from the space's folder: an existing branch is checked out, a new
  // one starts at that folder's HEAD; a checkout already at that path is reused.
  async makeWorktree(space, branch) {
    if (!branch) throw new Error("Type a branch name for the worktree.");
    const on = space.machine ?? null;
    const git = async (cwd, args) => {
      const r = await exec("git", args, { cwd, on });
      return { ok: r.code === 0, out: (r.stdout ?? "").trim(), err: (r.stderr || r.stdout || "").trim() };
    };
    const h = await this.cache.homeOf(on);
    const base = placeOf(space) || h;
    const common = await git(base, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    if (!common.ok) throw new Error(`${base} isn't in a git repository (the space's folder).`);
    const main = common.out.endsWith("/.git") ? common.out.slice(0, -5) : common.out;
    const path = `${h}/.herdr/worktrees/${main.split("/").pop()}/${slug(branch)}`;
    const list = await git(main, ["worktree", "list", "--porcelain"]);
    // Reused only when it holds this branch: "feat/x" and "feat-x" map to the same folder.
    const block = list.out.split("\n\n").find((x) => x.split("\n")[0] === `worktree ${path}`);
    if (block) {
      const has = block.split("\n").find((l) => l.startsWith("branch "))?.slice(18);
      if (has && has !== branch) throw new Error(`${path} already holds branch ${has}.`);
      return path;
    }
    const exists = (await git(main, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`])).ok;
    const r = await git(base, exists ? ["worktree", "add", path, branch] : ["worktree", "add", "-b", branch, path, "HEAD"]);
    if (!r.ok) throw new Error(r.err || "git worktree add failed.");
    return path;
  }

  // mode: "info" (notes, rename, archive, delete) or "launch" (start an agent for it). Again: closes.
  openTask(task, cx, mode = "info") {
    if (!task || (this.open === task.id && this.openMode === mode)) { this.open = null; this.launch = null; return; }
    this.open = task.id;
    this.openMode = mode;
    this.launch = null;
    if (mode === "info") {
      this.notes = this.input("Notes", task.notes ?? "", null, true);
      this.notes.set_auto_grow(2, 10);
      let base = task.notes ?? "";
      this.notes.on("blur", (_e, cx) => { const v = this.notes.value(); if (v !== base) { const from = base; base = v; this.change((b) => { const tk = b.tasks.find((t) => t.id === task.id); if (tk) tk.notes = mergeNotes(from, v, tk.notes ?? ""); }, cx); } });
      return;
    }
    const space = task.space ?? src.spaces().find((s) => s.active)?.id ?? src.spaces()[0]?.id;
    this.launch = {
      space, agent: null, busy: false, error: null, pre: "",
      msg: this.input("First message (optional)", "", null, true),
      custom: this.input("Command, e.g. pi --model x", this.board.prefs?.customCommand ?? "", null),
      worktree: false,
      branch: this.input("Branch (new or existing)", "", null),
    };
    this.launch.branch.on("submit", (_e, cx) => this.commit(cx));
    this.launch.msg.set_auto_grow(2, 6);
    this.launch.msg.on("submit", (e, cx) => this.submitted(this.launch.msg, e, () => this.commit(cx), cx));
    this.focusBox(this.launch.msg);
    this.loadAgents(space, cx);
    this.prefill(cx);
  }

  loadAgents(spaceId, cx) {
    const m = src.spaces().find((s) => s.id === spaceId)?.machine ?? "";
    if (this.known[m]) { this.launch.agent ??= this.known[m].find((k) => k.installed)?.key; return; }
    cx.spawn(async (cx) => {
      this.known[m] = await knownAgents({ on: m || null });
      if (this.launch) this.launch.agent ??= this.known[m].find((k) => k.installed)?.key;
      cx.notify();
    });
  }

  // True while dragging and just after a drop: the release also counts as a click, which must not act.
  wasDrag() { return !!this.drag || Date.now() - (this.dragEnd ?? 0) < 300; }

  goTo(a) {
    // The release happens in another view: forget the press, or coming back starts a drag.
    this.press = this.drag = this.over = this.outside = null;
    run("pane.focus", { pane: a.pane });
    if (props()?.overlay) this.closePopup();
    else flip("main", false);
  }

  // Each box finishes only itself: opening another one (which replaces this.rename) still saves this one.
  startRename(kind, id, value, fresh = false) {
    const key = kind === "new" ? "new" : fresh ? "newcolumn" : `${kind}:${id}`;
    // A name that couldn't be saved last time is still there.
    const kept = this.names.get(key)?.shift();
    if (!this.names.get(key)?.length) this.names.delete(key);
    value = kept ?? value;
    const s = this.input("Name", value, null);
    const r = { kind, id, state: s, fresh, key };
    s.on("submit", (_e, cx) => this.finishRename(cx, r));
    s.on("blur", (_e, cx) => this.finishRename(cx, r));
    this.rename = r;
    this.focusBox(s);
    this.toEnd(s, value, () => this.rename === r);
  }

  // Esc: nothing is saved, and a column just added (still "New column") goes away again.
  cancelRename(cx) {
    const r = this.rename;
    if (!r) { this.focus.focus(); return; } // the filter box: esc hands the keyboard back to the board
    r.done = true;
    this.rename = null;
    if (r.kind === "column" && r.fresh) this.change((b) => { b.columns = b.columns.filter((c) => c.id !== r.id); }, cx);
    this.focus.focus();
  }

  // What a box does when its text can't be saved: kept for the next box of its kind.
  keepName(r, v) {
    return {
      failed: () => { this.names.set(r.key, [...(this.names.get(r.key) ?? []), v]); },
      say: (why) => (r.kind === "new" ? `Couldn't add the task: ${why}. Add one again (n): what you typed is kept.` : `Couldn't save the name: ${why}. Edit it again: what you typed is kept.`),
    };
  }

  finishRename(cx, r = this.rename) {
    if (!r || r.done) return;
    r.done = true;
    if (this.rename === r) this.rename = null;
    const v = r.state.value().trim();
    this.refocus(r.state);
    if (!v) {
      if (r.kind === "column" && r.fresh) this.change((b) => { b.columns = b.columns.filter((c) => c.id !== r.id); }, cx);
      cx.notify(); return;
    }
    // At the top, where its draft was, and selected, so e, a and i act on it straight away.
    if (r.kind === "new") {
      const id = newId("t");
      // Under a space filter it belongs to that space, so the filter keeps showing it.
      const sp = this.spaceFilter;
      this.change((b) => { const tk = this.newTask(b, r.id, v); tk.id = id; if (sp) tk.space = sp; this.place(b, id, r.id, 0); }, cx, this.keepName(r, v));
      const c = (this.cols ?? []).findIndex((x) => x.id === r.id);
      if (c >= 0) { this.follow = { id, c }; this.sel = { c, i: 0 }; }
    }
    if (r.kind === "task") this.change((b) => { const tk = b.tasks.find((t) => t.id === r.id); if (tk) tk.title = v; }, cx, this.keepName(r, v));
    if (r.kind === "column") this.change((b) => { const c = b.columns.find((x) => x.id === r.id); if (c) c.name = v; }, cx, this.keepName(r, v));
    if (r.kind === "inbox") {
      const a = src.agents().find((x) => x.address === r.id);
      if (!a) return;
      const id = newId("t");
      this.label(a.address, id);
      this.change((b) => { if (b.columns[0]) this.newTask(b, b.columns[0].id, v, a).id = id; }, cx, { addrs: [a.address], ...this.keepName(r, v) });
      // Selected in its column, so a, i and L act on it at once.
      if ((this.cols ?? []).length > 1) { this.follow = { id, c: 1 }; this.sel = { c: 1, i: Infinity }; }
    }
    cx.notify();
  }

  // A draft card at the top of the column: Enter or leaving the field with text creates it, Esc cancels.
  addTask(col, _cx) {
    if (!col) return;
    const c = (this.cols ?? []).findIndex((x) => x.id === col);
    if (c >= 0) { this.sel = { c, i: 0 }; this.follow = null; this.pickAgent = null; }
    this.startRename("new", col, "");
  }

  ask(text, yes, extra) { this.bar = { kind: "confirm", text, yes, ...extra }; }

  columnAction(action, col, cx) {
    this.colMenu = null;
    const b = this.board;
    const i = b.columns.findIndex((c) => c.id === col);
    if (action === "rename") return this.startRename("column", col, b.columns[i].name);
    if (action === "delete") {
      if (b.columns.length <= 1) { this.bar = { kind: "note", text: "The board keeps at least one column." }; return; }
      if (b.tasks.some((t) => t.column === col)) { this.bar = { kind: "note", text: `Move its tasks first${this.filter || this.spaceFilter ? " (a filter may hide some)" : ""}.` }; return; }
      // Checked again on the board being saved: an agent may have moved a task here since.
      return this.change((b) => {
        if (b.columns.length > 1 && !b.tasks.some((t) => t.column === col)) b.columns = b.columns.filter((c) => c.id !== col);
      }, cx);
    }
    if (action === "left" || action === "right") {
      const j = action === "left" ? i - 1 : i + 1;
      if (j < 0 || j >= b.columns.length) return;
      if (this.sel.c === i + 1) this.sel.c = j + 1; // the selection goes with the column (cols has the Inbox first)
      return this.change((b) => { const [c] = b.columns.splice(i, 1); b.columns.splice(j, 0, c); }, cx);
    }
    if (action === "add" || action === "before") {
      const id = newId("c");
      this.change((b) => { b.columns.splice(action === "add" ? i + 1 : i, 0, { id, name: "New column" }); }, cx, {
        // No column to name: its box goes too, and the name typed so far is kept.
        failed: () => {
          const r = this.rename;
          if (r?.id !== id) return;
          r.done = true;
          this.rename = null;
          const v = r.state.value().trim();
          if (v) this.keepName(r, v).failed();
          this.refocus(r.state);
        },
      });
      this.startRename("column", id, "", true);
    }
  }

  // A textarea's "submit" comes for any Enter. On Shift+Enter the textarea inserts the line break itself
  // (as in Claude Code), so only a plain Enter acts.
  submitted(_state, e, act, _cx) {
    if (!e?.shift) act();
  }

  // Enter in notes or the first message: save the note, or launch from the open launch form.
  commit(cx) {
    if (this.notesEdit) this.saveNotes(cx);
    else if (this.launch && this.open) { const tk = this.task(this.open); if (tk) this.goLaunch(tk, cx); }
    cx.notify();
  }

  // ---- keys ----

  key(e, cx) {
    const k = e.keystroke;
    // Esc during a drag (or a press about to become one) ends it, nothing dropped.
    if (k === "escape" && (this.drag || this.press)) { this.endDrag(); cx.notify(); return; }
    // Whatever a key selects is scrolled into view (render does it, once the columns are known). Not on a
    // click: the board would jump under the mouse as a drag starts.
    this.reveal = true;
    // The card too, but not for keys typed into a box (a tall card being edited would jump to its top).
    this.revealCard = this.typing ? 0 : Date.now();
    if (this.typing) {
      if (k === "escape") {
        // Esc on notes: unchanged closes; changed asks before discarding (a long note mustn't be lost to a
        // stray key). Esc cancels a rename.
        const ed = this.notesEdit;
        const wait = this.waitEdit?.boxes.some((s) => this.inputs.has(s)) ? this.waitEdit : null;
        if (wait) this.escWait(wait, cx);
        else if (ed && ed.state.value().trim() === ed.before.trim()) this.cancelNotes(ed, cx);
        else if (ed) {
          ed.asking = true; // the field loses the keyboard now; that blur must not save
          this.focus.focus();
          this.ask("Discard your changes to the note?", (cx) => this.cancelNotes(ed, cx), {
            no: () => { ed.asking = false; this.focusBox(ed.state); },
          });
        } else this.cancelRename(cx);
        cx.notify();
      }
      // The two boxes of what a card waits for: ↓ and ↑ go from one to the other.
      const boxes = this.waitEdit?.boxes ?? [];
      if (k === "down" && this.inputs.has(boxes[0])) this.focusBox(boxes[1]);
      if (k === "up" && this.inputs.has(boxes[1])) this.focusBox(boxes[0]);
      return;
    }
    const cols = this.cols ?? [];
    const col = cols[this.sel.c];
    const item = col?.items[this.sel.i];
    // A task just moved by key may not be in its new column yet (the store writes in the background):
    // keys act on it, not on whatever the selection landed on meanwhile, so H/L can be pressed repeatedly.
    const pending = this.follow ? this.task(this.follow.id) : null;
    if (!pending) this.follow = null;
    const task = pending ?? (item?.kind === "task" ? item.task : null);
    const clamp = () => { this.sel.c = Math.max(0, Math.min(cols.length - 1, this.sel.c)); this.sel.i = Math.max(0, Math.min((cols[this.sel.c]?.items.length ?? 1) - 1, this.sel.i)); };
    // Moves the selected task to column j (at its end) and keeps it selected; an Inbox agent becomes a new
    // task there, named after it, as when it's dropped on a column. ask: into Waiting, it asks what for.
    const sendTo = (j, ask = false) => {
      if (j < 1 || j >= cols.length) return;
      if (task) {
        const move = (how) => this.change((b) => this.place(b, task.id, cols[j].id, Infinity), cx, how);
        this.follow = { id: task.id, c: j };
        if (ask) this.intoWaiting(task.id, cols[j].id, task.id, cx, move);
        else move();
      } else if (item?.kind === "inbox") {
        const a = item.agent;
        const id = newId("t");
        this.label(a.address, id);
        const move = (how) => this.change((b) => { this.newTask(b, cols[j].id, agentName(a), a).id = id; this.place(b, id, cols[j].id, Infinity); }, cx, { addrs: [a.address], ...how });
        this.follow = { id, c: j };
        if (ask) this.intoWaiting(id, cols[j].id, a.address, cx, move);
        else move();
      } else return;
      this.sel = { c: j, i: Infinity };
    };
    const moveCol = (d) => sendTo((pending ? this.follow.c : this.sel.c) + d);
    if (this.bar?.kind === "confirm") {
      if (k === "y" || (k === "enter" && !this.bar.strict)) {
        if (this.bar.neverOn) this.change((bd) => { bd.prefs = { ...bd.prefs, confirmDone: false }; }, cx);
        this.bar.yes(cx); this.bar = null;
      }
      else if (k === "a" && this.bar.never) this.bar.neverOn = !this.bar.neverOn; // "always": Don't ask again
      else if (k === "n" || k === "escape") { const no = this.bar.no; this.bar = null; no?.(cx); }
      cx.notify(); return;
    }
    if (this.archiveView) { this.archiveKey(k, cx); return; }
    // The open column menu: its letters, esc closes it.
    if (this.colMenu) {
      const hit = COL_MENU.find((x) => x[2] === k);
      const id = this.colMenu;
      this.colMenu = null;
      if (hit) this.columnAction(hit[0], id, cx);
      cx.notify(); return;
    }
    if (this.bar?.kind === "move") {
      const n = parseInt(k, 10);
      if (n >= 1 && n < cols.length) sendTo(n, true);
      this.bar = null; cx.notify(); return;
    }
    // The card's links by number (p): a digit opens one, or takes it off after x.
    if (this.bar?.kind === "links") {
      const b = this.bar;
      const u = taskLinks(this.task(b.task))[parseInt(k, 10) - 1];
      if (k === "x" || k === "d") { b.off = !b.off; cx.notify(); return; }
      this.bar = null;
      if (u && parseInt(k, 10) <= 9) { if (b.off) this.setLink(b.task, u, false, cx); else openUrl(u); }
      cx.notify(); return;
    }
    // A picked agent's links (p): a digit keeps that one on the card, or takes it off again.
    if (this.bar?.kind === "keep") {
      const b = this.bar;
      this.bar = null;
      const tk = this.task(b.task);
      const row = tk?.agents.find((r) => r.address === b.address);
      const l = row && parseInt(k, 10) <= 9 ? rowLinks(row, true)[parseInt(k, 10) - 1] : null;
      if (l) this.setLink(b.task, l.u, !taskLinks(tk).some((x) => linkKey(x) === linkKey(l.u)), cx);
      cx.notify(); return;
    }
    // The open launch form: s / p open the space / agent picker (j k, enter picks, esc closes it), w toggles
    // a new worktree, i (or tab) goes back to the message, enter launches. Other keys work as usual.
    if (this.launch && this.open) {
      const L = this.launch;
      const pk = L.pick && L.pickers?.[L.pick];
      if (pk) {
        if (k === "j" || k === "down") L.hi = Math.min(pk.options.length - 1, (L.hi ?? 0) + 1);
        else if (k === "k" || k === "up") L.hi = Math.max(0, (L.hi ?? 0) - 1);
        else if (k === "enter") { const o = pk.options[L.hi ?? 0]; L.pick = null; if (o) pk.onPick(o, cx); }
        else if (k === "escape") L.pick = null;
        cx.notify(); return;
      }
      const openPicker = (id) => { const p = L.pickers?.[id]; if (!p) return; L.pick = id; L.hi = Math.max(0, p.options.findIndex((o) => o.key === p.value)); };
      const tk = this.task(this.open);
      const hit = { s: () => openPicker(`psp-${this.open}`), p: () => openPicker(`pag-${this.open}`),
        w: () => { L.worktree = !L.worktree; if (L.worktree) this.focusBox(L.branch); },
        i: () => this.focusBox(L.msg),
        enter: () => { if (tk) this.goLaunch(tk, cx); } }[k];
      if (hit) { hit(); cx.notify(); return; }
    }
    // Adding an Inbox agent to a task (t): the usual keys move to a task, enter adds it there, esc cancels.
    if (this.attach) {
      if (k === "escape") { this.attach = null; cx.notify(); return; }
      if (k === "enter") {
        const at = this.attach;
        this.attach = null;
        const a = src.agents().find((x) => x.address === at.address);
        if (task && a) {
          this.label(a.address, task.id);
          this.change((b) => { const tk = b.tasks.find((x) => x.id === task.id); if (tk && !tk.agents.some((r) => r.address === a.address)) tk.agents.push(this.rowFrom(a)); }, cx, { addrs: [a.address] });
        }
        cx.notify(); return;
      }
      if (!NAV.includes(k)) return;
    }
    // Picking one of the selected task's agents (enter): j k move, enter opens it, anything else leaves.
    if (this.pickAgent != null && task) {
      const rows = this.shownRows(task);
      const x = rows[this.pickAgent];
      if (k === "j" || k === "down") { this.pickAgent = Math.min(rows.length - 1, this.pickAgent + 1); cx.notify(); return; }
      if (k === "k" || k === "up") { this.pickAgent = Math.max(0, this.pickAgent - 1); cx.notify(); return; }
      if (k === "enter") { this.pickAgent = null; this.actOnRow(task, x, cx); cx.notify(); return; }
      if (k === "a") { this.pickAgent = null; this.openTask(task, cx, "launch"); cx.notify(); return; }
      // 1–9: open that link of the picked agent (numbered newest first).
      const n = parseInt(k, 10);
      if (n >= 1 && n <= 9 && x) { const l = rowLinks(x.r, true)[n - 1]; if (l) openUrl(l.u); cx.notify(); return; }
      if (k === "p" && x) { if (linksOf(x.r).length) this.bar = { kind: "keep", task: task.id, address: x.r.address }; cx.notify(); return; }
      // d or x: this agent leaves the task (back to the Inbox; its terminal keeps running). Never the task.
      if ((k === "x" || k === "d") && x) {
        this.unlist(task.id, x.r.address, cx);
        this.pickAgent = Math.max(0, Math.min(this.pickAgent, rows.length - 2));
        if (rows.length <= 1) this.pickAgent = null;
        cx.notify(); return;
      }
      // Any other key leaves agent selection. Only moving to another column carries on; card keys (delete,
      // archive, move...) are swallowed, so a key meant for the agent can't act on the whole task.
      this.pickAgent = null;
      if (!["h", "l", "left", "right"].includes(k)) { cx.notify(); return; }
    }
    const helpWasOpen = this.bar?.kind === "help";
    this.bar = null;
    this.alert = null;
    // Moving the selection yourself stops it following a moved task.
    if (NAV.includes(k)) this.follow = null;
    // An editor kept open (its date can't be read) while the board has the keyboard: esc closes that first.
    if (k === "escape" && this.waitEdit) { this.escWait(this.waitEdit, cx); cx.notify(); return; }
    switch (k) {
      case "h": case "left": this.sel.c--; break;
      case "l": case "right": this.sel.c++; break;
      case "j": case "down": this.sel.i++; break;
      case "k": case "up": this.sel.i--; break;
      case "g": this.sel.i = 0; break;
      case "G": case "shift-g": this.sel.i = Infinity; break;
      case "H": case "shift-h": case "shift-left": moveCol(-1); break;
      case "L": case "shift-l": case "shift-right": moveCol(1); break;
      case "K": case "shift-k": case "shift-up":
        // Relative to the card shown next to it, so cards a filter hides don't count.
        if (task && !pending && col.id !== INBOX && this.sel.i > 0) { const ids = this.order(col); this.reorder(col, ids[this.sel.i], ids[this.sel.i - 1], null, this.sel.i - 1, cx); this.sel.i--; } break;
      case "J": case "shift-j": case "shift-down":
        if (task && !pending && col.id !== INBOX && this.sel.i < col.items.length - 1) { const ids = this.order(col); this.reorder(col, ids[this.sel.i], null, ids[this.sel.i + 1], this.sel.i + 1, cx); this.sel.i++; } break;
      case "p": if (task) this.bar = taskLinks(task).length ? { kind: "links", task: task.id } : { kind: "note", text: "No links on this card yet: pick an agent (enter), then p keeps one of its links here." }; break;
      case "m": if (task || item?.kind === "inbox") this.bar = { kind: "move" }; break;
      case "space": {
        if (!task) break;
        const done = this.doneColumn();
        if (!done) { this.bar = { kind: "note", text: "No Done column: name a column Done." }; break; }
        if (task.column === done.id) break;
        const go = (cx) => this.change((b) => this.place(b, task.id, done.id, Infinity), cx);
        if (this.board.prefs?.confirmDone === false) go(cx);
        else this.ask(`Move "${task.title}" to ${done.name}?`, go, { never: true });
        break;
      }
      case "n": if (col && col.id !== INBOX) this.addTask(col.id, cx); break;
      case "c": if (col && col.id !== INBOX) this.colMenu = col.id; break;
      case "e":
        if (task) this.startRename("task", task.id, task.title);
        else if (item?.kind === "inbox") this.startRename("inbox", item.id, agentName(item.agent));
        break;
      case "enter":
        if (task && task.agents.length) this.pickAgent = 0;
        else if (item?.kind === "inbox") this.goTo(item.agent);
        break;
      // One thing at a time: the launch form, then the text filter, then the space filter.
      case "escape":
        if (this.open) { this.open = null; this.launch = null; }
        else if (this.filter) { this.filterState.set_value(""); this.filter = ""; }
        else this.spaceFilter = null;
        break;
      case "a": if (task) this.openTask(task, cx, "launch"); break;
      case "i": if (task) this.startNotes(task); break;
      case "w": if (task) this.startWait(task.id, cx); break;
      case "x": if (task) this.shelve(task, cx); break;
      case "d": if (task) this.ask(`Delete "${task.title}"?`, (cx) => this.shelve(task, cx, true)); break;
      case "u": this.undo(cx); break;
      case "U": case "shift-u": case "ctrl-r": this.undo(cx, true); break;
      case "A": case "shift-a": this.archiveView = { i: 0 }; this.open = null; this.launch = null; break;
      case "t":
        // An Inbox agent onto an existing task: pick the task with the usual keys, enter adds it.
        if (item?.kind === "inbox") { this.attach = { address: item.id, name: agentName(item.agent) }; this.sel = { c: Math.min(1, cols.length - 1), i: 0 }; }
        break;
      case "X": case "shift-x": this.askClearDone(); break;
      case "/": this.focusBox(this.filterState); break;
      case "s": case "S": case "shift-s": {
        // The space chips, in turn: s forward, S back, through "All".
        const ids = [null, ...src.spaces().map((x) => x.id).filter((id) => this.board.tasks.some((tk) => this.spacesOf(tk, this.ags).has(id)) || (this.inboxAll ?? []).some((a) => a.space === id))];
        const at = Math.max(0, ids.indexOf(this.spaceFilter));
        this.spaceFilter = ids[(at + (k === "s" ? 1 : ids.length - 1)) % ids.length];
        break;
      }
      case "?": case "shift-/": if (!helpWasOpen) this.bar = { kind: "help" }; break;
      default: {
        const n = parseInt(k, 10);
        if (task && n >= 1 && n <= 9) {
          this.actOnRow(task, this.shownRows(task)[n - 1], cx);
        }
        return;
      }
    }
    clamp();
    cx.notify();
  }

  clearDone(cx) {
    const done = this.doneColumn()?.id;
    if (!done) return;
    this.change((b) => {
      const now = Date.now();
      b.archive.push(...b.tasks.filter((t) => t.column === done).map((t) => ({ ...t, archived: now })));
      b.tasks = b.tasks.filter((t) => t.column !== done);
    }, cx);
  }

  // ---- drawing ----

  // An outline for an agent that's waiting on you: done (finished, not looked at yet) strongest, needs you in
  // its own color, idle (finished and seen) faint. A working agent's is part yellow and breathes (agentRow).
  tone(t, s) {
    if (s === "blocked") return alpha(t.blocked, "cc");
    if (s === "done") return alpha(t.done, "cc");
    if (s === "idle") return alpha(t.done, "55");
    if (s === "working") return alpha(t.working, "66"); // the floor of its breathing outline
    return null;
  }

  status(t, s, reason) {
    if (s === "working") return svg(`${ICONS}/spinner.svg`).size(12).mx(1).flex_none().text_color(t.working).spin(900);
    if (s === "blocked") return div().flex_none().px(6).h(18).rounded(5).bg(alpha(t.blocked, "26")).text_size(10.5).font_semibold().text_color(t.blocked).flex().items_center().child("Needs you").when(!!reason, (el) => el.id(`r-${Math.random()}`).tooltip(reason));
    if (s === "idle") return div().size(7).mx(3).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
    if (s === "done") return div().size(7).mx(3).flex_none().rounded(4).bg(t.done);
    return null;
  }

  cacheBadge(t, term, now) {
    const w = warmth(this.cache.info(term), now);
    if (!w) return null;
    if (w.cold) return div().flex_none().text_size(10.5).text_color(t.dim).child("cold");
    const c = warmthColor(t, w.share);
    // Nearly out (the red end): it breathes, like a working agent's outline, a little faster.
    return div().flex_none().px(5).h(16).rounded(4).bg(alpha(c, "33")).text_color(c).text_size(10.5).font_semibold().flex().items_center()
      .when(w.share < 0.2, (el) => el.loop("opacity", { from: 0.35, to: 1, period: 1200 }))
      .child(w.text);
  }

  agentRow(t, row, st, now, hovered, taskId, picked, num, showX, hints, here = () => {}, pick = () => {}) {
    const live = st.state === "live";
    const resumable = st.state === "ended" && !!row.session && !st.elsewhere;
    const a = st.agent;
    const sp = src.spaces().find((s) => s.id === (a?.space ?? row.space));
    const pic = icon(a?.program, 14, t.foreground);
    // Each agent is its own faint block (live ones tinted), so neighbours read apart without inner borders.
    return v_flex().id(`ar-${row.address}`).gap(4).px(4).py(4).rounded(6).text_size(12)
      .when(st.state !== "ended" && !picked, (el) => el.bg(alpha(t.foreground, "0a")))
      // Always a 1px border on live rows (clear while working), so a status change doesn't shift the row.
      .when(live, (el) => el.border(1).border_color(this.tone(t, a.status) ?? alpha(t.foreground, "00")))
      // Working: a yellow outline that breathes between part and full yellow: a full one fading in and out over
      // the row's own part-yellow border (Herdr animates opacity natively; a line running round isn't possible).
      .when(live && a.status === "working", (el) => el.relative().child(div().absolute().top(-1).left(-1).right(-1).bottom(-1)
        .rounded(6).border(1).border_color(t.working).loop("opacity", { from: 0, to: 1, period: 1600 })))
      .when(picked, (el) => el.bg(t.selected))
      .when(live, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover))
        // A row can be dragged to another task, a column (a new task) or the Inbox (out of its task).
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation();
          this.focus.focus();
          here();
          this.revealCard = 0;
          this.press = { kind: "agent", from: taskId, id: row.address, x: e.position.x, y: e.position.y, dx: e.local_position?.x ?? 0, dy: e.local_position?.y ?? 0, title: agentName(a) };
          cx.notify();
        })
        .on_click((_e, cx) => { cx.stop_propagation(); if (!this.wasDrag()) this.goTo(a); }))
      // An ended Claude agent: dashed, and a click resumes its conversation in a new tab.
      .when(resumable, (el) => el.border(1).border_dashed().border_color(t.border).cursor_pointer().hover((s) => s.bg(t.hover))
        .tooltip("Resume this conversation")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); here(); if (!this.wasDrag()) cx.spawn((cx) => this.revive(taskId, row, cx)); }))
      // The top: number, icon, name and space, status and cache, ×. The links go under it, across the row.
      .child(h_flex().gap(6).items_start()
      .child(div().pt(1).w(8).flex_none().child(this.kbd(t, num, hints)))
      .child(div().pt(1).w(14).flex_none().when(!!pic, (el) => el.child(pic)))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().text_color(live ? t.foreground : t.dim).child(live ? agentName(a) : (row.name || this.task(taskId)?.title || row.address)))
        .child(h_flex().gap(5).items_center().min_w(0)
          .when(!!sp, (el) => el.child(spaceTile(t, sp, 13)))
          .child(div().truncate().text_size(10.5).text_color(t.dim).child(sp?.name ?? ""))
          .when(live && !!waited(a.status, st.term, now), (el) => el.child(div().flex_none().text_size(10.5)
            .text_color(a.status === "blocked" ? t.blocked : t.dim).child(`· ${waited(a.status, st.term, now)}`))))
        )
      // Status on top, cache time under it, right-aligned together.
      .child(v_flex().flex_none().gap(2).items_end()
        .child(h_flex().h(16).items_center()
          .when(live, (el) => el.child(this.status(t, a.status, this.cache.info(st.term)?.waitingFor) ?? div()))
          .when(st.state === "starting", (el) => el.child(div().text_size(10.5).text_color(t.dim).child("starting…")))
          .when(st.state === "unknown", (el) => el.child(div().text_size(10.5).text_color(t.dim).child("away")))
          .when(st.state === "ended", (el) => el.child(div().text_size(10.5).text_color(resumable ? t.muted : t.dim).child(resumable ? "↻ resume" : st.elsewhere ? "on another task" : "ended"))))
        .when(live, (el) => el.child(this.cacheBadge(t, st.term, now) ?? div())))
      .child(h_flex().h(16).flex_none().gap(3).items_center()
        .child(this.kbd(t, "x", showX))
        // Always there (keeps the row's width); visible on hover or while this row is picked.
        .child(div().id(`rm-${row.address}`).px(2).text_color(t.dim).when(!(hovered || showX), (el) => el.opacity(0)).hover((s) => s.text_color(t.foreground)).tooltip("Back to the Inbox")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); here(); this.unlist(taskId, row.address, cx); })
          .child("×"))))
      .when(!!row.links?.length, (el) => el.child(this.linksBlock(t, row, picked, now, pick, taskId, here)));
  }

  // One link as a chip; a click opens it. A GitHub PR with a known state takes its state's color, any other link
  // the accent; an old link fades.
  linkChip(t, id, url, label, fresh = true) {
    const st = this.gh.of(url);
    const c = st ? PR_COLOR[st] ?? t.muted : t.accent;
    return div().id(id).min_w(0).px(5).h(16).rounded(4).flex().items_center()
      .text_size(10.5).font_semibold().text_color(c)
      .bg(alpha(c, "1a")).when(!fresh, (el) => el.opacity(0.5))
      .cursor_pointer().hover((s) => s.bg(alpha(c, "33")))
      .tooltip(st ? `${st} · ${url}` : url)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); openUrl(url); })
      .child(div().truncate().child(label));
  }

  // The card's own links, under its title. While the pointer is on the card each has a × that takes it off.
  cardLinksRow(t, task, links, hovered, here) {
    const numbered = this.bar?.kind === "links" && this.bar.task === task.id;
    return h_flex().flex_wrap().gap(4).items_center().min_w(0).children(links.map((u, i) => h_flex().max_w_full().min_w(0).gap(1).items_center()
      .when(numbered && i < 9, (el) => el.child(this.kbd(t, String(i + 1))))
      .child(this.linkChip(t, `cl-${task.id}-${i}`, u, linkLabel(u)))
      // Always there (keeps the width).
      .child(div().id(`clx-${task.id}-${i}`).flex_none().px(2).text_size(10.5).text_color(t.dim).cursor_pointer().when(!hovered, (el) => el.opacity(0))
        .hover((s) => s.text_color(t.foreground)).tooltip("Take this link off the card")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); here(); this.setLink(task.id, u, false, cx); cx.notify(); })
        .child("×"))));
  }

  // The links an agent printed (PRs, Jira issues), across the row under its name, from the name's left edge.
  // Unpicked: the newest of each repository, one chip per line ("web-app #412"). Picked: every link, grouped
  // under its repository's name, each a numbered line ("1  #412  3h ago"; 1–9 opens it); a link last mentioned an
  // hour or more before the agent's latest is dimmed. A chip's tooltip is its whole link. For the mouse, a dim
  // "+N" / "⋯" chip after the unpicked links picks the row (all links), and "less" under the picked ones unpicks it.
  linksBlock(t, row, picked, now, pick, taskId, here) {
    const more = (id, label, tip, click) => div().id(`${id}-${row.address}`).px(5).h(16).rounded(4).flex().items_center()
      .text_size(10.5).text_color(t.dim).cursor_pointer().hover((s) => s.bg(alpha(t.foreground, "1a")).text_color(t.foreground))
      .tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); click(cx); cx.notify(); })
      .child(label);
    const chip = (l, label, i, fresh) => this.linkChip(t, `pr-${row.address}-${i}`, l.u, label, fresh);
    const kept = new Set(taskLinks(this.task(taskId)).map(linkKey));
    if (!picked) {
      const shown = rowLinks(row, false);
      const hidden = linksOf(row).length - shown.length;
      return v_flex().pl(34).gap(3).items_start().min_w(0)
        .children(shown.map((l, i) => h_flex().max_w_full().min_w(0).child(chip(l, prLabel(l.u), i, true))))
        .child(more("prs-all", hidden > 0 ? `+${hidden} more` : "⋯", "All links, by repository, with when each was mentioned", pick));
    }
    let n = 0;
    // Dimmed: mentioned an hour or more before the agent's latest link (an earlier round, most likely); links
    // mentioned close together (a dev and a prod PR, say) all stay lit. Unknown age: lit.
    const latest = Math.max(...linksOf(row).map((x) => x.at ?? 0));
    return v_flex().pl(20).gap(6).min_w(0).child(v_flex().gap(6).min_w(0).children(linkGroups(row).map((g) => v_flex().gap(3).min_w(0)
      // A click on the group's name opens its repository (or Jira project); mouse only.
      .child(h_flex().pl(14).min_w(0).child(div().id(`grp-${row.address}-${g.g}`).min_w(0).truncate().text_size(10.5).text_color(t.dim)
        .cursor_pointer().hover((s) => s.text_color(t.foreground)).tooltip(groupUrl(g.links[0].u))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); openUrl(groupUrl(g.links[0].u)); })
        .child(g.name)))
      .children(g.links.map((l) => {
        const i = n++;
        return h_flex().gap(6).items_center().min_w(0).when(i >= 9, (el) => el.opacity(0.6))
          .child(div().w(8).flex_none().child(this.kbd(t, i < 9 ? String(i + 1) : "")))
          .child(chip(l, shortLabel(l.u), i, !l.at || latest - l.at < 3600000))
          .when(!!l.at, (el) => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(`${ago(l.at, now)} ago`)))
          .child(more(`keep-${i}`, kept.has(linkKey(l.u)) ? "on card" : "keep", kept.has(linkKey(l.u)) ? "Take it off the card (p)" : "Keep it on the card (p)",
            (cx) => { here(); this.setLink(taskId, l.u, !kept.has(linkKey(l.u)), cx); }));
      })))))
      .child(h_flex().pl(10).child(more("prs-less", "less", "Back to the newest of each repository", () => { this.pickAgent = null; })));
  }

  // Hover bookkeeping shared by cards and column bodies while dragging.
  track(e, over, cx) {
    if (!this.backOnBoard(e)) { cx.notify(); return; }
    this.mouse = e.position;
    if (this.press && !this.drag && Math.abs(e.position.x - this.press.x) + Math.abs(e.position.y - this.press.y) > 4) this.drag = true;
    if (this.drag) { this.over = over; cx.notify(); }
    // Not stopped: the columns area above notes where it is (for autoscroll); this tells the column body and
    // the board that the target is already set.
    this.moveTracked = true;
  }

  // Where a drop on this card would land, with the pointer `local` px below its top (of `h`): an Inbox entry
  // or agent row over a task's middle half joins it, else the spot above or below the card.
  cardOver(col, item, i, local, h) {
    const attach = (this.press?.kind === "inbox" || this.press?.kind === "agent") && item.kind === "task" && local > h * 0.25 && local < h * 0.75;
    return attach ? { task: item.id } : { col: col.id, index: local < h / 2 ? i : i + 1 };
  }

  // The column's own space: the gaps between cards, and below the last. In a gap, the spot the mouse came
  // from (the half of the card above or below) still holds. Coming in from elsewhere overAt finds the gap; this
  // is for below the last card, or cards not measured yet: the end.
  bodyOver(col) {
    return this.over?.col === col.id && this.over.index != null ? this.over : { col: col.id, index: col.items.length };
  }

  maxY(id) { return Math.max(0, (this.contentH.get(id) ?? 0) - (this.bodyH.get(id) ?? 0)); }
  // A column whose content shrank (a card left) mustn't stay scrolled past its end.
  clampY(id, cx) {
    const y = this.scrollY.get(id) ?? 0;
    if (y > this.maxY(id)) { this.scrollY.set(id, this.maxY(id)); cx.notify(); }
  }
  // The pointer m (window px) inside the columns area, and the area's size, in written px.
  inView(m) {
    const vb = this.viewBox, z = zoom();
    return vb && m ? { x: (m.x - vb.x) / z, y: (m.y - vb.y) / z, w: vb.width / z, h: vb.height / z } : null;
  }
  // The column at x (written px from the area's left), from the sideways scroll; null between columns.
  colAt(x) {
    const off = x - 10 + (this.scrollX ?? 0);
    const c = Math.floor(off / (COL_W + 10));
    return off - c * (COL_W + 10) <= COL_W ? (this.cols ?? [])[c] ?? null : null;
  }
  // Card i's top within its column's content, and its height; null while a card isn't measured yet.
  cardPos(col, i) {
    let y = 0;
    if (this.rename?.kind === "new" && this.rename.id === col.id) {
      const h = this.cardH.get(`draft-${col.id}`);
      if (h == null) return null;
      y = h + GAP;
    }
    for (let j = 0; j < col.items.length; j++) {
      const h = this.cardH.get(col.items[j].id);
      if (h == null) return null;
      if (j === i) return { top: y, h };
      y += h + GAP;
    }
    return null;
  }

  // Where a drag would land with the pointer at m, worked out from the layout (column positions, card heights,
  // scroll offsets) rather than from mouse events: autoscroll moves the board under a still pointer, and no
  // event says what is under it now. Undefined when it can't tell (a card not measured yet): keep the target.
  overAt(m) {
    const p0 = this.inView(m);
    if (!p0) return undefined;
    const col = this.colAt(p0.x);
    if (!col) return null;
    if (this.colMenu === col.id) return undefined; // a menu pushes the body down by a height we don't know
    // Columns start 10px into the area, under a 32px header.
    const top = 10 + 32;
    if (p0.y < top || p0.y > top + (this.bodyH.get(col.id) ?? 0)) return null;
    const y = p0.y - top + (this.scrollY.get(col.id) ?? 0);
    for (let i = 0; i < col.items.length; i++) {
      const p = this.cardPos(col, i);
      if (!p) return undefined;
      // The gap above this card: the spot the mouse came from holds, and from elsewhere it is this one.
      if (y < p.top) return this.over?.col === col.id && this.over.index != null ? this.over : { col: col.id, index: i };
      if (y <= p.top + p.h) return this.cardOver(col, col.items[i], i, y - p.top, p.h);
    }
    return this.bodyOver(col);
  }

  // One autoscroll step for the pointer where it is: the board sideways near the columns area's sides, the
  // column under it near its top (its header counts) or bottom. `dry` only says whether there is one.
  autoStep(dry) {
    const m = this.mouse, p = this.inView(m);
    if (!this.drag || !p || this.archiveView) return false;
    const out = this.outside;
    if (!out && (p.x < 0 || p.x > p.w || p.y < 0 || p.y > p.h)) return false;
    // d: how far inside the edge (negative: past it, full speed). Outside the board: full speed the way the
    // pointer left, measured from where it was last seen.
    const speed = (d) => (d >= EDGE ? 0 : Math.round(2 + (AUTO_MAX - 2) * ((EDGE - Math.max(0, d)) / EDGE) ** 2));
    const maxX = Math.max(0, (this.cols ?? []).length * (COL_W + 10) + 10 - p.w);
    const x = this.scrollX ?? 0;
    let dx = 0;
    if (out) dx = out === "left" && x > 0 ? -AUTO_MAX : out === "right" && x < maxX ? AUTO_MAX : 0;
    else {
      if (x > 0) dx -= speed(p.x);
      if (x < maxX) dx += speed(p.w - p.x);
    }
    const col = this.colAt(Math.max(0, Math.min(p.w - 1, p.x)));
    let dy = 0;
    const y = col ? this.scrollY.get(col.id) ?? 0 : 0;
    if (col && this.colMenu !== col.id) {
      const top = 10 + 32;
      const bottom = top + (this.bodyH.get(col.id) ?? 0);
      if (out) dy = out === "top" && y > 0 ? -AUTO_MAX : out === "bottom" && y < this.maxY(col.id) ? AUTO_MAX : 0;
      else {
        if (p.y >= top - 32 && y > 0) dy -= speed(p.y - top);
        if (p.y <= bottom + 10 && y < this.maxY(col.id)) dy += speed(bottom - p.y);
      }
    }
    if (dry || (!dx && !dy)) return !!(dx || dy);
    if (dx) this.scrollX = Math.max(0, Math.min(maxX, x + dx));
    if (dy) this.scrollY.set(col.id, Math.max(0, Math.min(this.maxY(col.id), y + dy)));
    // Outside, the last target stays: nothing is under a pointer that isn't on the board.
    if (!out) this.retarget();
    return true;
  }

  // The pointer left the board mid-drag: the drag stays (ghost and target too) and the board keeps scrolling
  // the way it left, by the root box edge nearest its last position. A press that hadn't become a drag ends.
  leftBoard(cx) {
    if (!this.drag) { this.press = this.over = null; return; }
    const m = this.mouse, b = this.rootBox;
    if (!m || !b) return;
    const d = { left: m.x - b.x, right: b.x + b.width - m.x, top: m.y - b.y, bottom: b.y + b.height - m.y };
    this.outside = Object.keys(d).reduce((a, k) => (d[k] < d[a] ? k : a), "left");
    this.autoscroll(cx);
  }

  // The first move back on the board after leaving it mid-drag: with the left button still held the drag
  // carries on; released outside (no mouse-up ever reached us), it ends with nothing dropped. False: ended.
  backOnBoard(e) {
    if (!this.outside) return true;
    this.outside = null;
    if (e.pressed_button === "left") return true;
    this.endDrag();
    return false;
  }

  // Ends a drag without a drop: the card stays where it was, and a release right after isn't a click.
  endDrag() {
    if (this.drag) this.dragEnd = Date.now();
    this.press = this.drag = this.over = this.outside = null;
  }

  // The board moved under the pointer (autoscroll, or a wheel during a drag): what's under it now.
  retarget() {
    if (!this.drag || !this.mouse) return;
    const over = this.overAt(this.mouse);
    if (over !== undefined) this.over = over;
  }

  // Starts the autoscroll loop when the pointer is in an edge zone during a drag. One loop at a time; it
  // keeps going while the pointer is held still and ends by itself once the drag ends (a drop, the pointer
  // leaving the board), the pointer leaves the zones, or the board is hidden or closed.
  autoscroll(cx) {
    if (this.autoRun || !this.autoStep(true)) return;
    this.autoRun = true;
    cx.spawn(async (cx) => {
      try {
        for (;;) {
          await cx.sleep(FRAME);
          const shown = !!props()?.overlay || find(layout(), "corral-view")?.active === "board";
          if (this.closed || !shown || !this.autoStep(false)) break;
          cx.notify();
        }
      } finally { this.autoRun = false; }
    });
  }

  // Forgets measurements and offsets of cards and columns no longer shown (only when there are more of them
  // than shown, so most renders skip it).
  prune(cols) {
    const items = cols.reduce((n, c) => n + c.items.length, 0);
    if (this.cardH.size <= items + cols.length + 20 && this.scrollY.size <= cols.length) return;
    const keep = new Set(cols.flatMap((c) => [c.id, `draft-${c.id}`, ...c.items.map((x) => x.id)]));
    for (const m of [this.cardH, this.scrollY, this.contentH, this.bodyH]) for (const k of [...m.keys()]) if (!keep.has(k)) m.delete(k);
  }

  // Each time the board shows, the card of the agent you were on is selected and scrolled into view: in the
  // layout, the agent flip() noted; as a popup, the focused one at its first render (the popup isn't a pane,
  // so focused() is still the pane under it, and the board hasn't taken the keyboard yet). Once per show, so
  // clicks and keys after it win. An agent on no shown card (archived task, filtered out, not an agent at all)
  // leaves the selection as it was; so does an open new-task draft.
  selectFrom(cols) {
    let ids = null;
    if (props()?.overlay) {
      // Read at the first render, applied once the board file is loaded (tasks aren't known before).
      if (!this.fromSeen) { this.fromSeen = true; const f = focused(); this.fromIds = f ? [f.agent, f.shown, f.terminal].filter(Boolean) : []; }
      if (!this.loaded || !this.fromIds) return;
      ids = this.fromIds;
      this.fromIds = null;
    } else {
      if (!this.loaded) return;
      const from = /** @type {any} */ (shared("corral.from"));
      if (!from || from.at === this.fromSeen || find(layout(), "corral-view")?.active !== "board") return;
      this.fromSeen = from.at;
      if (Date.now() - from.at > 5000) return; // an old flip, not this show
      const f = focused();
      if (from.space !== f?.space || from.tab !== f?.tab) return; // another window's flip
      ids = from.ids ?? [];
    }
    // Never while you're mid-edit: an open launch form (its typed message) or a text box stays as it was.
    if (!ids.length || this.open || this.typing || this.rename || this.notesEdit || this.waitEdit) return;
    const want = new Set(ids);
    for (const [c, col] of cols.entries()) {
      const i = col.items.findIndex((x) => (x.kind === "inbox" ? want.has(x.agent.address) : x.task.agents.some((r) => want.has(r.address))));
      if (i < 0) continue;
      this.sel = { c, i };
      this.follow = null;
      this.pickAgent = null;
      this.reveal = true;
      this.revealCard = Date.now();
      return;
    }
  }

  // A task's agent rows as shown: live (and away) first, then ended; each with its state.
  shownRows(task) {
    const rows = task.agents.map((r) => ({ r, st: this.rowState(task, r, this.terms, this.ags) }));
    return [...rows.filter((x) => x.st.state !== "ended"), ...rows.filter((x) => x.st.state === "ended")];
  }

  // What enter or a digit does to a row: go to a live agent, resume an ended Claude one.
  actOnRow(task, x, cx) {
    if (!x) return;
    if (x.st.state === "live") this.goTo(x.st.agent);
    else if (x.st.state === "ended" && x.r.session && !x.st.elsewhere) cx.spawn((cx) => this.revive(task.id, x.r, cx));
  }

  startNotes(task) {
    // Text that couldn't be saved last time is still there.
    const kept = this.unsaved.get(task.id);
    this.unsaved.delete(task.id);
    const value = kept?.text ?? task.notes ?? "";
    const s = this.input("Notes", value, null, true);
    s.set_auto_grow(2, 12);
    // before: the notes this text started from, to tell what an agent added while the box was open.
    const ed = { id: task.id, state: s, before: kept?.before ?? task.notes ?? "" };
    s.on("blur", (_e, cx) => this.saveNotes(cx, ed));
    s.on("submit", (e, cx) => this.submitted(s, e, () => this.saveNotes(cx, ed), cx));
    this.notesEdit = ed;
    this.focusBox(s);
    this.toEnd(s, value, () => this.notesEdit === ed);
  }

  // Saves the open notes editor (Save, or clicking away). Esc clears notesEdit first, so nothing is saved.
  saveNotes(cx, ed = this.notesEdit) {
    if (!ed || ed.asking || ed.done) return;
    ed.done = true;
    if (this.notesEdit === ed) this.notesEdit = null;
    const v = ed.state.value().trim();
    if (v !== ed.before.trim()) {
      ed.saved = v;
      // An agent may have added to the notes since the box opened: both stay.
      this.change((b) => { const tk = b.tasks.find((t) => t.id === ed.id); if (tk) tk.notes = mergeNotes(ed.before, v, tk.notes ?? ""); }, cx, {
        failed: () => { ed.saved = null; if (!ed.cancelled) this.unsaved.set(ed.id, { text: v, before: ed.before }); },
        say: (why) => `Couldn't save the note: ${why}. ${ed.cancelled ? "It is as it was." : "Open it again: your text is kept."}`,
      });
    }
    this.refocus(ed.state);
    cx.notify();
  }

  // Cancel: back to the notes as they were. Nothing to write, unless clicking the button saved them already
  // (the field lost the keyboard first): then the person's text goes back, and an agent's addition stays.
  cancelNotes(ed, cx) {
    if (!ed) return;
    ed.done = ed.cancelled = true;
    if (this.notesEdit === ed) this.notesEdit = null;
    if (ed.saved != null) this.change((b) => { const tk = b.tasks.find((t) => t.id === ed.id); if (tk && ed.saved != null) tk.notes = mergeNotes(ed.saved, ed.before, tk.notes ?? ""); }, cx);
    this.focus.focus();
  }

  // ---- what a card waits for ----

  // The due cards, oldest date first.
  due(now) {
    const today = dayOf(now);
    const on = new Set(this.board.columns.map((c) => c.id));
    return this.board.tasks.filter((t) => on.has(t.column) && isDue(this.board, t, today)).sort((a, b) => (waitOf(a).until < waitOf(b).until ? -1 : waitOf(a).until > waitOf(b).until ? 1 : 0));
  }

  // Selects a card and scrolls to it, clearing a filter that hides it.
  showCard(task, cx) {
    if (!this.textMatch(task)) { this.filterState.set_value(""); this.filter = ""; }
    if (!this.spaceMatch(task, this.ags)) this.spaceFilter = null;
    this.archiveView = this.pickAgent = this.colMenu = this.cardMenu = null;
    const c = this.board.columns.findIndex((x) => x.id === task.column) + 1;
    this.follow = { id: task.id, c };
    this.sel = { c, i: Infinity };
    this.reveal = true;
    this.revealCard = Date.now();
    this.focus.focus();
    cx.notify();
  }

  // Runs a move by drag or by m; into Waiting from elsewhere, the card then asks what it waits for. At once, not
  // when the move is saved: what is typed next is meant for the box. key: what its text is kept under.
  intoWaiting(id, col, key, cx, move) {
    const task = this.task(id);
    if (col !== waitingColumn(this.board)?.id || task?.column === col) { move(); return; }
    let ed = null;
    // Not moved: no box for it. What was typed (saved in vain, maybe, as its card isn't there) is kept.
    move({ failed: () => {
      if (!ed || ed.cancelled) return;
      if (this.waitTyped(ed)) this.keepWait(ed);
      if (this.waitEdit !== ed) return;
      const here = ed.boxes.find((s) => this.inputs.has(s));
      ed.done = true;
      this.waitEdit = null;
      if (here) this.refocus(here);
    } });
    ed = this.startWait(id, cx, key);
    this.revealCard = Date.now();
  }

  // The editor of what a card waits for: two boxes in the card, the reason and the day.
  startWait(id, cx, key = id) {
    const open = this.waitEdit;
    if (open?.id === id) { this.focusBox(open.boxes[open.error ? 1 : 0]); return open; }
    // Text that couldn't be saved last time is still there.
    const kept = this.unsavedWait.get(key);
    this.unsavedWait.delete(key);
    const w = waitOf(this.task(id));
    // before: what this text started from; only what the person changed is saved, the rest stays as an agent may
    // have set it meanwhile. coming: its card isn't on the board yet.
    const before = kept?.before ?? { for: w?.for ?? "", until: w?.until ?? null };
    const texts = [kept?.why ?? before.for, kept?.day ?? before.until ?? ""];
    const ed = { id, key, before, coming: !this.task(id), wasDone: this.task(id)?.column === this.doneColumn()?.id, error: null, boxes: [] };
    ed.boxes = [this.input("Waiting for…", texts[0], () => {}), this.input("Check again on…", texts[1], () => { ed.error = null; })];
    for (const s of ed.boxes) {
      s.on("submit", (_e, cx) => { this.saveWait(cx, ed); if (ed.error) this.focusBox(ed.boxes[1]); });
      s.on("blur", (_e, cx) => this.leftWait(cx, ed));
    }
    this.waitEdit = ed;
    if (open) this.saveWait(cx, open); // one left open with a date that can't be read
    this.focusBox(ed.boxes[0]);
    this.toEnd(ed.boxes[0], texts[0], () => this.waitEdit === ed);
    return ed;
  }

  // Whether an editor holds something else than it started from.
  waitTyped(ed) { return oneLine(ed.boxes[0].value()) !== ed.before.for || ed.boxes[1].value().trim() !== (ed.before.until ?? ""); }
  // Under the card once it is there (one from the Inbox may be saved by now), as w looks for it by that.
  waitKey(ed) { return this.task(ed.id) ? ed.id : ed.key; }
  keepWait(ed) { this.unsavedWait.set(this.waitKey(ed), { why: ed.boxes[0].value(), day: ed.boxes[1].value(), before: ed.before }); }

  // A box lost the keyboard: to the other one, or the person clicked away, which saves. Only a moment later can
  // that be told; it counts as a save under way, so closing the popup waits for it.
  leftWait(cx, ed) {
    if (ed.done || ed.asking) return;
    this.work(cx, async (cx) => {
      await cx.sleep(30);
      if (!ed.boxes.some((s) => this.inputs.has(s))) this.saveWait(cx, ed);
      cx.notify();
    });
  }

  // Saves the editor (Enter, Save, or clicking away). A day that can't be read keeps it open and says so.
  saveWait(cx, ed = this.waitEdit) {
    if (!ed || ed.asking || ed.done) return;
    const [why, day] = [oneLine(ed.boxes[0].value()), ed.boxes[1].value().trim()];
    const until = day ? parseDay(day, dayOf(Date.now())) : null;
    if (day && !until) {
      ed.error = `Can't read "${day}": try 5 jan, fri or +3d`;
      // Another card's editor took its place: the text waits for the next time.
      if (this.waitEdit !== ed) { ed.done = true; this.keepWait(ed); this.alert = `Couldn't save when to check again: ${ed.error}. Open it again (w): your text is kept.`; }
      cx.notify();
      return;
    }
    ed.done = true;
    if (this.waitEdit === ed) this.waitEdit = null;
    // The keyboard goes back to the board, unless another box has it by now.
    if (![...this.inputs].some((s) => !ed.boxes.includes(s))) this.refocus(ed.boxes.includes(this.lastBox) ? this.lastBox : ed.boxes[0]);
    cx.notify();
    if (why === ed.before.for && until === ed.before.until) return;
    ed.asked = true;
    let there = false, over = false;
    this.work(cx, async (cx) => {
      const ok = await this.save((b) => {
        const tk = b.tasks.find((t) => t.id === ed.id);
        there = !!tk;
        if (!tk) return;
        // Someone moved it to Done while the editor was open: it waits no more.
        over = !ed.wasDone && tk.column === doneColumn(b)?.id;
        if (over) return;
        const now = waitOf(tk);
        ed.was = tk.wait;
        setWait(tk, why !== ed.before.for ? why : now?.for ?? "", until !== ed.before.until ? until : now?.until ?? null, Date.now());
        ed.saved = JSON.stringify(tk.wait);
      }, {
        failed: () => { if (!ed.cancelled) this.keepWait(ed); },
        say: (why) => `Couldn't save what it waits for: ${why}. ${ed.cancelled ? "It is as it was." : "Open it again (w): your text is kept."}`,
      });
      if (ok && there) for (const k of [ed.key, ed.id]) this.unsavedWait.delete(k);
      if (ok && over) this.alert = "Not saved: the card went to Done meanwhile, so it waits for nothing."; // kept when its move failed
      cx.notify();
    });
  }

  // Esc: closes an unchanged editor, asks before it drops what was typed (as for notes).
  escWait(ed, cx) {
    if (!this.waitTyped(ed)) { this.cancelWait(ed, cx); return; }
    const box = ed.boxes.find((s) => this.inputs.has(s)) ?? ed.boxes[ed.error ? 1 : 0];
    ed.asking = true; // the box loses the keyboard now; that blur must not save
    this.focus.focus();
    this.ask("Discard what you typed?", (cx) => this.cancelWait(ed, cx), { no: () => { ed.asking = false; this.focusBox(box); } });
  }

  // Back to what it was, also when clicking the button saved it already (the box lost the keyboard first).
  cancelWait(ed, cx) {
    ed.done = ed.cancelled = true;
    if (this.waitEdit === ed) this.waitEdit = null;
    if (ed.asked) {
      this.change((b) => {
        const tk = b.tasks.find((t) => t.id === ed.id);
        if (!tk || JSON.stringify(tk.wait) !== ed.saved) return;
        if (ed.was) tk.wait = ed.was;
        else delete tk.wait;
      }, cx);
    }
    this.focus.focus();
  }

  // A key hint: a faint letter beside its control, not a box (a box reads as a key to press with it).
  // Hover and selection never change layout, only visibility: a hidden hint keeps its space.
  kbd(t, key, show = true) {
    return div().flex_none().text_size(10).text_color(alpha(t.dim, "b0")).when(!show, (el) => el.opacity(0)).child(key);
  }

  // What a card waits for, for how long and when to look again; a click edits it. Null when it says nothing.
  waitLine(t, task, now, selected, due, here) {
    const [why, day] = waitParts(this.board, task, now);
    // In Waiting without a reason, the selected card hints at it. Always there (keeps the card's height).
    const ask = !waitOf(task)?.for && task.column === waitingColumn(this.board)?.id;
    if (!why && !day && !ask) return null;
    return h_flex().id(`wait-${task.id}`).px(8).gap(6).items_start().text_size(11.5).cursor_pointer().tooltip("What it waits for, and when to check again (w)")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); here(); this.startWait(task.id, cx); cx.notify(); })
      .child(h_flex().flex_1().min_w(0).flex_wrap().gap(4)
        .when(!!why, (el) => el.child(div().max_w_full().min_w(0).text_color(prose(t)).child(day ? `${why} ·` : why)))
        .when(!!day, (el) => el.child(div().flex_none().text_color(due ? t.blocked : t.muted).when(due, (el) => el.font_semibold()).child(day)))
        .when(ask, (el) => el.child(div().flex_none().text_color(alpha(t.dim, "b0")).when(!selected, (el) => el.opacity(0)).child(`${day ? "· " : ""}Waiting for… (w)`))))
      .when(!ask, (el) => el.child(this.kbd(t, "w", selected)));
  }

  waitEditor(t, ed) {
    const today = dayOf(Date.now());
    const day = parseDay(ed.boxes[1].value(), today);
    const weekday = day && ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(`${day}T12:00:00Z`).getUTCDay()];
    // What the day typed so far means, or how to type one.
    const hint = ed.error ?? (day ? `${weekday} ${dayText(day, today)} (${away(day, today)})` : "5 jan, fri, +3d");
    return v_flex().gap(4).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(this.field(t, ed.boxes[0]))
      .child(this.field(t, ed.boxes[1]))
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).text_size(10.5).text_color(ed.error ? t.blocked : t.dim).child(hint))
        .child(this.chip(t, `wcancel-${ed.id}`, "Cancel", false, (cx) => this.cancelWait(ed, cx)))
        .child(this.chip(t, `wsave-${ed.id}`, "Save  ↵", true, (cx) => this.saveWait(cx, ed))));
  }

  card(t, col, item, i, now) {
    // While a new task is typed, its draft is the selection.
    const selected = this.sel.c === col.index && this.sel.i === i && this.rename?.kind !== "new";
    const lifted = this.drag && this.press?.id === item.id;
    const hovered = this.hoverCard === item.id;
    // A click anywhere in the card (its buttons too) selects it, so the next key acts on the card you clicked.
    const here = () => { this.sel = { c: col.index, i }; this.follow = null; this.colMenu = null; if (this.cardMenu !== item.id) this.cardMenu = null; };
    const base = v_flex().id(`card-${item.id}`).w_full().rounded(8).border(1).bg(t.surface)
      .border_color(selected ? t.accent : t.input)
      .when(lifted, (el) => el.opacity(0.35))
      .on_hover((h, cx) => { if (h) this.hoverCard = item.id; else if (this.hoverCard === item.id) this.hoverCard = null; cx.notify(); })
      .on_mouse_down("left", (e, cx) => {
        cx.stop_propagation();
        this.focus.focus();
        here();
        this.revealCard = 0;
        this.press = { kind: item.kind, id: item.id, x: e.position.x, y: e.position.y, dx: e.local_position?.x ?? 0, dy: e.local_position?.y ?? 0, title: item.kind === "task" ? item.task.title : agentName(item.agent) };
        this.sel = { c: col.index, i };
        this.pickAgent = null;
        cx.notify();
      })
      .on_size_change((size, cx) => {
        const h = size.height / zoom();
        if (h !== this.cardH.get(item.id)) { this.cardH.set(item.id, h); if (this.revealCard) cx.notify(); } // a pending reveal waits for it
      })
      .on_mouse_move((e, cx) => this.track(e, this.cardOver(col, item, i, e.position.y - (e.bounds?.y ?? 0), e.bounds?.height ?? 40), cx))
      .on_click((_e, cx) => {
        if (this.wasDrag()) return;
        if (item.kind === "inbox") this.goTo(item.agent);
        cx.notify();
      });
    const attachHere = this.drag && this.over?.task === item.id;
    if (item.kind === "inbox") {
      const a = item.agent;
      const term = this.terms.get(a.address);
      return base.border_color(selected ? t.accent : this.tone(t, a.status) ?? t.input).bg(t.background).p(10).gap(6)
        .child(this.rename?.kind === "inbox" && this.rename.id === a.address ? this.field(t, this.rename.state) : div().text_size(13).text_color(t.foreground).child(agentName(a)))
        .child(h_flex().gap(6).items_center().text_size(11).text_color(t.dim)
          .when(!!icon(a.program, 13, t.foreground), (el) => el.child(icon(a.program, 13, t.foreground)))
          .child(spaceTile(t, src.spaces().find((s) => s.id === a.space), 13))
          .child(div().flex_1().truncate().child(`${a.space_name ?? ""}${waited(a.status, term, now) ? ` · ${waited(a.status, term, now)}` : ""}`))
          .child(this.cacheBadge(t, term, now) ?? div())
          .child(this.status(t, a.status, this.cache.info(term)?.waitingFor) ?? div()));
    }
    const task = item.task;
    const launching = this.open === task.id;
    // Key letters only on the selected card (keys act on it); a hovered one shows its buttons, not their keys.
    const hints = selected;
    const buttons = selected || hovered;
    const shownRows = this.shownRows(task);
    const picked = selected && this.pickAgent != null ? shownRows[this.pickAgent]?.r.address : null;
    const pencil = (id, tip, click, key) => this.iconButton(t, id, "square-pen", tip, click, key, hints).when(!buttons, (el) => el.opacity(0));
    const menuOpen = this.cardMenu === task.id;
    const by = byLine(task.by, now);
    const links = taskLinks(task);
    const ed = this.notesEdit;
    const due = isDue(this.board, task, dayOf(now));
    const waits = this.waitEdit?.id === task.id ? this.waitEditor(t, this.waitEdit) : this.waitLine(t, task, now, hints, due, here);
    // The title band: a stronger tint across the card's top, so each card starts with a header.
    const band = div().w_full().px(10).py(7).rounded_t(7).bg(alpha(t.foreground, "12"))
      .child(this.rename?.kind === "task" && this.rename.id === task.id
        ? this.field(t, this.rename.state)
        : h_flex().gap(2).items_start()
          .child(div().id(`title-${task.id}`).flex_1().min_w(0).pr(4).text_size(13).font_medium().text_color(t.foreground)
            .on_click((e, cx) => { if (e.click_count >= 2 && !this.wasDrag()) { this.startRename("task", task.id, task.title); cx.notify(); } })
            .child(task.title))
          .child(pencil(`ren-${task.id}`, "Rename (e)", () => { here(); this.startRename("task", task.id, task.title); }, "e"))
          .child(this.iconButton(t, `launch-${task.id}`, "plus", "Launch an agent (a)", (cx) => { here(); this.openTask(task, cx, "launch"); }, "a", hints))
          .child(div().id(`cmenu-${task.id}`).px(5).rounded(4).text_size(13).text_color(menuOpen ? t.foreground : t.dim).cursor_pointer().tooltip("More")
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { cx.stop_propagation(); here(); this.cardMenu = menuOpen ? null : task.id; cx.notify(); }).child("⋯")));
    const body = v_flex().w_full().p(10).pt(8).gap(6)
      .when(menuOpen, (el) => el.child(this.menu(t, `cm-${task.id}`, [
        ["Archive  (x)", (cx) => this.shelve(task, cx)],
        ["Delete  (d)", () => this.ask(`Delete "${task.title}"?`, (cx) => this.shelve(task, cx, true)), true],
      ], () => { this.cardMenu = null; })))
      .when(links.length > 0, (el) => el.child(this.cardLinksRow(t, task, links, hovered, here)))
      .when(!!waits, (el) => el.child(waits))
      // Notes: a faint box that is always there; a click edits it in place.
      .child(this.notesEdit?.id === task.id
        ? v_flex().gap(4).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(Textarea.new(this.notesEdit.state).px(8).py(6).rounded(6).border(1).border_color(t.accent).bg(t.background).text_color(t.foreground).text_size(12))
          .child(h_flex().gap(8).items_center()
            .child(div().flex_1().text_size(10.5).text_color(t.dim).child("⇧↵ new line"))
            .child(this.chip(t, `ncancel-${task.id}`, "Cancel", false, (cx) => this.cancelNotes(ed, cx)))
            .child(this.chip(t, `nsave-${task.id}`, "Save  ↵", true, (cx) => this.saveNotes(cx))))
        : div().id(`notes-${task.id}`).relative().px(8).py(5).rounded(6).border(1).border_color(hovered ? t.border : alpha(t.border, "00")).bg(alpha(t.background, "80"))
          .text_size(12).text_color(task.notes ? prose(t) : t.dim).cursor_pointer()
          .hover((s) => s.border_color(t.input))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); here(); this.startNotes(task); cx.notify(); })
          .child(div().w_full().min_w(0).child(task.notes || "Add notes…"))
          // In the corner, over the padding: the text keeps the whole width.
          .child(div().absolute().top(2).right(3).child(this.kbd(t, "i", hints))))
      // What an agent last did to this card itself (its agents' own rows say what they are up to).
      .when(!!by, (el) => el.child(div().px(8).text_size(10.5).text_color(t.dim).child(by)))
      .when(shownRows.length > 0, (el) => el.child(v_flex().gap(4).children(shownRows.map((x, n) => this.agentRow(t, x.r, x.st, now, hovered, task.id, x.r.address === picked, n < 9 ? String(n + 1) : "", picked === x.r.address, hints && !picked, here, () => { this.focus.focus(); here(); this.pickAgent = n; })))))
      .when(launching, (el) => el.child(this.details(t, task)));
    return base.relative().when(attachHere, (el) => el.border_color(t.accent).bg(t.selected))
      .child(lift(t)).child(band).child(body)
      // Due: a bar down the card's left side, beside whatever color its border has.
      .when(due, (el) => el.child(div().absolute().top(8).bottom(8).left(-1).w(3).rounded(2).bg(t.blocked)));
  }

  // A small vertical menu: [label, action, danger?]; done runs after any pick.
  menu(t, id, items, done) {
    return v_flex().p(3).rounded(6).border(1).border_color(t.border).bg(t.popover)
      .children(items.map(([l, act, danger], k) => div().id(`${id}-${k}`).h(24).px(8).flex().items_center().rounded(4).text_size(12).cursor_pointer()
        .text_color(danger ? t.blocked : t.foreground).hover((s) => s.bg(t.hover))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); done(); act(cx); cx.notify(); })
        .child(l)));
  }

  // A text field inside a card or header: a press on it must not reach the card or the board (which take the keyboard).
  field(t, state) {
    return div().w_full().on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(Input.new(state).h(28).px(8).items_center().rounded(6).border(1).border_color(t.accent).bg(t.background).text_color(t.foreground).text_size(13));
  }

  chip(t, id, label, on, click) {
    return div().id(id).flex_none().px(7).h(22).flex().items_center().rounded(5).text_size(11.5).cursor_pointer()
      .bg(on ? t.accent : t.raised).text_color(on ? t.accent_foreground : t.foreground)
      .hover((s) => s.bg(on ? t.accent : t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); click(cx); cx.notify(); })
      .child(label);
  }

  iconButton(t, id, name, tip, click, key, showKey = true) {
    return h_flex().id(id).flex_none().gap(2).items_center().p(3).rounded(4).text_color(t.dim).cursor_pointer().tooltip(tip)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); click(cx); cx.notify(); })
      .child(svg(`${ICONS}/${name}.svg`).size(13))
      .when(!!key, (el) => el.child(this.kbd(t, key, showKey)));
  }

  // A one-line picker: shows the choice; a click lists the options below it.
  picker(t, id, value, options, onPick) {
    const open = this.launch?.pick === id;
    // The keyboard can open it (its key), so the form remembers each picker's options.
    this.launch.pickers = { ...(this.launch.pickers ?? {}), [id]: { options, onPick, value: value?.key } };
    // An option may bring a tile (a space's square) to show before its name.
    const row = (o, i) => h_flex().id(`${id}-${o.key}`).h(24).px(8).gap(6).items_center().rounded(4).text_size(12).cursor_pointer()
      .text_color(o.key === value?.key ? t.foreground : t.muted).when(o.key === value?.key, (el) => el.bg(t.selected))
      .when(open && this.launch.hi === i, (el) => el.bg(t.hover).text_color(t.foreground))
      .hover((s) => s.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); this.launch.pick = null; onPick(o, cx); cx.notify(); })
      .when(!!o.tile, (el) => el.child(o.tile()))
      .child(div().flex_1().min_w(0).truncate().child(o.label));
    return v_flex().flex_1().min_w(0).gap(2)
      .child(h_flex().id(id).h(26).px(8).gap(6).items_center().rounded(6).border(1).border_color(open ? t.accent : t.input).bg(t.background).cursor_pointer()
        .when(!!value?.tile, (el) => el.child(value.tile()))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.launch.pick = open ? null : id; cx.notify(); })
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(value ? t.foreground : t.dim).child(value?.label ?? "…"))
        .child(svg(`${ICONS}/chevron-down.svg`).size(11).flex_none().text_color(t.dim)))
      .when(open, (el) => el.child(v_flex().id(`${id}-list`).max_h(180).overflow_y_scroll().p(3).rounded(6).border(1).border_color(t.border).bg(t.popover).children(options.map((o, i) => row(o, i)))));
  }

  details(t, task) {
    const L = this.launch;
    const sp = src.spaces().find((s) => s.id === L?.space);
    const spaceOpts = src.spaces().map((s) => ({ key: s.id, label: s.machine ? `${s.machine} · ${s.name}` : s.name, tile: () => spaceTile(t, s, 14) }));
    const agentOpts = [...(this.known[sp?.machine ?? ""] ?? []).filter((k) => k.installed).map((k) => ({ key: k.key, label: k.name })), { key: CUSTOM, label: "Custom command…" }];
    const info = this.openMode === "info";
    const label = (s) => div().text_size(11).text_color(t.dim).child(s);
    const hinted = (key, top, el) => h_flex().gap(6).items_start()
      .child(div().w(8).flex_none().pt(top).child(this.kbd(t, key, !this.typing)))
      .child(div().flex_1().min_w(0).child(el));
    const box = (state) => Textarea.new(state).px(8).py(6).rounded(6).border(1).border_color(t.input).bg(t.background).text_color(t.foreground).text_size(12.5);
    const link = (id, text, click) => div().id(id).text_size(11.5).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); click(cx); cx.notify(); }).child(text);
    return v_flex().id(`det-${task.id}`).gap(6).pt(8).border_t(1).border_color(t.border)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .when(info, (el) => el.child(label("Notes")).child(box(this.notes)))
      .when(!!L, (el) => el
        .child(label("Launch an agent"))
        // One control per row, its key hint in a fixed gutter on the left, so every control starts at the same edge.
        .child(hinted("s", 23, v_flex().gap(3).child(label("Space")).child(this.picker(t, `psp-${task.id}`, spaceOpts.find((o) => o.key === L.space), spaceOpts, (o, cx) => this.setSpace(o.key, cx)))))
        .child(hinted("p", 23, v_flex().gap(3).child(label("Agent")).child(this.picker(t, `pag-${task.id}`, agentOpts.find((o) => o.key === L.agent), agentOpts, (o) => { L.agent = o.key; }))))
        .when(L.agent === CUSTOM, (el) => el.child(hinted("", 0, Input.new(L.custom).h(26).px(8).items_center().rounded(6).border(1).border_color(t.input).bg(t.background).text_color(t.foreground).text_size(12))))
        .child(hinted("i", 7, box(L.msg)))
        .child(hinted("w", 4, h_flex().gap(6).items_center()
          .child(this.chip(t, `wt-${task.id}`, `${L.worktree ? "☑" : "☐"} New worktree`, false, () => { L.worktree = !L.worktree; if (L.worktree) this.focusBox(L.branch); }))
          .when(L.worktree, (el) => el.child(div().flex_1().on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .child(Input.new(L.branch).h(26).px(8).items_center().rounded(6).border(1).border_color(t.input).bg(t.background).text_color(t.foreground).text_size(12))))))
        .child(h_flex().gap(8).items_center()
          .when(info === false && !!task.notes, (el) => el.child(link(`usenotes-${task.id}`, "Use notes", () => L.msg.set_value(L.msg.value() === L.pre ? L.pre + task.notes : task.notes))))
          .child(div().flex_1())
          .child(this.chip(t, `go-${task.id}`, L.busy ? "Launching…" : "Launch  ↵", true, (cx) => this.goLaunch(task, cx))))
        .when(!!L.error, (el) => el.child(div().text_size(11.5).text_color(t.blocked).child(L.error))))
      .when(info, (el) => el.child(h_flex().gap(12).pt(2).justify_end()
        .child(link(`arch-${task.id}`, "Archive", (cx) => { this.open = null; this.shelve(task, cx); }))
        .child(link(`del-${task.id}`, "Delete", () => { this.ask(`Delete "${task.title}"?`, (cx) => { this.open = null; this.shelve(task, cx, true); }); }))));
  }

  column(t, col, now) {
    const inbox = col.id === INBOX;
    const selCol = this.sel.c === col.index;
    const filtering = !!this.filter || !!this.spaceFilter;
    const draft = this.rename?.kind === "new" && this.rename.id === col.id;
    // The Inbox has no order to drop into: no line there.
    const showLine = (i) => !inbox && this.drag && this.press?.kind && this.over?.col === col.id && this.over.index === i;
    // Drawn over the gap between cards, taking no room: a line that pushed the cards down moved the card out
    // from under the mouse, which moved the line, which moved the card back (it flickered).
    // Above the first card and below the last there's no gap (the scroll area would clip it): just inside.
    const line = (edge, inside) => div().absolute().left(0).right(0).h(2).rounded(1).bg(t.accent)
      .when(edge === "top", (el) => el.top(inside ? 0 : -(GAP + 2) / 2)).when(edge === "bottom", (el) => el.bottom(inside ? 0 : -(GAP + 2) / 2));
    const cards = [];
    const last = col.items.length - 1;
    col.items.forEach((item, i) => {
      const before = showLine(i);
      const after = i === last && (showLine(col.items.length) || showLine(Infinity));
      const card = this.card(t, col, item, i, now);
      cards.push(before || after ? div().relative().w_full().child(card).when(before, (el) => el.child(line("top", i === 0))).when(after, (el) => el.child(line("bottom", true))) : card);
    });
    if (!col.items.length && (showLine(0) || showLine(Infinity))) cards.push(div().relative().h(2).w_full().child(line(null)));
    if (this.rename?.kind === "new" && this.rename.id === col.id) {
      cards.unshift(v_flex().id(`draft-${col.id}`).on_size_change((size) => { this.cardH.set(`draft-${col.id}`, size.height / zoom()); }).relative().p(10).rounded(8).border(1).border_color(t.accent).bg(t.surface).child(lift(t))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(this.field(t, this.rename.state))
        .child(div().pt(4).text_size(11).text_color(t.dim).child("Enter to add · Esc to cancel")));
    }
    const header = h_flex().id(`ch-${col.id}`).h(32).px(4).gap(4).items_center().flex_none()
      .child(this.rename?.kind === "column" && this.rename.id === col.id
        ? this.field(t, this.rename.state)
        : div().min_w(0).truncate().text_size(12).font_medium().text_color(selCol ? t.foreground : t.muted).child(col.name))
      .child(div().text_size(11).text_color(t.dim).child(String(col.items.length)))
      .child(div().flex_1())
      .when(!inbox && col.id === this.doneColumn()?.id && col.items.length > 0, (el) => el.child(this.chip(t, `clear-${col.id}`, "Clear", false, () => this.askClearDone())))
      .when(!inbox, (el) => el
        .child(div().id(`cmb-${col.id}`).px(5).rounded(4).text_size(13).text_color(this.colMenu === col.id ? t.foreground : t.dim).cursor_pointer().tooltip("Column")
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { this.colMenu = this.colMenu === col.id ? null : col.id; cx.notify(); }).child("⋯"))
        .child(this.iconButton(t, `add-${col.id}`, "plus", "New task (n)", (cx) => this.addTask(col.id, cx), "n", this.sel.c === col.index)));
    const menu = this.colMenu === col.id
      ? v_flex().mx(4).mb(6).p(3).rounded(6).border(1).border_color(t.border).bg(t.popover)
        .children(COL_MENU
          .map(([a, l, key]) => h_flex().id(`cm-${col.id}-${a}`).h(24).px(8).gap(12).items_center().rounded(4).text_size(12).cursor_pointer()
            .text_color(a === "delete" ? t.blocked : t.foreground).hover((s) => s.bg(t.hover))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { this.columnAction(a, col.id, cx); cx.notify(); })
            .child(div().flex_1().child(l)).child(this.kbd(t, key))))
      : null;
    // A click on a column's empty space or header selects it (the click then reaches the board, which takes
    // the keyboard).
    const pickCol = (_e, cx) => { if (this.sel.c !== col.index) this.sel = { c: col.index, i: 0 }; this.follow = null; this.cardMenu = null; cx.notify(); };
    return v_flex().id(`col-${col.id}`).w(COL_W).flex_none().min_h(0).on_mouse_down("left", pickCol)
      .child(header)
      .when(!!menu, (el) => el.child(menu))
      // Scrolled by our own offset (scrollY), not overflow_y_scroll: a ScrollHandle can't set an offset, and
      // autoscroll while dragging moves a column a few px a frame.
      .child(div().id(`cb-${col.id}`).flex_1().min_h(0).relative().overflow_hidden()
        .on_size_change((size, cx) => { this.bodyH.set(col.id, size.height / zoom()); this.clampY(col.id, cx); })
        .on_scroll_wheel((e, cx) => {
          if (e.modifiers?.shift && !e.delta.x) return; // shift + wheel is sideways: the board's
          const y = this.scrollY.get(col.id) ?? 0;
          const next = Math.max(0, Math.min(this.maxY(col.id), y - e.delta.y / zoom()));
          if (next === y) return;
          this.revealCard = 0; // your scroll wins over a pending reveal
          this.scrollY.set(col.id, next);
          this.retarget();
          // A mostly vertical swipe stays in the column; a mostly sideways one also moves the board.
          if (Math.abs(e.delta.y) >= Math.abs(e.delta.x)) cx.stop_propagation();
          cx.notify();
        })
        // Gaps between cards and below the last (a card's own move sets the target first).
        .on_mouse_move((e, cx) => { if (!this.moveTracked && this.backOnBoard(e)) this.track(e, this.overAt(e.position) ?? this.bodyOver(col), cx); })
        .child(v_flex().id(`cc-${col.id}`).absolute().left(0).right(0).top(-Math.min(this.scrollY.get(col.id) ?? 0, this.maxY(col.id))).gap(GAP)
          .on_size_change((size, cx) => { this.contentH.set(col.id, size.height / zoom()); this.clampY(col.id, cx); })
          .children(cards)
          .when(col.items.length === 0 && inbox, (el) => el.child(div().px(4).text_size(11.5).text_color(t.dim).child(filtering ? "No agent matches the filter." : "Agents you start in Herdr wait here until you give them a task.")))
          // An empty column shows no selected card, so the selection is this outline instead.
          .when(col.items.length === 0 && !inbox && selCol && !draft, (el) => el.child(div().id(`empty-${col.id}`).h(40).rounded(8).border(1).border_dashed().border_color(t.accent)
            .flex().items_center().justify_center().text_size(11.5).text_color(t.dim).child(filtering ? "No match · esc clears the filter" : "Empty · n to add a task")))));
  }

  // The Archive view (A): archived and deleted tasks, newest first; restore puts one back in its column.
  archivePanel(t) {
    const list = this.archived();
    const v = this.archiveView;
    v.i = Math.max(0, Math.min(list.length - 1, v.i)); // the list shrinks as tasks are restored
    const colName = (id) => this.board.columns.find((c) => c.id === id)?.name ?? "the first column";
    const date = (ms) => new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    const W = 640;
    return v_flex().id("archive").flex_1().min_h(0).w_full().overflow_y_scroll().p(14).gap(6).items_center()
      .child(h_flex().w(W).gap(8).items_center().pb(4)
        .child(div().text_size(13).font_semibold().child("Archive"))
        .child(div().text_size(11.5).text_color(t.dim).child("newest first · j k · r restores · deleted tasks stay 30 days"))
        .child(div().flex_1())
        .child(this.chip(t, "arch-close", "Close (esc)", false, () => { this.archiveView = null; })))
      .when(!list.length, (el) => el.child(div().w(W).text_size(12).text_color(t.dim)
        .child(this.filter ? "No archived task matches the filter." : "Nothing here yet: archived (x) and deleted (d) tasks show up here.")))
      .children(list.map((x, i) => {
        const sel = i === v.i;
        const facts = [x.deleted ? `deleted ${date(x.deleted)}` : `archived ${date(x.archived ?? x.updated ?? 0)}`, `from ${colName(x.column)}`,
          x.agents?.length ? `${x.agents.length} agent${x.agents.length > 1 ? "s" : ""}` : null, x.notes ? x.notes.split("\n")[0] : null].filter(Boolean).join(" · ");
        return h_flex().id(`arow-${i}`).w(W).px(10).py(8).gap(10).items_center().rounded(8).border(1)
          .border_color(sel ? t.accent : t.border).bg(t.surface).cursor_pointer()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { v.i = i; this.focus.focus(); cx.notify(); })
          .child(v_flex().flex_1().min_w(0).gap(2)
            .child(div().truncate().text_size(13).text_color(x.deleted ? t.muted : t.foreground).child(x.title))
            .child(div().truncate().text_size(11).text_color(t.dim).child(facts)))
          .child(this.kbd(t, "r", sel))
          .child(this.chip(t, `restore-${i}`, "Restore", false, (cx) => this.restore(x.id, cx)));
      }));
  }

  // A change that couldn't be saved. Its own bar, above the other: that one may hold an open question.
  alertBar(t) {
    return h_flex().id("alert").flex_none().h(36).px(14).gap(10).items_center().border_t(1).border_color(t.border).bg(alpha(t.blocked, "22")).text_size(12.5).text_color(t.blocked)
      .child(div().min_w(0).truncate().child(this.alert)).child(div().flex_1())
      .child(this.chip(t, "alert-ok", "OK", false, () => { this.alert = null; }));
  }

  bottomBar(t) {
    const b = this.bar;
    if (!b && !this.attach) return null;
    const box = h_flex().id("bar").flex_none().h(36)
      // A question left open must not catch a later key (enter, y, n) meant for something else: a click
      // anywhere else answers no.
      .on_mouse_down_out((_e, cx) => { if (["confirm", "move", "links", "keep"].includes(this.bar?.kind)) { const no = this.bar.no; this.bar = null; no?.(cx); cx.notify(); } }).px(14).gap(10).items_center().border_t(1).border_color(t.border).bg(t.chrome).text_size(12.5).text_color(t.foreground);
    if (this.attach) return box.child(`Add "${this.attach.name}" to a task: move to it (h j k l), enter adds it`).child(div().flex_1())
      .child(this.chip(t, "attach-x", "Cancel (esc)", false, () => { this.attach = null; }));
    if (b.kind === "note") return box.child(b.text).child(div().flex_1()).child(this.chip(t, "bar-ok", "OK", false, () => { this.bar = null; }));
    if (b.kind === "help") return this.helpPanel(t);
    if (b.kind === "move") return box.child("Move to:").children((this.cols ?? []).slice(1, 10).map((c, i) => div().text_color(t.muted).child(`${i + 1} ${c.name}`)));
    if (b.kind === "links") return box.child(b.off ? "Take off the card:" : "Open:").children(taskLinks(this.task(b.task)).slice(0, 9).map((u, i) => div().text_color(t.muted).child(`${i + 1} ${linkLabel(u)}`)))
      .child(div().flex_1()).child(div().text_color(t.dim).child(b.off ? "x back to open" : "x take one off"));
    if (b.kind === "keep") return box.child("Keep a link on the card: 1–9, again to take it off");
    return box.child(div().min_w(0).truncate().child(b.text))
      .when(!!b.never, (el) => el.child(this.chip(t, "bar-never", `${b.neverOn ? "☑" : "☐"} Don't ask again`, false, () => { b.neverOn = !b.neverOn; })))
      .child(div().flex_1())
      .child(this.chip(t, "bar-yes", "Yes (y)", true, (cx) => {
        if (b.neverOn) this.change((bd) => { bd.prefs = { ...bd.prefs, confirmDone: false }; }, cx);
        this.bar = null; b.yes(cx);
      }))
      .child(this.chip(t, "bar-no", "No (n)", false, (cx) => { this.bar = null; b.no?.(cx); }));
  }

  // The keys, grouped (?). Closed by ?, esc or any other key.
  helpPanel(t) {
    const groups = [
      ["Move", [["h l", "columns"], ["j k", "cards"], ["g G", "first, last"], ["H L", "card to next column"], ["K J", "card up, down"], ["m", "move to column…"], ["space", "to Done"]]],
      ["Tasks", [["n", "new"], ["e", "rename"], ["i", "notes"], ["w", "waiting for, check again on"], ["p", "its links: open, take off"], ["x", "archive"], ["d", "delete (archived, gone in 30 days)"], ["X", "archive all of Done"], ["c", "column menu"]]],
      ["Agents", [["enter", "pick one of the task's agents"], ["1–9", "open agent (picked: its link)"], ["a", "launch an agent"], ["p", "picked: keep a link on the card"], ["x", "picked: off the task"], ["e", "Inbox: make it a task"], ["t", "Inbox: add to a task"]]],
      ["Board", [["/", "filter"], ["s S", "space chips"], ["esc", "clear filter"], ["u U", "undo, redo"], ["A", "archive view"], ["?", "close"]]],
    ];
    return v_flex().id("help").flex_none().px(14).py(10).gap(8).border_t(1).border_color(t.border).bg(t.chrome).text_size(12)
      .child(h_flex().gap(8).items_center().child(div().font_semibold().child("Keys")).child(div().text_color(t.dim).text_size(10.5).child(BUILD)))
      .child(h_flex().gap(28).items_start().children(groups.map(([name, rows]) => v_flex().gap(3)
        .child(div().text_size(10.5).text_color(t.dim).child(name))
        .children(rows.map(([k, l]) => h_flex().gap(8).child(div().w(44).flex_none().text_color(t.accent).child(k)).child(div().text_color(t.muted).child(l)))))));
  }

  // "Next up": Claude agents waiting for you (not working) whose cache is still warm, soonest to expire
  // first, so the one to answer before its cache goes cold is leftmost. Null when there are none.
  nextUp(t, now) {
    const waiting = [...this.ags.values()]
      .filter((a) => a.status !== "working")
      .map((a) => ({ a, w: warmth(this.cache.info(this.terms.get(a.address)), now) }))
      .filter((x) => x.w && !x.w.cold)
      .sort((x, y) => this.cache.info(this.terms.get(x.a.address)).expires - this.cache.info(this.terms.get(y.a.address)).expires);
    if (!waiting.length) return null;
    const taskOf = (addr) => this.task(this.terms.get(addr)?.labels?.["corral.task"])?.title;
    return h_flex().id("nextup").flex_none().h(34).px(14).gap(8).items_center().border_b(1).border_color(t.border).bg(t.chrome).overflow_hidden()
      .child(div().flex_none().text_size(11).text_color(t.dim).child("Next up"))
      .children(waiting.map(({ a }) => {
        const term = this.terms.get(a.address);
        const sp = src.spaces().find((x) => x.id === a.space);
        const label = taskOf(a.address) ?? agentName(a);
        return h_flex().id(`nu-${a.address}`).flex_none().h(24).px(7).gap(6).items_center().rounded(6).cursor_pointer()
          .bg(alpha(t.foreground, "0a")).hover((el) => el.bg(t.hover))
          .tooltip(`${agentName(a)} · ${a.space_name ?? ""}`)
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); this.goTo(a); })
          .child(spaceTile(t, sp, 13))
          .child(div().max_w(180).truncate().text_size(12).text_color(t.foreground).child(label))
          .child(this.status(t, a.status, this.cache.info(term)?.waitingFor) ?? div())
          .child(this.cacheBadge(t, term, now) ?? div());
      }));
  }

  // "Check now": the cards whose day has come, oldest first. A click goes to the card. Null when there are none.
  checkNow(t, now) {
    const due = this.due(now);
    if (!due.length) return null;
    return h_flex().id("checknow").flex_none().h(34).px(14).gap(8).items_center().border_b(1).border_color(t.border).bg(t.chrome).overflow_hidden()
      .child(div().flex_none().text_size(11).text_color(t.dim).child("Check now"))
      .children(due.map((task) => {
        const [why, day] = waitParts(this.board, task, now);
        const sp = src.spaces().find((x) => x.id === task.space);
        return h_flex().id(`cn-${task.id}`).flex_none().h(24).px(7).gap(6).items_center().rounded(6).cursor_pointer()
          .bg(alpha(t.foreground, "0a")).hover((el) => el.bg(t.hover))
          .tooltip([why, day].filter(Boolean).join(" · "))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); this.showCard(task, cx); })
          .when(!!sp, (el) => el.child(spaceTile(t, sp, 13)))
          .child(div().max_w(180).truncate().text_size(12).text_color(t.foreground).child(task.title))
          .child(div().flex_none().text_size(10.5).text_color(t.blocked).child(day));
      }));
  }

  pill(t) {
    const showing = find(layout(), "corral-view")?.active === "board";
    // Agents waiting for you (needs you, or done and not looked at), as a badge in the needs-you color.
    // Sub-agents don't count: the board doesn't show them, and their parent asks for you.
    const sub = new Set(src.terminals().filter((x) => x.parent).map((x) => x.address));
    const needs = src.agents().filter((a) => (a.status === "blocked" || a.status === "done") && !sub.has(a.address)).length;
    // A button at the top bar's right end, drawn like the tab bar's Files and Changes (sheet-tabs, herdr-app
    // 0.1.20), which it sits beside: the bar's chrome shows through, and the button sits in the bottom 35px
    // (the tabs' height) as theirs do.
    return h_flex().size_full().items_end().justify_start()
      .child(h_flex().h(35).flex_none().items_center()
        .child(h_flex().id("pill").h(28).px(9).gap(6).flex_none().items_center().rounded(7).text_size(12.5)
          .when(showing, (el) => el.bg(t.selected)).text_color(showing ? t.foreground : t.muted).hover((s) => s.bg(t.hover))
          .tooltip("cmd-shift-k")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { flip(); askFocusSoon(cx); cx.notify(); })
          .child(svg(`${ICONS}/layers.svg`).size(14))
          .child(showing ? "Terminals" : "Board")
          .when(needs > 0, (el) => el.child(div().px(5).h(16).rounded(4).flex().items_center().bg(alpha(t.blocked, "33")).text_color(t.blocked)
            .text_size(10.5).font_semibold().id("needs").tooltip(`${needs} waiting for you`).child(String(needs))))));
  }

  render(cx) {
    const t = theme();
    if (this.role === "pill") return this.pill(t);
    const now = Date.now();
    this.terms = new Map(src.terminals().map((x) => [x.address, x]));
    this.ags = new Map(src.agents().map((a) => [a.address, a]));
    const cols = this.shown(this.terms, this.ags).map((c, index) => ({ ...c, index }));
    this.cols = cols;
    this.prune(cols);
    this.selectFrom(cols);
    // A task moved by key stays selected once it shows up in its new column.
    if (this.follow) {
      const i = cols[this.follow.c]?.items.findIndex((x) => x.kind === "task" && x.task.id === this.follow.id) ?? -1;
      if (i >= 0) { this.sel = { c: this.follow.c, i }; this.follow = null; }
      // Saved in that column but not shown (a filter hides it): stop following, or keys would act on a task
      // you can't see instead of the card that looks selected.
      else { const tk = this.task(this.follow.id); if (tk && tk.column === cols[this.follow.c]?.id) this.follow = null; }
    }
    // The selection stays on a card or column that exists (cards go when archived, filtered, or an agent ends).
    if (!this.follow && cols.length) {
      this.sel.c = Math.max(0, Math.min(cols.length - 1, this.sel.c));
      this.sel.i = Math.max(0, Math.min(Math.max(0, cols[this.sel.c].items.length - 1), this.sel.i));
    }
    // After a key: the selected column (or the one a moved task is headed to) scrolls fully into view.
    if (this.reveal && cols.length && this.viewW) {
      const c = this.follow?.c ?? this.sel.c;
      const left = 10 + c * (COL_W + 10);
      const max = Math.max(0, cols.length * (COL_W + 10) + 10 - this.viewW);
      let x = this.scrollX ?? 0;
      if (left - 10 < x) x = left - 10;
      else if (left + COL_W + 10 > x + this.viewW) x = left + COL_W + 10 - this.viewW;
      this.scrollX = Math.max(0, Math.min(max, x));
      // And the selected card within its column (a new task's draft: the column's top). Not while following a
      // moved task that hasn't shown up yet.
      const col = cols[c];
      if (!this.follow) this.reveal = false;
    }
    // The selected card within its column (a new task's draft: the column's top). Kept up for 400ms after the
    // key, not one pass: a key that grows the card (a, i, enter) changes its height only at the next layout,
    // and the card's size change renders again while this waits. A click drops it.
    if (this.revealCard && Date.now() - this.revealCard > 400) this.revealCard = 0;
    if (this.revealCard && !this.follow && cols[this.sel.c]) {
      const col = cols[this.sel.c];
      const vh = this.bodyH.get(col.id);
      const p = this.rename?.kind === "new" && this.rename.id === col.id ? { top: 0, h: 0 } : this.cardPos(col, this.sel.i);
      if (p && vh) {
        let y = this.scrollY.get(col.id) ?? 0;
        if (p.top < y) y = p.top;
        else if (p.top + p.h > y + vh) y = p.top + p.h - vh;
        this.scrollY.set(col.id, Math.max(0, Math.min(this.maxY(col.id), y)));
      }
    }
    // The launch form belongs to the selected card: it closes when the selection leaves it or the task goes.
    if (this.open && !this.follow && (!this.task(this.open) || cols[this.sel.c]?.items[this.sel.i]?.id !== this.open)) { this.open = null; this.launch = null; }
    // A text box whose task went away (archived elsewhere, an older backup restored) closes.
    if (this.notesEdit && !this.task(this.notesEdit.id)) { this.notesEdit.done = true; this.notesEdit = null; this.wakeFocus?.(); }
    if (this.waitEdit) {
      if (this.task(this.waitEdit.id)) this.waitEdit.coming = false;
      else if (!this.waitEdit.coming) { if (this.waitTyped(this.waitEdit)) this.keepWait(this.waitEdit); this.waitEdit.done = true; this.waitEdit = null; this.wakeFocus?.(); }
    }
    if (this.rename?.kind === "task" && !this.task(this.rename.id)) { this.rename.done = true; this.rename = null; this.wakeFocus?.(); }
    // A text box that held the keyboard and is gone now (its card closed, say): the board takes the keyboard.
    if (this.inputs.size) {
      const live = this.liveInputs();
      const gone = [...this.inputs].filter((x) => !live.has(x));
      if (gone.length) { for (const x of gone) this.inputs.delete(x); if (!this.inputs.size) this.wakeFocus?.(); }
    }
    const inOverlay = !!props()?.overlay;
    // Focus can't move during render: do it from a task, right after. Asked for by flip() through shared state,
    // because a hidden copy doesn't render and can't notice it became visible.
    const ask = shared("corral.focusAt") ?? 0;
    // Only once actually shown (the request can arrive while the stack still shows the terminals), and again
    // shortly after, in case the app hands the keyboard back to the terminal pane after the switch.
    // Once per request, plus once when first shown as a popup (nothing asks there): grabbing it on every
    // render would pull the keyboard out of a text box the moment it opens (issue #1).
    const shown = inOverlay || find(layout(), "corral-view")?.active === "board";
    // A popup takes it once when it opens and ignores flips (they are another copy's, maybe in another window).
    if (shown && ((!inOverlay && ask && ask !== this.focusedAt) || (inOverlay && !this.overlayFocused))) {
      this.focusedAt = ask;
      this.overlayFocused = inOverlay;
      this.wakeFocus?.();
    }
    const ghost = this.drag && this.press && this.mouse && this.origin
      ? div().absolute().left((this.mouse.x - this.origin.x - this.press.dx) / zoom()).top((this.mouse.y - this.origin.y - this.press.dy) / zoom()).w(COL_W - 8)
        .p(10).rounded(8).border(1).border_color(t.accent).bg(t.surface).opacity(0.9).text_size(13).text_color(t.foreground).child(lift(t)).child(this.press.title)
      : null;
    const s = this.store;
    return v_flex().id("root").size_full().relative().bg(t.canvas).text_color(t.foreground)
      .track_focus(this.focus)
      .key_context("CorralBoard")
      // Bindings dev.19-22 installed live until Herdr restarts: answer them instead of failing.
      .on_action("corral_commit", (_e, cx) => this.commit(cx))
      .on_action("corral_newline", (_e, cx) => { (this.notesEdit?.state ?? (this.open && this.launch?.msg))?.replace?.("\n"); cx.notify(); })
      .on_key_down((e, cx) => this.key(e, cx))
      .on_mouse_down("left", (_e, cx) => { this.focus.focus(); this.colMenu = null; this.cardMenu = null; this.revealCard = 0; cx.notify(); })
      .on_mouse_move((e, cx) => {
        this.origin = { x: e.bounds.x, y: e.bounds.y };
        this.rootBox = e.bounds;
        if (!this.backOnBoard(e)) { this.moveTracked = false; cx.notify(); return; }
        this.mouse = e.position;
        // Over a card or a column's space the target is set already; anywhere else there is none.
        if (this.moveTracked) this.moveTracked = false;
        else if (this.drag) { this.over = null; cx.notify(); }
      })
      .on_mouse_up("left", (_e, cx) => {
        if (this.drag) { this.drop(cx); this.dragEnd = Date.now(); }
        this.press = null; this.drag = null; this.over = null; this.outside = null;
        cx.notify();
      })
      // Leaving the board doesn't end a drag (see leftBoard); coming back does, if the button was let go.
      .on_hover((h, cx) => { if (!h && this.press) { this.leftBoard(cx); cx.notify(); } })
      .child(h_flex().id("hdr").h(40).px(14).gap(10).flex_none().items_center().bg(t.chrome).border_b(1).border_color(t.border)
        .child(div().text_size(13).font_semibold().child("Corral"))
        .child(div().text_size(10.5).text_color(t.dim).child(BUILD))
        // Lit while the board has the keyboard (its keys work); dim when they'd go elsewhere.
        .child(div().id("kbd").text_size(10.5).text_color(this.focus.is_focused() || this.typing ? t.accent : alpha(t.dim, "66"))
          .tooltip(this.focus.is_focused() || this.typing ? "Keys go to the board" : "Click the board to use its keys").child("⌨"))
        .child(div().w(180).on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(Input.new(this.filterState).h(26).px(8).items_center().rounded(6).border(1).border_color(t.input).bg(t.background).text_size(12)))
        .child(div().flex_1())
        .child(this.kbd(t, "u"))
        .child(this.chip(t, "undo", "↶ Undo", false, (cx) => this.undo(cx)))
        .child(this.kbd(t, "U"))
        .child(this.chip(t, "redo", "↷ Redo", false, (cx) => this.undo(cx, true)))
        .child(this.kbd(t, "A"))
        .child(this.chip(t, "archive", "Archive", !!this.archiveView, () => { this.archiveView = this.archiveView ? null : { i: 0 }; this.focus.focus(); }))
        .child(this.chip(t, "new-task", "+ Task", false, (cx) => this.addTask(this.board.columns[0]?.id, cx)))
        .child(this.chip(t, "keys", "?", this.bar?.kind === "help", () => { this.bar = this.bar?.kind === "help" ? null : { kind: "help" }; }))
        .child(inOverlay
          ? this.chip(t, "close", "Close", false, () => { this.closePopup(true); })
          : find(layout(), "corral-view") ? this.chip(t, "back", "← Terminals", false, () => flip("main")) : div()))
      .when(!!this.nextUp(t, now), (el) => el.child(this.nextUp(t, now)))
      .when(!!this.checkNow(t, now), (el) => el.child(this.checkNow(t, now)))
      .when(!this.archiveView && !!this.spaceChips(t), (el) => el.child(this.spaceChips(t)))
      .when(!!s.error || s.readOnly, (el) => el.child(div().px(14).py(6).bg(alpha(t.blocked, "22")).text_size(12).text_color(t.blocked)
        .child(s.error ?? "This board was made by a newer Corral Board; it is shown read-only.")))
      // Sideways scrolling is ours: only a swipe's horizontal part (or shift + wheel) moves the board,
      // so a vertical swipe that reaches a column's end never turns into a sideways scroll.
      .when(!!this.archiveView, (el) => el.child(this.archivePanel(t)))
      .when(!this.archiveView, (el) => el.child(div().id("cols-view").flex_1().min_h(0).w_full().relative().overflow_hidden()
        .on_size_change((size, cx) => { this.viewW = size.width / zoom(); cx.notify(); })
        // Every move over the columns reaches here (nothing below stops it): note the area's box, and
        // autoscroll if a drag is near an edge.
        .on_mouse_move((e, cx) => {
          this.viewBox = e.bounds;
          if (!this.backOnBoard(e)) { cx.notify(); return; }
          this.mouse = e.position;
          if (this.drag) this.autoscroll(cx);
        })
        .on_scroll_wheel((e, cx) => {
          const dx = e.modifiers?.shift && !e.delta.x ? e.delta.y : e.delta.x;
          if (!dx) return;
          const max = Math.max(0, cols.length * (COL_W + 10) + 10 - (this.viewW ?? 0));
          const next = Math.max(0, Math.min(max, (this.scrollX ?? 0) - dx / zoom()));
          if (next !== this.scrollX) { this.scrollX = next; this.retarget(); cx.notify(); }
        })
        .child(h_flex().id("cols").absolute().top(0).bottom(0).left(-(this.scrollX ?? 0)).p(10).gap(10).items_stretch()
          .children(cols.map((c) => this.column(t, c, now))))))
      .when(!!this.alert, (el) => el.child(this.alertBar(t)))
      .when(!!this.bottomBar(t), (el) => el.child(this.bottomBar(t)))
      .when(!!ghost, (el) => el.child(ghost));
  }
}
