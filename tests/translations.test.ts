/** @file Check resource keys, interpolation and the independent German calendar convention. */
// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { isoDay } from "../native-ui/date-field";
import {
  calendarDay,
  dateTime,
  english,
  language,
  text,
  count,
  errorMessage,
} from "../native-ui/labels";

it("supplies English for every screen and preserves each placeholder", () => {
  const page = new DOMParser().parseFromString(
    readFileSync("native-ui/index.html", "utf8"),
    "text/html",
  );
  const required = Array.from(page.querySelectorAll("template"), (element) => element.content);
  for (const view of [page, ...required]) {
    for (const node of view.querySelectorAll("[data-label]")) {
      expect(english[node.getAttribute("data-label") as keyof typeof english]).toBeTruthy();
    }
  }
  for (const entry of Object.values(english)) expect(entry.trim()).toBeTruthy();
  expect(() => language("en-XA", { revision: "Without a revision" })).toThrow("revision");
  expect(() => language("en-XA", { revision: "Wrong {name}" })).toThrow("revision");
  language("en-XA", { revision: "Current repository revision {number}" });
  expect(text("revision", { number: 123 })).toBe("Current repository revision 123");
  expect(text("heading")).toBe("Choose a repository");
});

it("renders counts and German calendar days under English labels without interpreting ISO days in UTC", () => {
  language("en", {});
  expect(count("meetings", 1)).toBe("1 meeting");
  expect(count("meetings", 0)).toBe("0 meetings");
  expect(count("actions", 2)).toBe("2 actions");
  expect(count("actions", 1)).toBe("1 action");
  expect(calendarDay("2032-01-02")).toBe("02.01.2032");
  expect(dateTime(new Date(2032, 0, 2, 9, 3).getTime())).toBe("02.01.2032 09:03");
  expect(dateTime(null)).toBe("Time unavailable");
});

it("translates known error codes without revealing host diagnostics", () => {
  language("en", {});
  expect(errorMessage(new Error("locked"))).toContain("another");
  expect(errorMessage(new Error("secret file path"))).toBe(english.storage_error);
  expect(errorMessage("invalid")).toBe(english.storage_error);
});

it("validates leap days, calendar range and German or ISO syntax", () => {
  expect(isoDay("29.02.2032")).toBe("2032-02-29");
  expect(isoDay("0001-01-01")).toBe("0001-01-01");
  for (const invalid of ["29.02.2031", "2029-02-29", "01.01.0000", "2030-13-01", "30/07/2031"]) {
    expect(() => isoDay(invalid)).toThrow("invalid_date");
  }
});
