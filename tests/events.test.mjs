// Event-calendar logic. The time zone is pinned so local-time windows are deterministic.
process.env.TZ = "Europe/Bucharest";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseEventTime, normalizeEvents, normalizeEvent, eventTiming, eventSessions, groupEvents, featuredEvent, statusText, formatDuration, plainText, raidTier, normalizeRaids, normalizeEggs, normalizeResearch, normalizeRocket, safeEventLink, typeMeta } from "../site/events-core.mjs";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/scrapedduck.json", import.meta.url)));
const at = iso => Date.parse(iso);
const communityDay = normalizeEvent({ eventID: "cd", name: "December Community Day", eventType: "community-day", start: "2026-12-12T14:00:00.000", end: "2026-12-13T17:00:00.000", extraData: {} });

test("event times distinguish local wall-clock times from global instants and reject impossible dates", () => {
  assert.deepEqual(parseEventTime("2026-12-12T14:00:00.000"), { local: true, wall: at("2026-12-12T14:00:00Z"), parts: [2026, 11, 12, 14, 0, 0] });
  assert.equal(parseEventTime("2026-12-08T21:00:00.000Z").instant, at("2026-12-08T21:00:00Z"));
  assert.equal(parseEventTime("2026-12-08T21:00:00+02:00").instant, at("2026-12-08T19:00:00Z"));
  assert.equal(parseEventTime("2026-12-08T21:00-0530").instant, at("2026-12-09T02:30:00Z"));
  for (const bad of [null, "", "tomorrow", "2026-02-30T10:00:00", "2026-12-12T24:00:00", "2026-12-12 14:00", 1765548000000]) assert.equal(parseEventTime(bad), null, String(bad));
});

test("a Community Day spanning two days runs 2–5 PM local on each day", () => {
  const sessions = eventSessions(communityDay);
  assert.equal(sessions.length, 2);
  assert.deepEqual(sessions.map(s => [s.start.parts[2], s.start.parts[3], s.end.parts[3]]), [[12, 14, 17], [13, 14, 17]]);
  const timing = eventTiming(communityDay, at("2026-12-13T10:00:00Z"));
  assert.equal(timing.daily, true);
  // Bucharest is UTC+2, so 2 PM local is 12:00 UTC.
  assert.equal(timing.status, "elsewhere");
  assert.equal(timing.next, at("2026-12-13T12:00:00Z"));
});

test("local-time events report live here, live elsewhere, upcoming and ended at exact boundaries", () => {
  const status = iso => eventTiming(communityDay, at(iso)).status;
  assert.equal(status("2026-12-11T23:59:59Z"), "upcoming"); // Not yet 2 PM anywhere (UTC+14 starts at 00:00 UTC).
  assert.equal(status("2026-12-12T00:00:00Z"), "elsewhere"); // 2 PM on Kiritimati.
  assert.equal(status("2026-12-12T11:59:59Z"), "elsewhere");
  assert.equal(status("2026-12-12T12:00:00Z"), "live"); // 2 PM in Bucharest.
  assert.equal(status("2026-12-12T14:59:59Z"), "live");
  assert.equal(status("2026-12-12T15:00:00Z"), "elsewhere"); // Ended here; still running further west.
  assert.equal(status("2026-12-14T04:59:59Z"), "elsewhere"); // 4:59 PM on Baker Island (UTC−12), day 2.
  assert.equal(status("2026-12-14T05:00:00Z"), "ended");
  const live = eventTiming(communityDay, at("2026-12-12T12:30:00Z"));
  assert.equal(live.until, at("2026-12-12T15:00:00Z"));
  assert.equal(statusText(live, at("2026-12-12T12:30:00Z")), "Live · ends in 2h 30m");
  const between = eventTiming(communityDay, at("2026-12-12T16:00:00Z"));
  assert.match(statusText(between, at("2026-12-12T16:00:00Z")), /^Live in other time zones · starts here in 20h/);
});

test("global (UTC) events have one instant everywhere and are never 'live elsewhere'", () => {
  const event = normalizeEvent({ eventID: "gbl", name: "GO Battle League", eventType: "go-battle-league", start: "2026-12-08T21:00:00.000Z", end: "2026-12-15T21:00:00.000Z" });
  assert.equal(eventTiming(event, at("2026-12-08T20:59:59Z")).status, "upcoming");
  assert.equal(eventTiming(event, at("2026-12-08T21:00:00Z")).status, "live");
  assert.equal(eventTiming(event, at("2026-12-15T21:00:00Z")).status, "ended");
  assert.equal(eventTiming(event, at("2026-12-08T21:00:00Z")).local, false);
});

test("every event lands in exactly one section; none are dropped, including undated ones", () => {
  const events = normalizeEvents(fixture.events);
  assert.equal(events.length, fixture.events.length);
  for (const now of ["2026-11-01T00:00:00Z", "2026-12-12T12:30:00Z", "2027-06-01T00:00:00Z"]) {
    const groups = groupEvents(events, at(now));
    const ids = [...groups.live, ...[...groups.upcoming.values()].flat(), ...groups.tba, ...groups.ended].map(item => item.event.id);
    assert.equal(ids.length, events.length, now);
    assert.equal(new Set(ids).size, events.length, now);
    const upcoming = [...groups.upcoming.values()].flat();
    assert.ok(upcoming.every((item, i) => i === 0 || upcoming[i - 1].timing.next <= item.timing.next), "upcoming is chronological");
  }
  const tba = groupEvents(events, at("2026-12-12T12:30:00Z")).tba;
  assert.ok(tba.some(item => item.event.name === "Starly Spotlight Hour"));
});

