import { element } from "gpui-kit";
export const boxes = [];
class Box {
  static new(o) { return new this(o); }
  constructor({ value }) { this.v = value; this.on_ = {}; boxes.push(this); }
  value() { return this.v; }
  set_value(v) { this.v = v; }
  on(name, fn) { (this.on_[name] ??= []).push(fn); }
  emit(name, e, cx) { for (const fn of this.on_[name] ?? []) fn(e, cx); }
  focus() {}
  set_selected_range() {}
  set_auto_grow() {}
}
export const InputState = Box;
export const TextareaState = Box;
export const Input = { new: element };
export const Textarea = { new: element };
export const v_flex = element;
export const h_flex = element;
