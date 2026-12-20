import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { analyseHistory, historyReader } from "../src/history.mjs";

const now = Date.parse("2026-12-20T12:00Z");
const entry = (title, dates, options = {}) => JSON.stringify({
  site: "1", title, dates, at: dates[0] + "T10:00Z", ...options,
});

test("seasonal picks require two distinct past years at this site and handle the year boundary", async () => {
  const lines = [
    "incomplete {",
    entry("The Voyage", ["2024-01-01", "2024-01-03"]),
    entry("THE VOYAGE", ["2026-01-11"]),
    entry("Elsewhere", ["2024-01-02"]),
    entry("Elsewhere", ["2025-01-02"], { site: "2" }),
    entry("Event", ["2025-01-02", "2026-01-02"], { event: true }),
    entry("Just once", ["2025-01-03", "2025-01-12"]),
    entry("Past season", ["2023-10-01", "2025-10-01"]),
  ];
  const { weekly, seasonal } = await analyseHistory(lines, "1", now);
  assert.equal(weekly, null);
  assert.deepEqual(seasonal, [{ title: "The Voyage", month: "2027-01", years: ["2024", "2026"] }]);
});

test("a seasonal prediction disappears once a run is logged for its target month", async () => {
  const lines = [
    entry("Winter", ["2024-12-05", "2025-12-04"]),
    entry("WINTER", ["2026-12-05"]),
    entry("New Year", ["2025-01-01", "2026-01-02"]),
    entry("New Year", ["2027-01-15"], { at: "2026-12-01T10:00Z" }),
  ];
  assert.deepEqual((await analyseHistory(lines, "1", now)).seasonal, []);
  assert.deepEqual((await analyseHistory(lines.reverse(), "1", now)).seasonal, []);
});

test("weekly pattern counts distinct programmes, requires a majority and respects UK summer time", async () => {
  const rows = (offsets) => offsets.flatMap((days, i) => {
    const friday = Date.parse("2026-08-07") + i * 7 * 864e5;
    const date = new Date(friday).toISOString().slice(0, 10);
    const at = new Date(friday - days * 864e5 + 16 * 3600_000).toISOString();
    return ["A", "B", "C", "D", "E"].map((title) => entry(title, [date], { at }));
  });
  const pattern = async (...days) => (await analyseHistory(rows(days), "1", now)).weekly;
  assert.equal(await pattern(3, 3, 3), null);
  assert.equal(await pattern(3, 3, 2, 2), null);
  assert.deepEqual(await pattern(3, 3, 2, 3, 10), { weekday: "Tuesday", count: 3, total: 4, time: "17:00" });
});

test("missing release log leaves the guide available", async () => {
  const read = historyReader(join(tmpdir(), "showtime-missing-" + process.pid, "log.jsonl"), "1");
  assert.equal(await read(), null);
});
