// End-to-end performance and robustness checks in standalone Chromium (DevTools protocol, no Playwright).
// Start Chromium with --headless=new --remote-debugging-port=9222 and `npm run dev` first, then:
//   node tests/chromium-perf.mjs
// Every network request is answered from fixtures, so results are deterministic and offline.
import assert from "node:assert/strict";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { normalizeEggs, normalizeRaids } from "../site/events-core.mjs";

const fixture = JSON.parse(await readFile(new URL("./fixtures/scrapedduck.json", import.meta.url)));
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64").toString("base64");
const FIXED_NOW = Date.parse("2026-12-12T12:30:00Z"); // 2:30 PM in Bucharest: Community Day is live.
const ORIGIN = "http://127.0.0.1:4173";
const report = {};
const errors = [];
let feedMode = "ok";
let feedRequests = 0;
let resultCount = 1000;
let searchRequests = 0;

const pages = await (await fetch(`http://127.0.0.1:${process.env.CHROMIUM_DEBUG_PORT || 9222}/json/list`)).json();
const target = pages.find(p => p.type === "page");
assert.ok(target, "Standalone Chromium must have an open page");
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.addEventListener("open", resolve, { once: true }); ws.addEventListener("error", reject, { once: true }); });
let id = 0;
const pending = new Map();
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const requestId = ++id;
    const timer = setTimeout(() => { pending.delete(requestId); reject(new Error(`CDP timeout: ${method}`)); }, 30000);
    pending.set(requestId, { resolve, reject, timer });
    ws.send(JSON.stringify({ id: requestId, method, params }));
  });
}
const respond = (requestId, body, responseCode = 200, type = "application/json") => send("Fetch.fulfillRequest", { requestId, responseCode, responseHeaders: [{ name: "Content-Type", value: type }, { name: "Access-Control-Allow-Origin", value: "*" }], body: type === "image/png" ? body : Buffer.from(typeof body === "string" ? body : JSON.stringify(body)).toString("base64") });
const FEED_FILES = { "events.min.json": "events", "raids.min.json": "raids", "eggs.min.json": "eggs", "research.min.json": "research", "rocketLineups.min.json": "rocket" };
const results = () => Array.from({ length: resultCount }, (_, i) => ({ encounter_id: `perf-${i}`, pokemon_id: i === 0 ? 1234 : (i % 1025) + 1, pokemon_name: i === 0 ? "Missing sprite" : `Pokémon ${i}`, form: i % 7 === 0 ? "ALOLA" : null, cp: 1000 + i, level: 30, iv_percent: 100, raw_iv: "15/15/15", size: "M", location: "Bucharest, Romania", timezone: "Europe/Bucharest", shiny: i % 11 === 0, despawn_at: new Date(FIXED_NOW + 1800000 + i * 1000).toISOString(), reveal_code: `perf-${i}` }));

ws.addEventListener("message", async event => {
  const data = JSON.parse(event.data);
  if (data.id) {
    const promise = pending.get(data.id);
    if (!promise) return;
    clearTimeout(promise.timer); pending.delete(data.id);
    data.error ? promise.reject(new Error(data.error.message)) : promise.resolve(data.result);
    return;
  }
  if (data.method === "Runtime.exceptionThrown") errors.push(data.params.exceptionDetails.exception?.description || data.params.exceptionDetails.text);
  if (data.method !== "Fetch.requestPaused") return;
  const { requestId, request } = data.params;
  try {
    const url = new URL(request.url);
    if (url.pathname.endsWith("/config.js")) return await respond(requestId, `window.POGO_CONFIG={apiEndpoint:"${ORIGIN}/api/bridge"};`, 200, "text/javascript");
    if (url.pathname.endsWith("/api/bridge")) {
      const route = url.searchParams.get("route");
      if (route === "search") { searchRequests++; return await respond(requestId, { results: results(), cap: 10, total_matches: 0 }); }
      return await respond(requestId, { error: "not used" }, 404);
    }
    const feed = Object.entries(FEED_FILES).find(([file]) => url.pathname.endsWith(file));
    if (feed) {
      feedRequests++;
      if (feedMode === "down" || (feedMode === "partial" && feed[1] === "research")) return await respond(requestId, "Server error", 500, "text/plain");
      if (feedMode === "hostile" && feed[1] === "events") return await respond(requestId, [...fixture.events, { eventID: "xss", name: "<img src=x onerror=\"window.__xss=1\">Hostile <b>event</b>", eventType: "event", link: "javascript:window.__xss=2", image: "https://evil.example/x.png", start: "2026-12-12T10:00:00.000", end: "2026-12-20T10:00:00.000" }]);
      return await respond(requestId, fixture[feed[1]]);
    }
    if (/\/1234\.png$/.test(url.pathname) || url.pathname.includes("pm1234")) return await respond(requestId, "", 404, "text/plain");
    return await respond(requestId, PNG, 200, "image/png");
  } catch (error) { errors.push(`fixture: ${error.message}`); }
});

