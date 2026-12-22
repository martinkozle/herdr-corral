// Just enough of the drawing library to run the board's render and read back what it says: every method
// returns the element; child texts are kept.
export class View {}
export function element() {
  const kids = [];
  const ons = []; // [name, handler], for a test to fire
  const p = new Proxy(function () {}, {
    get(_t, k) {
      if (k === "kids") return kids;
      if (k === "ons") return ons;
      if (typeof k === "symbol" || k === "then") return undefined;
      if (k === "when") return (c, fn) => { if (c) fn(p); return p; };
      if (k === "child") return (x) => { kids.push(x); return p; };
      if (k === "children") return (x) => { kids.push(...x); return p; };
      return (...a) => { if (k.startsWith("on_")) ons.push([k, a.at(-1)]); return p; };
    },
  });
  return p;
}
export const text = (x) => (typeof x === "string" ? x : x?.kids ? x.kids.map(text).join("|") : "");
export const handlers = (x) => (x?.kids ? [...x.ons, ...x.kids.flatMap(handlers)] : []);
export const div = element;
export const svg = element;
export const image = element;
