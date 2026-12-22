// The board's side of the race (see test_corral.py): the real store.js saves RACE_N changes, half of them
// bookkeeping, and reloads in between, as the folder watch does. Prints which of them it says it saved.
import { Store } from "./mod/store.js";
import { world } from "herdr";

world.gap = 4;
const store = new Store((ms) => new Promise((r) => setTimeout(r, ms)));
await store.load();
const saved = [];
await Promise.all(Array.from({ length: Number(process.env.RACE_N) }, async (_x, i) => {
  const id = `t-board-${i}`;
  store.load();
  const ok = await store.change((b) => { b.tasks.push({ id, title: id, notes: "", column: "todo", agents: [] }); }, { auto: i % 2 === 1 });
  if (ok) saved.push(id);
}));
console.log(JSON.stringify(saved));