test("the featured event prefers a live Community Day with its Pokémon, bonuses and research", () => {
  const groups = groupEvents(normalizeEvents(fixture.events), at("2026-12-12T12:30:00Z"));
  const featured = featuredEvent(groups);
  assert.equal(featured.event.type, "community-day");
  assert.equal(featured.timing.status, "live");
  assert.ok(featured.event.pokemon.length >= 10 && featured.event.pokemon.every(p => p.image.startsWith("https://cdn.leekduck.com/")));
  assert.ok(featured.event.pokemon.every(p => p.shiny), "Community Day spawns are marked shiny from the shinies list");
  assert.ok(featured.event.bonuses.length >= 5 && featured.event.research.length >= 1);
});

test("untrusted feed data is sanitized: markup, unsafe links and images, oversized lists, duplicates", () => {
  const events = normalizeEvents([
    { eventID: "x", name: "<img src=x onerror=alert(1)>Bad &amp; <b>bold</b>", eventType: "event", link: "javascript:alert(1)", image: "http://cdn.leekduck.com/a.png", start: "2026-12-12T10:00:00.000", end: "2026-12-12T11:00:00.000",
      extraData: { communityday: { spawns: Array.from({ length: 5000 }, (_, i) => ({ name: `Mon ${i}`, image: i ? "https://evil.example/a.png" : "data:image/png;base64,AAAA" })), bonuses: [{ text: "<script>x</script>2× XP", image: "https://cdn.leekduck.com/b.png" }] } } },
    { eventID: "x", name: "Duplicate id", eventType: "event" },
    { eventID: "y", name: "Mixed zones", eventType: "BAD TYPE!", start: "2026-12-12T10:00:00.000", end: "2026-12-12T11:00:00.000Z" },
    { eventID: "z", name: "Ends before start", eventType: "event", start: "2026-12-12T10:00:00.000", end: "2026-12-11T10:00:00.000" },
    null, 7, { name: "" }, { eventID: "w", name: "   " },
  ]);
  assert.deepEqual(events.map(e => e.id), ["x", "y", "z"]);
  const [bad, mixed, backwards] = events;
  assert.equal(bad.name, "Bad & bold");
  assert.equal(bad.link, "");
  assert.equal(bad.image, "");
  assert.equal(bad.pokemon.length, 200);
  assert.ok(bad.pokemon.every(p => p.image === ""));
  assert.equal(bad.bonuses[0].text, "x 2× XP");
  assert.equal(mixed.type, "event");
  assert.equal(eventTiming(mixed).status, "tba");
  assert.equal(eventTiming(backwards).status, "tba");
  assert.throws(() => normalizeEvents({ events: [] }), /unexpected format/);
  assert.equal(safeEventLink("https://leekduck.com/events/x/"), "https://leekduck.com/events/x/");
  assert.equal(safeEventLink("https://leekduck.com.evil.example/"), "");
  assert.equal(plainText("a&#x1F600;b&#0;c&bogus;"), "a😀bc&bogus;");
});

test("raid tiers, eggs, research and Rocket lineups normalize from the real feed shape", () => {
  assert.deepEqual(["1-Star Raids", "3-Star Raids", "5-Star Raids", "Mega Raids", "Shadow 5-Star Raids", "Ho-Oh Raid Hour", "Max Battle Day", "Super Mega Raid Day", "Elite Raids", "Dynamax Eevee during Max Monday"].map(raidTier), ["1", "3", "5", "mega", "shadow5", "5", "max", "primal", "elite", "max"]);
  const raids = normalizeRaids(fixture.raids);
  assert.deepEqual(raids.map(r => r.tier), ["1", "3", "5", "mega"]);
  assert.equal(raids.reduce((n, r) => n + r.bosses.length, 0), fixture.raids.length);
  assert.match(raids[0].bosses[0].cp, /^\d+–\d+$/);
  const eggs = normalizeEggs(fixture.eggs);
  assert.ok(eggs.every((g, i) => i === 0 || eggs[i - 1].km <= g.km));
  assert.ok(eggs.some(g => g.note === "Adventure Sync rewards"));
  assert.equal(eggs.reduce((n, g) => n + g.pokemon.length, 0), fixture.eggs.length);
  const research = normalizeResearch(fixture.research);
  assert.ok(research.length > 0 && research.every(task => !task.text.includes("<") && task.rewards.length));
  const rocket = normalizeRocket(fixture.rocket);
  assert.ok(rocket.length > 0 && rocket.every(r => r.slots.length === 3));
  for (const fn of [normalizeRaids, normalizeEggs, normalizeResearch, normalizeRocket]) {
    assert.throws(() => fn(null));
    assert.deepEqual(fn([null, {}, { name: 5 }]), []);
  }
});

test("durations and type labels are compact and total", () => {
  assert.deepEqual([0, 59000, 60000, 3599000, 3600000, 47 * 3600000, 49 * 3600000].map(formatDuration), ["0m", "0m 59s", "1m 00s", "1h", "1h", "47h", "2d 1h"]);
  assert.equal(typeMeta("community-day").label, "Community Day");
  assert.equal(typeMeta("brand-new-type", "Brand New").label, "Brand New");
});
