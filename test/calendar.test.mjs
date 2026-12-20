import test from "node:test";
import assert from "node:assert/strict";
import { calendarEvent } from "../src/ui/booking.js";

test("release reminders keep the calendar day and never claim a venue", () => {
  const file = calendarEvent({ key: "test", title: "A, B; C", ukDate: "2027-07-21" });
  assert.ok(file.includes("DTSTART;VALUE=DATE:20270721\r\n"));
  assert.ok(file.includes("SUMMARY:A\\, B\\; C release date"));
  assert.ok(!file.includes("LOCATION:"));
});

test("screening reminders convert offsets to UTC, escape text and fold long lines", () => {
  const film = { title: "Café 🎬".repeat(15) + "\r\nEND:VEVENT" };
  const file = calendarEvent(film, {
    id: "evening", startsAt: "2027-07-21T23:15:00+01:00", endsAt: "2027-07-22T01:25:00+01:00",
  }, "Local, Screen 1");
  assert.ok(file.includes("DTSTART:20270721T221500Z\r\nDTEND:20270722T002500Z"));
  assert.ok(file.includes("LOCATION:Local\\, Screen 1"));
  assert.ok(file.split("\r\n").every((line) => Buffer.byteLength(line) <= 75));
  assert.ok(file.replaceAll("\r\n ", "").includes("Café 🎬".repeat(15) + "\\nEND:VEVENT"));
  assert.equal(file.split("\r\nEND:VEVENT").length, 2);
});
