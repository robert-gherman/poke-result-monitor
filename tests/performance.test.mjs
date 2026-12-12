// Performance budgets for the hot paths that run on every keystroke, search, reload or tick.
// Budgets are ~10× the measured cost on a laptop so they catch regressions, not noise.
process.env.TZ = "America/New_York";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { matchPokemonOptions, parsePokemonPresets, serializePokemonPresets, MAX_PRESETS } from "../site/pokemon-lists.mjs";
import { buildSearchPayload, parseSearchResponse } from "../site/search-core.mjs";
import { ExpiringCache, searchKey, searchExpiry } from "../site/cache.mjs";
import { normalizeEvents, groupEvents, eventTiming, normalizeRaids, normalizeEggs, normalizeResearch, normalizeRocket } from "../site/events-core.mjs";
import { pokemonSpriteUrls } from "../site/sprites.mjs";

const catalog = JSON.parse(readFileSync(new URL("../site/data/pokemon.json", import.meta.url)));
const fixture = JSON.parse(readFileSync(new URL("./fixtures/scrapedduck.json", import.meta.url)));
// Same option list the page builds from the catalogue.
const options = [];
const seen = new Set();
for (const p of catalog) {
  if (!seen.has(p.pokemon_id)) { options.push({ key: `p${p.pokemon_id}`, label: p.species_name, pokemon_id: p.pokemon_id, species: true }); seen.add(p.pokemon_id); }
  if (p.form_suffix) options.push({ key: `p${p.pokemon_id}f${p.form_id}c`, label: `${p.species_name} (${p.form_suffix.replaceAll("_", " ")})`, pokemon_id: p.pokemon_id, form_id: p.form_id, costume_id: null, form_suffix: p.form_suffix });
}

function measure(fn, runs = 25) {
  fn(); // warm up the JIT
  const times = [];
  for (let i = 0; i < runs; i++) { const start = performance.now(); fn(); times.push(performance.now() - start); }
  times.sort((a, b) => a - b);
  return { median: times[Math.floor(runs / 2)], max: times.at(-1) };
}

test("typing: every keystroke filters the full catalogue well within one frame", () => {
  assert.ok(options.length > 1500, `catalogue has ${options.length} options`);
  for (const query of ["p", "pi", "pik", "pika", "pikachu", "#025", "025", "mr mime", "flabebe", "alola", "zzzz", "a"]) {
    const { median } = measure(() => matchPokemonOptions(options, query));
    assert.ok(median < 8, `"${query}" took ${median.toFixed(2)}ms (budget 8ms)`);
  }
  assert.equal(matchPokemonOptions(options, "pikachu")[0].label, "Pikachu");
});

test("image URLs for the whole catalogue are generated in under 20 ms", () => {
  const { median } = measure(() => { for (const option of options) pokemonSpriteUrls(option); });
  assert.ok(median < 20, `${median.toFixed(2)}ms`);
});

test("search payloads, response parsing and cache keys scale to 5,000 results", () => {
  const values = { iv_percent_min: "90", cp_min: "1500", level_min: "30", sizes: ["XL", "XXL"], weather: "boosted", location: "Bucharest", sort: "IV" };
  const selection = { pokemonIds: Array.from({ length: 1025 }, (_, i) => i + 1), speciesForms: [], forms: [] };
  assert.ok(measure(() => buildSearchPayload(values, selection)).median < 5);
  const results = Array.from({ length: 5000 }, (_, i) => ({ encounter_id: `e${i}`, pokemon_id: (i % 1025) + 1, despawn_at: new Date(Date.now() + 600000 + i).toISOString() }));
  assert.ok(measure(() => parseSearchResponse({ results })).median < 20);
  assert.ok(measure(() => searchExpiry(results, Date.now())).median < 30);
  assert.ok(measure(() => searchKey(buildSearchPayload(values, selection))).median < 10);
  const cache = new ExpiringCache(8);
  const { median } = measure(() => { for (let i = 0; i < 1000; i++) { cache.set(`k${i}`, i, Date.now() + 60000); cache.get(`k${i - 1}`); } });
  assert.ok(median < 20, `cache churn ${median.toFixed(2)}ms`);
  assert.equal(cache.entries.size, 8);
});

test("the largest allowed favorites list loads and saves quickly", () => {
  const presets = Array.from({ length: MAX_PRESETS }, (_, i) => ({ id: `id-${i}`, name: `Preset ${i}`, mode: "include", keys: Array.from({ length: 5000 }, (_, k) => `p${k + 1}`) }));
  let raw;
  const save = measure(() => { raw = serializePokemonPresets(presets); }, 5);
  const load = measure(() => parsePokemonPresets(raw), 5);
  assert.ok(save.median < 400 && load.median < 400, `save ${save.median.toFixed(1)}ms, load ${load.median.toFixed(1)}ms`);
});

test("events: normalizing, grouping and re-timing a 1,000-event calendar stays fast", () => {
  const big = Array.from({ length: 1000 }, (_, i) => ({ ...fixture.events[i % fixture.events.length], eventID: `ev-${i}` }));
  let events;
  const normalize = measure(() => { events = normalizeEvents(big); }, 9);
  assert.equal(events.length, 1000);
  assert.ok(normalize.median < 150, `normalize ${normalize.median.toFixed(1)}ms`);
  const group = measure(() => groupEvents(events, Date.parse("2026-12-12T15:00:00Z")), 9);
  assert.ok(group.median < 60, `group ${group.median.toFixed(1)}ms`);
  // The page re-times every event every 30 s to move cards between sections.
  const tick = measure(() => { for (const event of events) eventTiming(event); }, 9);
  assert.ok(tick.median < 40, `tick ${tick.median.toFixed(1)}ms`);
  const feeds = measure(() => { normalizeRaids(fixture.raids); normalizeEggs(fixture.eggs); normalizeResearch(fixture.research); normalizeRocket(fixture.rocket); });
  assert.ok(feeds.median < 10, `feeds ${feeds.median.toFixed(1)}ms`);
});
