/** @file Group calendar assignments by occurrence and day, independently of local time. */
import { expect, it } from "vitest";
import type { Workspace } from "../native-ui/bridge";
import { isoDay } from "../native-ui/date-field";
import { project, offset } from "../native-ui/week-days";

const data: Workspace = {
  fileName: "Cove.daymark",
  repositoryId: "cove",
  writable: true,
  schemaVersion: 3,
  revision: 0,
  topics: [
    { id: "work", title: "Studio" },
    { id: "home", title: "Home" },
    { id: "archived", title: "Archive", archived: true },
  ],
  topicIds: ["work", "home", "archived"],
  meetings: [],
  points: [],
  replies: [],
  links: [],
  tasks: ["work", "home", "archived"].map((id) => ({ id, topicId: id, title: "Same", status: "todo" })),
  occurrences: [
    {
      id: "a",
      taskId: "work",
      planned: ["2031-12-29", "2032-01-02", "2032-01-02", "2032-01-09"],
      due: "2032-01-02",
      originalKey: "2032-01-01",
    },
    { id: "b", taskId: "work", planned: ["2032-01-02"], due: "2032-01-04", originalKey: "2032-01-02" },
    { id: "c", taskId: "home", planned: ["2032-01-03"], due: null },
    { id: "d", taskId: "home", planned: [], due: null },
    { id: "e", taskId: "archived", planned: ["2032-01-01"], due: null },
  ],
};

it("groups only equal occurrence/day pairs, across the Monday-first New Year week", () => {
  const board = project(data, "*", "2032-01-01", false);
  expect(board.days.map((day) => day.iso)).toEqual([
    "2031-12-29",
    "2031-12-30",
    "2031-12-31",
    "2032-01-01",
    "2032-01-02",
    "2032-01-03",
    "2032-01-04",
  ]);
  expect(board).toMatchObject({ cards: 5, planned: 4, deadlines: 2, hidden: 0 });
  expect(board.unscheduled.map((row) => row.occurrence.id)).toEqual(["d"]);
  expect(board.days[4].cards.map((item) => [item.occurrence.id, item.planned, item.due])).toEqual([
    ["a", true, true],
    ["b", true, false],
  ]);
  expect(board.days[6].cards[0]).toMatchObject({
    planned: false,
    due: true,
    occurrence: { planned: ["2032-01-02"] },
  });
});

it("hides weekends without treating weekend plans as unassigned", () => {
  const original = structuredClone(data);
  expect(project(data, "*", "2032-01-04", true)).toMatchObject({
    cards: 3,
    planned: 3,
    deadlines: 1,
    hidden: 2,
  });
  expect(project(data, "home", "2032-01-04", true)).toMatchObject({ cards: 0, hidden: 1 });
  expect(project(data, "home", "2032-01-04", false).days[5].cards[0].occurrence.id).toBe("c");
  expect(project(data, "archived", "2032-01-04", false).cards).toBe(1);
  expect(data).toEqual(original);
});

it("retains Gregorian days across leap, DST and supported calendar boundaries", () => {
  expect(offset("2032-02-28", 1)).toBe("2032-02-29");
  expect(offset("2026-03-29", 1)).toBe("2026-03-30");
  expect(offset("0001-01-01", -1)).toBe("");
  expect(offset("9999-12-31", 1)).toBe("");
  expect(project(data, "*", "9999-12-31", false).days).toHaveLength(5);
  expect(isoDay("29.02.2032")).toBe("2032-02-29");
  for (const bad of ["02.2032-01", "01-02.2032", "29.02.2031", "2000.02.29"])
    expect(() => isoDay(bad)).toThrow("invalid_date");
});

it("counts only open assignments while preserving closed records for review", () => {
  const file = structuredClone(data);
  file.workflows = { taskflow: { edges: [], series: [] } };
  file.occurrences[0].status = "completed";
  file.tasks[1].status = "not_relevant";
  const included = project(file, "*", "2032-01-02", false);
  expect(included.days[4].cards).toHaveLength(2);
  expect(included.deadlines).toBe(1);
  expect(included.planned).toBe(1);
  expect(included.unscheduled).toHaveLength(0);
  const open = project(file, "*", "2032-01-02", false, false);
  expect(open.days[4].cards).toHaveLength(1);
  expect(open.days[4].cards[0].occurrence.id).toBe("b");
  expect(open.days[6].cards[0].due).toBe(true);
});
