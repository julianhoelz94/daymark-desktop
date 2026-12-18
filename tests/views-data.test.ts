/** @file Exercise occurrence-based counts, date boundaries and stable ordering without a DOM. */
import { expect, it } from "vitest";
import type { Workspace } from "../native-ui/bridge";
import { daily, rows, dates, progress, monthGrid } from "../native-ui/views-data";

const selected = "2026-03-01";
const data: Workspace = {
  repositoryId: "local",
  schemaVersion: 4,
  fileName: "Proof.daymark",
  writable: true,
  revision: 1,
  topicIds: ["paper", "ink"],
  topics: [
    { id: "paper", title: "Paper" },
    { id: "ink", title: "Ink", archived: true },
  ],
  links: [],
  meetings: [],
  points: [],
  replies: [],
  tasks: [
    { id: "p", title: "Repeat", topicId: "paper", status: "todo" },
    { id: "c", title: "Repeat", topicId: "paper", status: "waiting" },
    { id: "d", title: "Unused", topicId: "paper", status: "not_relevant" },
    { id: "x", title: "Another", topicId: "ink", status: "completed" },
  ],
  occurrences: [
    { id: "b", taskId: "p", planned: [selected, "2026-03-02"], due: selected },
    { id: "a", taskId: "p", planned: [selected], due: selected },
    { id: "z", taskId: "p", planned: [], due: null },
    { id: "c", taskId: "c", planned: [selected], due: "2026-02-27" },
    { id: "d", taskId: "d", planned: [], due: selected },
    { id: "e", taskId: "c", planned: [selected], due: "2026-02-21", status: "completed" },
    { id: "x", taskId: "x", planned: [selected], due: null },
  ],
  workflows: {
    views: { goals: [], estimates: { p: 25 } },
    taskflow: {
      edges: [
        { taskId: "p", parentId: null, followsId: null, hidden: true },
        { taskId: "c", parentId: "p", followsId: null, hidden: false },
      ],
      series: [],
    },
  },
};

it("breaks equal deadlines by occurrence ID, keeps unscheduled last and separates archived topics", () => {
  const all = rows(data, "*");
  expect(all.map((r) => r.occurrence.id)).toEqual(["e", "c", "a", "b", "d", "z"]);
  expect(rows(data, "ink").map((r) => r.task.id)).toEqual(["x"]);
  expect(rows(data)).toHaveLength(7);
  expect(rows({ ...data, tasks: [] })).toEqual([]);
  expect(all.filter((r) => r.hidden)).toHaveLength(2);
  expect(dates(all).size).toBe(4);
  expect(
    dates(all)
      .get(selected)
      ?.map((r) => r.occurrence.id),
  ).toEqual(["e", "c", "a", "b", "d"]);
});

it("counts a same-day plan and due once, including hidden work and excluding both terminal states", () => {
  const items = rows(data, "paper");
  expect(daily(items, selected)).toMatchObject({
    planned: 3,
    due: 2,
    minutes: 50,
    missing: 1,
    open: 3,
    overdue: 1,
  });
  expect(daily(items, selected).items).toHaveLength(5);
  expect(daily(items, "2026-03-02")).toMatchObject({ planned: 1, due: 0, overdue: 3, missing: 0 });
  expect(progress(items)).toEqual({ done: 1, retired: 1, total: 5 });
  expect(progress([])).toEqual({ done: 0, retired: 0, total: 0 });
});

it("keeps all six rows Monday first, including weekends, leap days and supported year boundaries", () => {
  const march = monthGrid(selected);
  expect(march.days).toHaveLength(42);
  expect(march.days[6]).toBe(selected);
  expect(march.days.filter(Boolean)).toHaveLength(31);
  expect(march.previous).toBe("2026-02-28");
  expect(march.next).toBe("2026-04-01");
  expect(monthGrid("2024-02-10").days).toContain("2024-02-29");
  expect(monthGrid("0001-01-01").previous).toBe("");
  expect(monthGrid("9999-12-30").next).toBe("");
  expect(monthGrid("2026-12-07").next).toBe("2027-01-01");
});
