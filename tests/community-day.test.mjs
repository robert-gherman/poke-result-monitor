import test from "node:test";
import assert from "node:assert/strict";
import { encounterClock, encounterZones, inCommunityDay } from "../site/community-day.mjs";

test("local event windows include 14:00, exclude 17:00, and follow daylight saving", () => {
  const match = (result, utc) => inCommunityDay(encounterZones(result), Date.parse(utc));
  const japan = { location: "Sōja, Okayama, Japan" };
  for (const [time, expected] of [["04:59", false], ["05:00", true], ["07:59", true], ["08:00", false]]) {
    assert.equal(match(japan, "2026-12-12T" + time + ":00Z"), expected);
  }
  for (const date of ["2026-12-12T20:00Z", "2026-06-12T19:00Z"]) {
    assert.equal(match({ location: "Oak Park, Illinois, United States" }, date), true);
  }
  assert.equal(match({ location: "Unknown" }, "2026-12-12T20:00Z"), null);
  assert.equal(match({ location: "United States" }, "2026-12-12T20:00Z"), null);
  assert.equal(match({ timezone: "Asia/Kathmandu" }, "2026-12-12T08:15Z"), true);
  assert.equal(match({ location: "Hataitai, Wellington, New Zealand" }, "2026-12-12T01:00Z"), true);
});

test("local clock follows the encounter, including fractional offsets, daylight saving and revealed coordinates", () => {
  const now = Date.parse("2026-06-15T12:05Z");
  const clock = (result, coords) => encounterClock(encounterZones(result, coords), now);
  assert.equal(clock({ location: "Kathmandu, Nepal" }), "Local time 17:50");
  assert.match(clock({ location: "United States" }), /Possible local times:/);
  assert.equal(clock({ location: "United States" }, "40.71, -74.00"), "Local time 08:05");
  assert.equal(clock({ location: "Unknown", lat: 0, lng: 0 }), "Local time 12:05");
  assert.equal(clock({ location: "Unknown" }), "Local time unavailable");
});
