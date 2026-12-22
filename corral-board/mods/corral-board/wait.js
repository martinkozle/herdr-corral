// What a card waits for, and when to look at it again: task.wait = { for, since, until }.
// corral-board/bin/corral has the same rules, dates and wording: change both.

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

// How long ago, short: "<1m", "6m", "2h", "3d".
export function ago(ms, now) {
  const m = Math.floor((now - ms) / 60000);
  return m < 1 ? "<1m" : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
}

// ---- days: "YYYY-MM-DD", the person's own calendar ----

const two = (n) => String(n).padStart(2, "0");
const DAY = 86400000;
// A day as a count of days (no clock changes to trip over), or null when there is no such day.
function count(y, m, d) {
  const at = new Date(Date.UTC(y, m - 1, d));
  return at.getUTCMonth() === m - 1 && at.getUTCDate() === d ? at.getTime() / DAY : null;
}
function countOf(day) {
  const m = /^([12]\d{3})-(\d\d)-(\d\d)$/.exec(typeof day === "string" ? day : "");
  return m && count(Number(m[1]), Number(m[2]), Number(m[3]));
}
const dayAt = (n) => new Date(n * DAY).toISOString().slice(0, 10);

// The local day at a time (ms).
export function dayOf(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

// What a person types for a day → "YYYY-MM-DD", or null when it can't be read: 2027-01-05, "5 jan", "jan 5" (the
// next such day, today included), "today", "tomorrow", a weekday (the next one, never today), "+3d", "+2w".
export function parseDay(text, today) {
  const x = text.trim().toLowerCase();
  const now = countOf(today);
  if (countOf(x) !== null) return x;
  if (x === "today") return today;
  if (x === "tomorrow") return dayAt(now + 1);
  const plus = /^\+(\d{1,4})\s*([dw])$/.exec(x);
  if (plus) return dayAt(now + Number(plus[1]) * (plus[2] === "w" ? 7 : 1));
  const named = (list, word) => (word.length < 3 ? -1 : list.findIndex((n) => n.startsWith(word)));
  const weekday = named(WEEKDAYS, x);
  if (weekday >= 0) return dayAt(now + ((weekday - new Date(now * DAY).getUTCDay() + 6) % 7) + 1);
  const dm = /^(\d{1,2})\s*([a-z]+)$/.exec(x);
  const md = /^([a-z]+)\s*(\d{1,2})$/.exec(x);
  const month = dm ? named(MONTHS, dm[2]) : md ? named(MONTHS, md[1]) : -1;
  if (month < 0) return null;
  // This year's, or the next there is (29 Feb).
  for (let y = Number(today.slice(0, 4)), i = 0; i <= 8; i++) {
    const n = count(y + i, month + 1, Number(dm ? dm[1] : md[2]));
    if (n !== null && n >= now) return dayAt(n);
  }
  return null;
}

// "5 Jan"; with its year when that is far off.
export function dayText(day, today) {
  const [y, m, d] = day.split("-").map(Number);
  const name = MONTHS[m - 1];
  return `${d} ${name[0].toUpperCase()}${name.slice(1, 3)}${Math.abs(countOf(day) - countOf(today)) > 300 ? ` ${y}` : ""}`;
}

// How far off a day is: "today", "tomorrow", "in 17d", "yesterday", "3d ago".
export function away(day, today) {
  const n = countOf(day) - countOf(today);
  return n === 0 ? "today" : n === 1 ? "tomorrow" : n === -1 ? "yesterday" : n > 0 ? `in ${n}d` : `${-n}d ago`;
}

// ---- the columns this goes by ----

const named = (board, id, name) => board.columns.find((c) => c.id === id) ?? board.columns.find((c) => String(c.name ?? "").trim().toLowerCase() === name) ?? null;
// The board's own, else one with that name, else none.
export const doneColumn = (board) => named(board, "done", "done");
export const waitingColumn = (board) => named(board, "others", "waiting");

// ---- a card's wait ----

// One line, without control characters.
export const oneLine = (text) => text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "").split(/\s+/).filter(Boolean).join(" ");

// { for, since, until }, or null when the card waits for nothing. What an edit by hand put there and can't be read
// counts as not there; it stays in the file.
export function waitOf(task) {
  const w = task?.wait;
  if (!w || typeof w !== "object") return null;
  const why = typeof w.for === "string" ? oneLine(w.for) : "";
  const until = countOf(w.until) === null ? null : w.until;
  return why || until ? { for: why, since: typeof w.since === "number" ? w.since : null, until } : null;
}

// Sets what a card waits for; `since` stays while the reason does. Both empty: it waits for nothing.
export function setWait(task, why, until, now) {
  const old = waitOf(task);
  if ((old?.for ?? "") === why && (old?.until ?? null) === until) return;
  if (!why && !until) delete task.wait;
  else task.wait = { for: why, since: old && old.for === why && old.since !== null ? old.since : now, until };
}

// A card went from one column to another: out of Waiting, or to Done, it waits no more.
export function leaveWait(board, task, from) {
  if (task.column === from) return;
  if (from === waitingColumn(board)?.id || task.column === doneColumn(board)?.id) delete task.wait;
}

// Whether it is time to look at a card again.
export function isDue(board, task, today) {
  const until = waitOf(task)?.until;
  return !!until && !task.archived && today >= until && task.column !== doneColumn(board)?.id;
}

// A card's line in two parts, either may be "": ["Ana: re-review PR 12 · waiting 12d", "check 5 Jan (in 14d)"].
export function waitParts(board, task, now) {
  const w = waitOf(task);
  if (!w) return ["", ""];
  const why = [w.for, w.for && w.since !== null ? `waiting ${ago(w.since, now)}` : ""].filter(Boolean).join(" · ");
  if (!w.until) return [why, ""];
  const today = dayOf(now);
  const day = dayText(w.until, today);
  // A date alone, on a card that isn't in Waiting, is a deadline.
  const words = w.for || task.column === waitingColumn(board)?.id ? ["check", "check today", "check was"] : ["by", "due today", "was due"];
  return [why, w.until === today ? words[1] : `${words[w.until > today ? 0 : 2]} ${day} (${away(w.until, today)})`];
}
