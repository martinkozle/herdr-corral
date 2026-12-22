// The "herdr" module for the tests: real files and programs, a made-up Herdr around them.
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";

export const world = { terminals: [], agents: [], spaces: [], calls: [], checking: false, gap: 0, exec: null, beforeWrite: null, overlay: null, closed: [], notes: [] };

export const appHome = () => process.env.HERDR_APP_HOME;
export const home = () => process.env.HERDR_APP_HOME;
export const checking = () => world.checking;
// As Herdr's: a program that fails resolves with its code; one that can't start rejects.
export const exec = (cmd, args = []) => world.exec?.(cmd, args) ?? new Promise((resolve, reject) => {
  execFile(cmd, args, (e, stdout, stderr) => (e && typeof e.code !== "number" ? reject(e) : resolve({ code: e ? e.code : 0, stdout, stderr })));
});
export const readTextFile = (p) => fs.readFile(p, "utf8").catch((e) => { if (e.code === "ENOENT") return null; throw e; });
// Compare, then replace. `gap` ms lie between the two, so nothing but the lock keeps a race out.
export async function writeTextFile(p, text, expected) {
  await world.beforeWrite?.(p);
  if ((await readTextFile(p)) !== expected) throw new Error("stale snapshot");
  if (world.gap) await new Promise((r) => setTimeout(r, world.gap));
  const temp = `${p}.${Math.random().toString(36).slice(2)}.node`;
  await fs.writeFile(temp, text);
  await fs.rename(temp, p);
  return null;
}
export const hc = async (args) => { world.calls.push(args); return { code: 0, stdout: "{}", stderr: "" }; };
export const agents = () => world.agents;
export const terminals = () => world.terminals;
export const spaces = () => world.spaces;
export const panes = () => [];
export const machines = () => [];
export const theme = () => new Proxy({}, { get: () => "#123456" });
export const run = () => {};
export const props = () => (world.overlay ? { overlay: world.overlay } : {});
export const layout = () => null;
export const closeOverlay = (id) => { world.closed.push(id); return null; };
export const notify = (n) => { world.notes.push(n); return "n"; };
export const nextCommand = () => new Promise(() => {});
export const knownAgents = async () => [];
export const watchFolder = () => new Promise(() => {}); // the tests reload by hand
export const focused = () => null;
export const shared = () => undefined;
export const setShared = () => {};
export const settings = () => ({ zoom: 1 });
