/** @file Exercise the focused next-week target, keyboard reversal and date boundaries. */
// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { Plan } from "../native-ui/plan";
import { element } from "../native-ui/elements";

const occurrence = { id: "work", taskId: "one", planned: ["2032-01-02"], due: "2032-01-07" };
const submit = vi.fn();

beforeEach(() => {
  document.body.innerHTML = `<section id="action-view"><form id="move-form">
   <select id="move-from"><option>2032-01-02</option><option>2032-01-05</option>
   <option>2032-01-04</option><option>9999-12-31</option></select>
   <input id="move-to"></form><div id="plan-controls" hidden>
   <span id="plan-chip"></span><button id="next-monday"></button>
   <button id="undo-move" hidden></button></div></section>`;
  submit.mockClear();
  element("move-form").onsubmit = (event) => {
    event.preventDefault();
    submit();
  };
});

it("accepts a local drag, ignores unrelated drops and cancels without writing", () => {
  new Plan().mount(occurrence, 1);
  const target = element("next-monday");
  const chip = element("plan-chip");
  expect(target.textContent).toContain("05.01.2032");
  target.dispatchEvent(new Event("dragover"));
  target.dispatchEvent(new Event("drop"));
  chip.dispatchEvent(new Event("dragstart"));
  target.dispatchEvent(new Event("dragover"));
  expect(target.classList.contains("drop-active")).toBe(true);
  target.dispatchEvent(new Event("dragleave"));
  chip.dispatchEvent(new Event("dragend"));
  target.dispatchEvent(new Event("drop"));
  expect(submit).not.toHaveBeenCalled();
  chip.dispatchEvent(Object.assign(new Event("dragstart"), { dataTransfer: { setData: vi.fn() } }));
  target.dispatchEvent(new Event("drop"));
  expect(element<HTMLInputElement>("move-to").value).toBe("05.01.2032");
  expect(submit).toHaveBeenCalledOnce();
  expect(target.classList.contains("drop-active")).toBe(false);
});

it("allows keyboard access and never offers dates outside the supported years", () => {
  new Plan().mount(occurrence, 1);
  const select = element<HTMLSelectElement>("move-from");
  const target = element("next-monday");
  for (const [from, expected] of [
    ["2032-01-04", "05.01.2032"],
    ["2032-01-05", "12.01.2032"],
  ]) {
    select.value = from;
    select.dispatchEvent(new Event("change"));
    expect(target.textContent).toContain(expected);
  }
  select.value = "9999-12-31";
  select.dispatchEvent(new Event("change"));
  expect(target.hidden).toBe(true);
});

it.each(["ctrlKey", "metaKey"])(
  "uses %s+Z on the same saved revision outside editable controls",
  (modifier) => {
    const plan = new Plan();
    const moved = { ...occurrence, planned: ["2032-01-05"] };
    element<HTMLInputElement>("move-to").value = "05.01.2032";
    plan.remember(occurrence, 2);
    plan.mount(moved, 3);
    expect(element("undo-move").hidden).toBe(true);
    plan.mount(moved, 2);
    expect(element("undo-move").hidden).toBe(false);
    const options = { [modifier]: true, key: "z", bubbles: true, cancelable: true };
    element("move-to").dispatchEvent(new KeyboardEvent("keydown", options));
    element("action-view").dispatchEvent(new KeyboardEvent("keydown", { ...options, key: "d" }));
    expect(submit).not.toHaveBeenCalled();
    element("action-view").dispatchEvent(new KeyboardEvent("keydown", options));
    expect(submit).toHaveBeenCalledOnce();
    expect(element<HTMLSelectElement>("move-from").value).toBe("2032-01-05");
    expect(element<HTMLInputElement>("move-to").value).toBe("02.01.2032");
  },
);

it("does not undo a consolidation by moving the only remaining assignment", () => {
  const plan = new Plan();
  element<HTMLInputElement>("move-to").value = "05.01.2032";
  plan.remember({ ...occurrence, planned: ["2032-01-02", "2032-01-05"] }, 2);
  plan.mount(occurrence, 2);
  expect(element("undo-move").hidden).toBe(true);
});