async function evaluate(expression, userGesture = false) {
  const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
}
async function until(expression, timeout = 15000) {
  const deadline = Date.now() + timeout;
  do { if (await evaluate(expression)) return; await new Promise(resolve => setTimeout(resolve, 25)); } while (Date.now() < deadline);
  throw new Error(`Timed out: ${expression}`);
}
async function viewport(width, height = 844) {
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 });
  await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
}
async function noOverflow(label) {
  const layout = await evaluate(`({width:innerWidth,scroll:document.documentElement.scrollWidth,offenders:[...document.querySelectorAll('main *, header *')].filter(e=>{const r=e.getBoundingClientRect();return r.width && !e.closest('dialog:not([open]),.section-nav,.pokemon-suggestions') && (r.right>innerWidth+1||r.left<-1)}).slice(0,5).map(e=>e.tagName+'.'+e.className)})`);
  assert.ok(layout.scroll <= layout.width + 1, `${label}: horizontal overflow ${JSON.stringify(layout)}`);
  assert.equal(layout.offenders.length, 0, `${label}: clipped elements ${JSON.stringify(layout)}`);
}
// Time from a synchronous action until the next painted frame.
const timed = action => evaluate(`new Promise(resolve => { const start = performance.now(); ${action}; requestAnimationFrame(() => setTimeout(() => resolve(performance.now() - start))); })`, true);
const metrics = async () => Object.fromEntries((await send("Performance.getMetrics")).metrics.map(m => [m.name, m.value]));
const longTasks = () => evaluate("(window.__longTasks || []).splice(0)");
async function open(path) {
  await evaluate('document.documentElement.dataset.reloading="true"').catch(() => {});
  await send("Page.navigate", { url: `${ORIGIN}${path}` });
  await until(`location.pathname === ${JSON.stringify(path === "/" ? "/" : path)} && document.readyState === "complete" && !document.documentElement.dataset.reloading`);
}
function budget(name, value, limit, unit = "ms") {
  report[name] = Math.round(value * 10) / 10;
  console.log(`  ${value <= limit ? "ok  " : "SLOW"} ${name}: ${report[name]}${unit} (budget ${limit}${unit})`);
  assert.ok(value <= limit, `${name} ${value}${unit} exceeds ${limit}${unit}`);
}

