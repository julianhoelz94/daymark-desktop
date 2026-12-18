/** @file Anchored calendar previews must agree with the native generation tests. */
import { expect, it } from "vitest";
import { next, upcoming } from "../native-ui/taskflow-calendar";
import type { Rule } from "../native-ui/taskflow-state";

const rule: Rule = {
  frequency: "monthly",
  interval: 1,
  start: "2028-01-31",
  stop: null,
  weekdays: [],
  missed: "one",
};
it.each([
  [2027, 28],
  [2028, 29],
  [2100, 28],
  [2400, 29],
])("returns to the original day after February in %s", (year, feb) => {
  expect(upcoming({ ...rule, start: year + "-01-31" })).toEqual(
    ["01-31", "02-" + feb, "03-31", "04-30", "05-31"].map((md) => year + "-" + md),
  );
});
it("respects weekdays, interval, DST and inclusive end dates", () => {
  expect(
    upcoming({
      ...rule,
      start: "2026-12-16",
      frequency: "weekly",
      interval: 2,
      weekdays: [5, 1],
      stop: "2026-12-28",
    }),
  ).toEqual(["2026-12-18", "2026-12-28"]);
  expect(next("2026-03-28", "2026-03-28", "daily", 2, [])).toBe("2026-03-30");
  expect(next("2026-10-24", "2026-10-24", "weekly", 2, [])).toBe("2026-11-07");
  expect(next("2028-02-29", "2031-02-28", "yearly", 1, [])).toBe("2032-02-29");
  expect(next("2028-01-31", "2028-02-29", "monthly", 2, [])).toBe("2028-03-31");
  expect(next("0001-01-01", "0001-01-01", "weekly", 1, [3])).toBe("0001-01-03");
  expect(next("9999-12-31", "9999-12-31", "daily", 1, [])).toBeUndefined();
  expect(next("9999-12-31", "9999-12-31", "monthly", 1, [])).toBeUndefined();
});
