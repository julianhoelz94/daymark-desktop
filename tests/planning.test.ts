/** @file Cover invalid calendar inputs, generated datasets and repeatability. */
import { expect, it } from "vitest";
import { isDeepStrictEqual } from "node:util";
import { calendarDay, validateCapture } from "../src/services/planning";
import { fixtureFactory, newSeed } from "./support/fixtures";

it.each(["2027-02-29", "2032-04-31", "2032-02-1", "12.12.2028", "", "2032-08-11T00:00"])(
  "rejects %s",
  (value) => {
    expect(() => calendarDay(value)).toThrow(RangeError);
  },
);
it.each(["2032-02-29", "2027-03-28", "2027-10-31", "2031-12-31"])("keeps local day %s", (day) => {
  expect(calendarDay(day)).toBe(day);
});
it.each(["meeting", "task", "reply"])("protects blank %s", (field) => {
  expect(() => validateCapture({ ...fixtureFactory()(), [field]: "  " })).toThrow();
});
it.each([-1, Infinity, 1.5, 2 ** 32])("rejects invalid seed %s", (seed) => {
  expect(() => fixtureFactory(seed)).toThrow();
});
it("replays 10,000 random records without duplicate meeting names", () => {
  const seed = Number(process.env.DAYMARK_SEED ?? newSeed());
  console.log("DAYMARK_SEED=" + seed);
  const next = fixtureFactory(seed),
    again = fixtureFactory(seed);
  const titles = new Set<string>();
  for (let i = 0; i < 10000; i++) {
    const row = next();
    const valid = validateCapture(row);
    if (!isDeepStrictEqual(valid, again())) throw Error("Mismatch at record " + i);
    titles.add(row.meeting);
  }
  expect(titles.size).toBe(10000);
  expect(fixtureFactory((seed ^ 1) >>> 0)()).not.toEqual(fixtureFactory(seed)());
});