try {
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Performance.enable");
  await send("Emulation.setTimezoneOverride", { timezoneId: "Europe/Bucharest" });
  await send("Fetch.enable", { patterns: [{ urlPattern: "*api/bridge*" }, { urlPattern: "*/config.js" }, { urlPattern: "https://raw.githubusercontent.com/*" }, { urlPattern: "https://cdn.leekduck.com/*" }, { urlPattern: "https://leekduck.com/*" }] });
  await send("Storage.clearDataForOrigin", { origin: ORIGIN, storageTypes: "local_storage" });
  // Fixed clock, long-task and CSP-violation recorders, installed before any page script runs.
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `
    { const realNow = Date.now.bind(Date); const offset = ${FIXED_NOW} - realNow(); Date.now = () => realNow() + offset + (globalThis.__advance || 0); }
    window.__longTasks = []; window.__csp = [];
    try { new PerformanceObserver(list => { for (const e of list.getEntries()) window.__longTasks.push(Math.round(e.duration)); }).observe({ type: "longtask", buffered: true }); } catch {}
    document.addEventListener("securitypolicyviolation", e => window.__csp.push(e.violatedDirective + " " + e.blockedURI));` });

  console.log("Search page");
  await viewport(390);
  await open("/");
  await until('!document.querySelector("#pokemon-search").disabled');
  const nav = await evaluate('(() => { const n = performance.getEntriesByType("navigation")[0]; return { dcl: n.domContentLoadedEventEnd, load: n.loadEventEnd }; })()');
  budget("search: DOMContentLoaded", nav.dcl, 1500);
  budget("search: catalogue ready (after load)", await evaluate("performance.now()"), 3000);
  // Self-check: the recorder must see a deliberate 80 ms page task, or "0 ms" would mean nothing.
  // (Work injected through DevTools is not reported, so the block is scheduled by the page itself.)
  await longTasks();
  await evaluate("setTimeout(() => { const t = performance.now(); while (performance.now() - t < 80) {} })");
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.ok((await longTasks()).some(ms => ms >= 75), "long-task observer is working");

  const keystrokes = [];
  for (const query of ["c", "ch", "cha", "char", "chari", "chariz", "charizard", "a", "#025", "zzz"]) {
    keystrokes.push(await timed(`const i = document.querySelector("#pokemon-search"); i.focus(); i.value = ${JSON.stringify(query)}; i.dispatchEvent(new Event("input"))`));
  }
  budget("search: slowest keystroke → painted suggestions", Math.max(...keystrokes), 50);
  assert.ok(await evaluate('[...document.querySelectorAll(".pokemon-suggestion")].every(li => li.querySelector("img.sprite, .sprite-fallback"))'), "every suggestion shows an image");
  await evaluate('{ const i = document.querySelector("#pokemon-search"); i.value = "vulpix"; i.dispatchEvent(new Event("input")); document.querySelector("#pokemon-suggestion-0").click(); i.value = "vulpix alola"; i.dispatchEvent(new Event("input")); document.querySelector("#pokemon-suggestion-0").click(); i.blur(); }');
  assert.equal(await evaluate('[...document.querySelectorAll(".pokemon-chip")].filter(c => c.querySelector("img, .sprite-fallback")).length'), 2, "chips show images next to names");
  assert.match(await evaluate('document.querySelector(".pokemon-chip img").src'), /PokeAPI|PokeMiners/);

  budget("search: open picker with full catalogue → painted", await timed('document.querySelector("#pokemon-picker").click()'), 250);
  const rows = await evaluate('document.querySelectorAll(".picker-option").length');
  assert.ok(rows > 1500, `picker lists the full catalogue (${rows})`);
  assert.equal(await evaluate('document.querySelectorAll(".picker-option img, .picker-option .sprite-fallback").length'), rows, "every picker row has an image");
  const lazy = await evaluate('[...document.querySelectorAll(".picker-option img")].filter(i => i.complete && i.naturalWidth).length');
  assert.ok(lazy < 200, `picker images load lazily (${lazy} of ${rows} decoded on open)`);
  budget("search: picker filter keystroke → painted", await timed('const s = document.querySelector("#picker-search"); s.value = "pi"; s.dispatchEvent(new Event("input"))'), 120);
  await timed('const s = document.querySelector("#picker-search"); s.value = ""; s.dispatchEvent(new Event("input"))');
  await evaluate('document.querySelector("#picker-dialog").close()');
  report["search: long tasks while typing/picking"] = await longTasks();

  await evaluate('document.querySelector("#search-form").reset()');
  await new Promise(resolve => setTimeout(resolve, 50));
  const searchTimes = [];
  let before;
  for (let run = 0; run < 4; run++) {
    if (run === 1) { await send("HeapProfiler.collectGarbage"); before = await metrics(); }
    // Each run is a new fetch: advance the clock past the 15 s search cache.
    await evaluate(`globalThis.__advance = ${(run + 1) * 20000}`);
    searchTimes.push(await evaluate(`new Promise(resolve => { const start = performance.now(); document.querySelector("#search-button").click(); const check = () => document.querySelectorAll(".result-card").length === ${resultCount} && document.querySelector("#search-button").disabled === false ? requestAnimationFrame(() => resolve(performance.now() - start)) : setTimeout(check, 5); check(); })`, true));
  }
  budget(`search: ${resultCount} results fetched → painted (median)`, searchTimes.sort((a, b) => a - b)[2], 1200);
  assert.equal(searchRequests, 4);
  await longTasks();
  await new Promise(resolve => setTimeout(resolve, 3200)); // three 1-second ticks over 1,000 cards
  const tickTasks = await longTasks();
  budget("search: longest task during 1 s countdown ticks (1,000 cards)", Math.max(0, ...tickTasks), 50);
  await send("HeapProfiler.collectGarbage");
  const after = await metrics();
  report["search: DOM nodes after search 1 / search 4"] = [before.Nodes, after.Nodes];
  // Re-rendering must replace old cards, not accumulate them: searches 2–4 add nothing.
  budget("search: DOM node growth over 3 repeat searches", after.Nodes - before.Nodes, resultCount * 0.05, " nodes");
  budget("search: event-listener growth over 3 repeat searches", after.JSEventListeners - before.JSEventListeners, 50, "");
  budget("search: JS heap growth over 3 repeat searches", (after.JSHeapUsedSize - before.JSHeapUsedSize) / 1048576, 8, " MB");
  await evaluate('document.querySelector(".result-card").scrollIntoView({block:"center", behavior:"instant"})');
  await until('document.querySelector(".result-card .sprite-fallback, .result-card .pokemon-monogram")?.textContent === "#1234"');
  assert.ok(await evaluate('document.querySelectorAll(".result-card img.pokemon-image, .result-card .pokemon-monogram, .result-card .sprite-fallback").length') >= resultCount, "every result has an image or fallback");
  assert.ok(await evaluate('[...document.querySelectorAll(".result-card")].slice(0,50).some(c => c.querySelector("img")?.src.includes("PokeMiners") && c.querySelector("img").src.includes(".fALOLA"))'), "form results use the form icon");
  for (const width of [320, 375, 768, 1280]) { await viewport(width); await noOverflow(`search ${width}`); }
  assert.deepEqual(await evaluate("window.__csp"), [], "no CSP violations on the search page");
  await evaluate("globalThis.__advance = 0");

  console.log("Events page");
  await viewport(390);
  await send("Storage.clearDataForOrigin", { origin: ORIGIN, storageTypes: "local_storage" });
  feedRequests = 0;
  const loadStart = Date.now();
  await open("/events.html");
  await until('document.querySelector("#events-badge").textContent.includes("events")');
  budget("events: navigation → calendar rendered", Date.now() - loadStart, 2500);
  assert.equal(feedRequests, 5, "five feeds, one request each");
  const counts = await evaluate(`({ cards: document.querySelectorAll(".event-card").length, featured: !document.querySelector("#featured").hidden, raids: document.querySelectorAll(".boss").length, eggs: document.querySelectorAll("#eggs-list .mon").length, research: document.querySelectorAll(".research-task").length, rocket: document.querySelectorAll(".rocket-card").length })`);
  assert.equal(counts.cards, fixture.events.length, "every event appears exactly once in the lists");
  assert.ok(counts.featured, "a featured event is shown");
  assert.equal(counts.raids, fixture.raids.length);
  assert.equal(counts.eggs, fixture.eggs.length);
  assert.equal(counts.research, fixture.research.filter(r => r.rewards?.length).length);
  assert.equal(counts.rocket, fixture.rocket.length);
  assert.match(await evaluate('document.querySelector("#featured").textContent'), /Community Day[\s\S]*Live · ends in 2h 30m/);
  assert.equal(await evaluate('document.querySelectorAll("#featured .mon-big").length'), fixture.events.find(e => e.eventType === "community-day").extraData.communityday.spawns.length);
  assert.ok(await evaluate('[...document.querySelectorAll(".mon")].every(m => m.querySelector(".mon-name")?.textContent.trim() && m.querySelector("img, svg, .sprite-fallback"))'), "every Pokémon shows an image next to its name");
  assert.equal(await evaluate('document.querySelectorAll("#raids .tier-heading .egg-icon").length'), normalizeRaids(fixture.raids).length, "each raid tier has its egg artwork");
  assert.equal(await evaluate('document.querySelectorAll("#eggs .tier-heading .egg-icon").length'), normalizeEggs(fixture.eggs).length, "each egg distance has its egg artwork");
  assert.ok(await evaluate('document.querySelector("#now-list .tier-egg svg[aria-label]") !== null'), "raid events show their tier egg");
  report["events: long tasks during load"] = await longTasks();
  budget("events: longest task during load", Math.max(0, ...report["events: long tasks during load"]), 120);
  for (const width of [320, 360, 390, 430, 768, 1024, 1280]) { await viewport(width); await noOverflow(`events ${width}`); }
  await viewport(390);

  const filterTime = await timed('document.querySelector(\'[data-type="raid-battles"]\').click()');
  budget("events: type filter → painted", filterTime, 100);
  assert.ok(await evaluate('[...document.querySelectorAll(".event-card .type-pill")].every(p => /Raid Battles/i.test(p.textContent))'));
  await evaluate('document.querySelector(\'[data-type="all"]\').click()');
  await evaluate('{ const s = document.querySelector("#event-search"); s.value = "gengar"; s.dispatchEvent(new Event("input")); }');
  await until('document.querySelectorAll(".event-card").length === 1');
  assert.match(await evaluate('document.querySelector(".event-card").textContent'), /Mega Gengar/);
  await evaluate('{ const s = document.querySelector("#event-search"); s.value = ""; s.dispatchEvent(new Event("input")); }');
  await until(`document.querySelectorAll(".event-card").length === ${fixture.events.length}`);

  for (const [left, tone, color] of [[299000, "warning", "rgb(255, 220, 99)"], [59000, "critical", "rgb(255, 129, 138)"]]) {
    await evaluate(`globalThis.__advance = (globalThis.__advance || 0) + Number(document.querySelector("#featured .countdown-value").dataset.deadline) - Date.now() - ${left}`);
    await until(`document.querySelector("#featured .countdown-value").dataset.tone === "${tone}"`);
    assert.equal(await evaluate('getComputedStyle(document.querySelector("#featured .countdown-value")).color'), color);
  }
  // Crossing 5 PM: Community Day leaves "live here" but stays live in western time zones.
  await evaluate("globalThis.__advance = 3 * 3600000; document.dispatchEvent(new Event('visibilitychange'))");
  await until('/Live in other time zones/.test(document.querySelector("#featured .event-status").textContent)');
  assert.equal(await evaluate('document.querySelectorAll(".event-card").length'), fixture.events.length, "no event lost while moving between sections");
  await evaluate("globalThis.__advance = 0");

  // Reload: served from the browser cache without new requests.
  feedRequests = 0;
  await open("/events.html");
  await until('document.querySelector("#events-badge").textContent.includes("events")');
  assert.equal(feedRequests, 0, "fresh cached calendar is reused on reload");

  // Partial outage: other sections still render and the problem is reported.
  await send("Storage.clearDataForOrigin", { origin: ORIGIN, storageTypes: "local_storage" });
  feedMode = "partial";
  await open("/events.html");
  await until('!document.querySelector("#events-notice").hidden');
  assert.match(await evaluate('document.querySelector("#events-notice").textContent'), /research/);
  assert.ok(await evaluate('document.querySelectorAll(".event-card").length > 0 && document.querySelectorAll(".boss").length > 0'));
  assert.match(await evaluate('document.querySelector("#research-list").textContent'), /could not load/);

  // Full outage with a saved copy: keep showing it.
  // A reload right after the partial outage fetches the missing section again.
  feedMode = "ok";
  feedRequests = 0;
  await open("/events.html");
  await until('document.querySelectorAll(".research-task").length > 0');
  assert.ok(feedRequests >= 1, "missing section is re-fetched instead of trusting an incomplete cache");
  // Full outage with an expired-but-saved copy (older than 30 minutes): keep showing it.
  await evaluate(`{ const k = "pogo-events-cache-v1"; const c = JSON.parse(localStorage.getItem(k)); c.savedAt -= 31 * 60000; localStorage.setItem(k, JSON.stringify(c)); }`);
  feedMode = "down";
  await open("/events.html");
  await until('/could not load/.test(document.querySelector("#events-notice").textContent)');
  assert.match(await evaluate('document.querySelector("#events-notice").textContent'), /last saved copy/);
  assert.ok(await evaluate('document.querySelectorAll(".event-card").length > 0'), "saved events stay visible offline");
  // Failures back off: the 30-second tick does not hammer the feed host.
  feedRequests = 0;
  await evaluate("document.dispatchEvent(new Event('visibilitychange')); document.dispatchEvent(new Event('visibilitychange'))");
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(feedRequests, 0, "no retry storm after a failure");

  // Hostile data is displayed as text, never executed or linked.
  await send("Storage.clearDataForOrigin", { origin: ORIGIN, storageTypes: "local_storage" });
  feedMode = "hostile";
  await open("/events.html");
  await until('document.querySelector("#events-badge").textContent.includes("events")');
  assert.equal(await evaluate("window.__xss"), undefined);
  assert.equal(await evaluate('document.querySelectorAll(\'img[src="x"], a[href^="javascript"], img[src*="evil.example"]\').length'), 0);
  assert.match(await evaluate('document.querySelector("[data-id=xss]").textContent'), /Hostile event/);
  assert.deepEqual(await evaluate("window.__csp"), [], "no CSP violations on the events page");
  feedMode = "ok";

  assert.deepEqual(errors, [], "no uncaught browser errors");
  await mkdir(new URL("../.test-artifacts/", import.meta.url), { recursive: true });
  await writeFile(new URL("../.test-artifacts/perf-report.json", import.meta.url), JSON.stringify(report, null, 2));
  console.log("PASS: performance budgets, full event coverage, images beside every Pokémon name, filters, live/elsewhere transitions, caching, partial/full outages, hostile data, 11 widths, no CSP violations or uncaught errors");
} finally {
  // Leave no fixture data behind in the browser profile.
  await send("Storage.clearDataForOrigin", { origin: ORIGIN, storageTypes: "local_storage" }).catch(() => {});
  await send("Fetch.disable").catch(() => {});
  ws.close();
}
