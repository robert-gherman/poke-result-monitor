// Standalone Chromium over its native DevTools protocol. No Playwright or embedded browser.
// Start Chromium with --headless=new --remote-debugging-port=9222 and npm run dev first.
import assert from "node:assert/strict";
import { writeFile, mkdir } from "node:fs/promises";

const pages = await (await fetch(`http://127.0.0.1:${process.env.CHROMIUM_DEBUG_PORT || 9222}/json/list`)).json();
const target = pages.find(p => p.type === "page");
assert.ok(target, "Standalone Chromium must have an open page");
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.addEventListener("open", resolve, { once: true }); ws.addEventListener("error", reject, { once: true }); });
let id = 0;
const pending = new Map();
const errors = [];
let mode = "many";
let searchCount = 0;
let searchHeaders = [];
let revealCount = 0;
let lastPayload;
let delayedRequest;
let revealMode = "success";
let delayedReveal;
let accountMode = "free";
let accountCount = 0;
let lastAuthorization;
let profile;
let favoriteList = { revision: 0, presets: [] };
const favoriteSession = crypto.randomUUID();
const results = Array.from({ length: 23 }, (_, i) => ({ timezone: i === 0 ? "UTC" : "Pacific/Honolulu", encounter_id: `fixture-${i}`, pokemon_id: 147, pokemon_name: i === 0 ? "Dratini with a particularly long form name" : "Dratini", cp: 745, level: 30, iv_percent: 100, raw_iv: "15/15/15", gender: "Female", size: "XXL", location: "Bucharest, Romania · a long location that should wrap on narrow phones", shiny: true, weather_boosted: true, despawn_at: new Date(Date.now() + 1200000).toISOString(), reveal_code: `fixture-${i}` }));

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const requestId = ++id;
    const timer = setTimeout(() => { pending.delete(requestId); reject(new Error(`CDP timeout: ${method}`)); }, 15000);
    pending.set(requestId, { resolve, reject, timer });
    ws.send(JSON.stringify({ id: requestId, method, params }));
  });
}
const fulfill = (requestId, body, responseCode = 200, headers = []) => send("Fetch.fulfillRequest", { requestId, responseCode, responseHeaders: [{ name: "Content-Type", value: "application/json" }, ...headers], body: Buffer.from(JSON.stringify(body)).toString("base64") });
ws.addEventListener("message", async event => {
  const data = JSON.parse(event.data);
  if (data.id) {
    const promise = pending.get(data.id);
    if (!promise) return;
    clearTimeout(promise.timer); pending.delete(data.id);
    data.error ? promise.reject(new Error(data.error.message)) : promise.resolve(data.result);
  } else if (data.method === "Runtime.exceptionThrown") errors.push(data.params.exceptionDetails.text);
  else if (data.method === "Fetch.requestPaused") {
    try {
      const { requestId, request } = data.params;
      if (new URL(request.url).pathname.endsWith("/config.js")) {
        await send("Fetch.fulfillRequest", { requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "text/javascript" }], body: Buffer.from('window.POGO_CONFIG={apiEndpoint:"http://127.0.0.1:4173/api/bridge"};').toString("base64") });
        return;
      }
      const route = new URL(request.url).searchParams.get("route");
      lastAuthorization = Object.entries(request.headers).find(([name]) => name.toLowerCase() === "authorization")?.[1];
      if (route === "profile/favorites") {
        const input = JSON.parse(request.postData);
        assert.equal(input.session, favoriteSession);
        assert.equal(lastAuthorization, undefined);
        if (!input.presets) await fulfill(requestId, favoriteList);
        else if (input.revision !== favoriteList.revision) await fulfill(requestId, {}, 409);
        else {
          favoriteList = { revision: input.revision + 1, presets: input.presets };
          await fulfill(requestId, { revision: favoriteList.revision });
        }
        return;
      }
      if (route === "profile/save" || route === "profile/login") {
        const input = JSON.parse(request.postData);
        if (route === "profile/save") {
          assert.equal(lastAuthorization, "Bearer fixture-profile-token");
          profile = { ...input, expiresAt: Date.now() + 30 * 86400000 };
          await fulfill(requestId, { expiresAt: profile.expiresAt, favoriteSession });
        } else if (profile?.name === input.name && profile.proof === input.proof) {
          await fulfill(requestId, { ...profile.envelope, expiresAt: profile.expiresAt, favoriteSession });
        } else await fulfill(requestId, {}, 401);
        return;
      }
      if (route === "account") {
        accountCount++;
        if (accountMode === "invalid") await fulfill(requestId, { error: "Provider request failed" }, 401);
        else await fulfill(requestId, { authenticated: true, tier: "free" });
        return;
      }
      if (route === "search") {
        searchCount++;
        lastPayload = JSON.parse(request.postData);
        if (mode === "delay") { delayedRequest = requestId; return; }
        if (mode === "error") { await fulfill(requestId, { error: "Provider failed" }, 502); return; }
        if (mode === "malformed") { await fulfill(requestId, { results: [null] }); return; }
        await fulfill(requestId, { results: mode === "zero" ? [] : mode === "one" ? results.slice(0, 1) : results, cap: 10, total_matches: 0 }, 200, searchHeaders);
      } else if (route?.startsWith("reveal/")) {
        revealCount++;
        if (revealMode === "limit") { await fulfill(requestId, { error_code: "provider_rate_limited", retry_after: 8 }, 429); return; }
        if (revealMode === "auth") { await fulfill(requestId, { error: "Provider request failed" }, 401); return; }
        if (revealMode === "delay") { delayedReveal = requestId; return; }
        await fulfill(requestId, { coords: "44.4268, 26.1025" });
      } else await send("Fetch.continueRequest", { requestId });
    } catch (error) { errors.push(error.message); }
  }
});

async function evaluate(expression, userGesture = false) {
  const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
}
const advanceTime = ms => evaluate(`globalThis.fixtureOriginalNow ||= Date.now; globalThis.fixtureClockOffset=(globalThis.fixtureClockOffset||0)+${ms}; Date.now=()=>globalThis.fixtureOriginalNow()+globalThis.fixtureClockOffset`);
async function until(expression) {
  const deadline = Date.now() + 10000;
  do { if (await evaluate(expression)) return; await new Promise(resolve => setTimeout(resolve, 50)); } while (Date.now() < deadline);
  throw new Error(`Timed out: ${expression}`);
}
const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`, true);
const ready = () => until('location.origin === "http://127.0.0.1:4173" && document.readyState === "complete" && !document.documentElement.dataset.reloading && window.POGO_CONFIG && !document.querySelector("#pokemon-search").disabled');
async function reload() {
  await evaluate('document.documentElement.dataset.reloading="true"');
  await send("Page.reload");
  await ready();
}
async function key(key) {
  const windowsVirtualKeyCode = { ArrowDown: 40, ArrowUp: 38, Enter: 13, Escape: 27 }[key];
  await send("Input.dispatchKeyEvent", { type: "keyDown", key, windowsVirtualKeyCode });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key, windowsVirtualKeyCode });
}
async function typePokemon(text) {
  await evaluate('document.querySelector("#pokemon-search").scrollIntoView({block:"center"});document.querySelector("#pokemon-search").focus();document.querySelector("#pokemon-search").value="";document.querySelector("#pokemon-search").dispatchEvent(new Event("input"))');
  await send("Input.insertText", { text });
}
async function tap(selector) {
  const point = await evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
  await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}
async function savePreset(name) {
  await click("#save-pokemon-preset");
  await evaluate(`document.querySelector('#pokemon-preset-name').value=${JSON.stringify(name)};document.querySelector('#pokemon-preset-name').dispatchEvent(new Event('input'))`);
  await click("#confirm-pokemon-preset");
}
async function viewport(width, height = 844, mobile = width < 600) {
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
  await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
}
async function noOverflow(label) {
  const layout = await evaluate(`({width:innerWidth,scroll:document.documentElement.scrollWidth,offenders:[...document.querySelectorAll('input,select,button,.range-inputs,.size-options')].filter(e=>e.getBoundingClientRect().width && !e.closest('dialog:not([open])') && (e.getBoundingClientRect().right>innerWidth+1 || e.getBoundingClientRect().left < -1)).map(e=>e.id||e.className)})`);
  assert.ok(layout.scroll <= layout.width + 1, `${label}: horizontal overflow ${JSON.stringify(layout)}`);
  assert.equal(layout.offenders.length, 0, `${label}: clipped controls ${JSON.stringify(layout)}`);
}
async function screenshot(name) {
  await mkdir(new URL("../.test-artifacts/", import.meta.url), { recursive: true });
  const capture = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
  await writeFile(new URL(`../.test-artifacts/${name}.png`, import.meta.url), Buffer.from(capture.data, "base64"));
}

try {
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Fetch.enable", { patterns: [{ urlPattern: "*api/bridge*", requestStage: "Request" }, { urlPattern: "*/config.js", requestStage: "Request" }] });
  await send("Browser.grantPermissions", { origin: "http://127.0.0.1:4173", permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });
  await send("Storage.clearDataForOrigin", { origin: "http://127.0.0.1:4173", storageTypes: "local_storage" });
  await evaluate('document.documentElement.dataset.reloading="true"');
  await send("Page.navigate", { url: "http://127.0.0.1:4173/" });
  await ready();
  await send("Page.bringToFront");
  for (const width of [320, 360, 375, 390, 430, 520, 768, 850, 1024, 1280]) {
    await viewport(width);
    await noOverflow(`initial ${width}`);
  }
  console.log("PASS: initial layout at 10 widths, 320–1280px");
  await viewport(390);
  await send("Emulation.setTouchEmulationEnabled", { enabled: true });
  await typePokemon("");
  for (const letter of "dratini") {
    await send("Input.insertText", { text: letter });
    assert.match(await evaluate('document.querySelector("#pokemon-suggestions").textContent'), /Dratini/);
    assert.equal(await evaluate('document.querySelector("#pokemon-search").getAttribute("aria-expanded")'), "true");
  }
  for (const width of [320, 390, 430, 768, 1280]) { await viewport(width); await noOverflow(`autocomplete ${width}`); }
  await viewport(390);
  await key("ArrowDown");
  assert.equal(await evaluate('document.querySelector("#pokemon-search").getAttribute("aria-activedescendant")'), "pokemon-suggestion-0");
  await key("Enter");
  assert.equal(await evaluate('document.querySelectorAll(".pokemon-chip").length'), 1);
  await typePokemon("pika");
  await tap("#pokemon-suggestion-0");
  assert.equal(await evaluate('document.querySelectorAll(".pokemon-chip").length'), 2);
  await typePokemon("raichu alola");
  await key("ArrowUp");
  await key("Enter");
  assert.equal(await evaluate('document.querySelectorAll(".pokemon-chip").length'), 3);
  await typePokemon("no-such-pokemon");
  assert.match(await evaluate('document.querySelector("#pokemon-suggestions").textContent'), /No more matches/);
  await key("Escape");
  assert.equal(await evaluate('document.querySelector("#pokemon-suggestions").hidden'), true);
  assert.equal(searchCount, 0, "Typing, selecting and Enter must not send a spawn search");
  console.log("PASS: per-letter suggestions, touch selection, keyboard selection, empty matches and multiple species/forms use no API requests");
  await evaluate('document.querySelector("#pokemon-mode").value="exclude";document.querySelector("#pokemon-mode").dispatchEvent(new Event("change"))');
  await click("#forms-picker");
  await evaluate('document.querySelector("#picker-search").value="Alola";document.querySelector("#picker-search").dispatchEvent(new Event("input"))');
  await click(".picker-option input");
  await click("#picker-dialog [data-close]");
  await evaluate('document.querySelector("#form-mode").value="exclude";document.querySelector("#form-mode").dispatchEvent(new Event("change"))');
  await evaluate('document.querySelector("[name=cp_min]").value="222";document.querySelector("[name=level_min]").value="30";document.querySelector("#location").value="Tokyo";document.querySelector("#weather").value="boosted";document.querySelector("[name=shiny_only]").checked=true;document.querySelector("#sort").value="CP";document.querySelector("[name=sizes][value=XXL]").checked=true');
  const presetName = "My favorite Pokémon targets";
  await click("#save-pokemon-preset");
  for (const width of [320, 390, 768]) { await viewport(width); await noOverflow(`preset dialog ${width}`); }
  await viewport(390);
  await evaluate(`document.querySelector('#pokemon-preset-name').value=${JSON.stringify(presetName)};document.querySelector('#pokemon-preset-name').dispatchEvent(new Event('input'))`);
  await click("#confirm-pokemon-preset");
  const presetId = await evaluate('document.querySelector("#pokemon-preset").value');
  assert.ok(presetId);
  await click("button[type=reset]");
  assert.equal(await evaluate('document.querySelectorAll(".pokemon-chip").length'), 0);
  assert.equal(await evaluate('document.querySelector("#pokemon-preset").options.length'), 2, "Reset keeps saved presets");
  await reload();
  await evaluate(`document.querySelector('[name=cp_min]').value='111';document.querySelector('#pokemon-preset').value=${JSON.stringify(presetId)};document.querySelector('#pokemon-preset').dispatchEvent(new Event('change'))`);
  await click("#load-pokemon-preset");
  assert.equal(await evaluate('document.querySelectorAll(".pokemon-chip").length'), 3);
  assert.equal(await evaluate('document.querySelector("#pokemon-mode").value'), "exclude");
  assert.equal(await evaluate('document.querySelector("[name=cp_min]").value'), "222");
  assert.equal(await evaluate('document.querySelector("#location").value'), "Tokyo");
  assert.equal(await evaluate('document.querySelector("#weather").value'), "boosted");
  assert.equal(await evaluate('document.querySelector("[name=level_min]").value'), "30");
  assert.equal(await evaluate('document.querySelector("[name=shiny_only]").checked'), true);
  assert.equal(await evaluate('document.querySelector("[name=sizes][value=XXL]").checked'), true);
  assert.equal(await evaluate('document.querySelector("#sort").value'), "CP");
  assert.equal(await evaluate('document.querySelector("#form-mode").value'), "exclude");
  assert.match(await evaluate('document.querySelector("#forms-summary").textContent'), /Alola/);
  assert.equal(await evaluate('document.querySelector("#pokemon-preset").value'), presetId);
  assert.equal(searchCount, 0, "Loading a preset must not search automatically");
  await click("#search-button");
  await until('!document.querySelector("#search-button").disabled && document.querySelectorAll(".result-card").length===23');
  assert.deepEqual(lastPayload.blacklist_pokemon_ids, [25, 147]);
  assert.equal(lastPayload.blacklist_species_forms[0].pokemon_id, 26);
  assert.equal(lastPayload.blacklist_species_forms[0].form_id, 50);
  assert.deepEqual(lastPayload.pokemon_ids, []);
  assert.equal(lastPayload.cp_min, 222);
  assert.equal(lastPayload.location, "Tokyo");
  assert.equal(lastPayload.boosted, true);
  assert.deepEqual(lastPayload.sizes, ["XXL"]);
  assert.deepEqual(lastPayload.blacklist_forms, ["Alola"]);
  console.log("PASS: full search survives reload and restores Pokémon/form exclusions, CP, level, city, weather, sizes, shiny and sorting without an automatic search");
  await click('[aria-label="Remove Pikachu"]');
  await click("#save-pokemon-preset");
  await evaluate(`document.querySelector('#pokemon-preset-name').value=${JSON.stringify(presetName)};document.querySelector('#pokemon-preset-name').dispatchEvent(new Event('input'))`);
  assert.equal(await evaluate('document.querySelector("#confirm-pokemon-preset").textContent'), "Update favorite");
  await click("#confirm-pokemon-preset");
  const savedPresets = await evaluate('localStorage.getItem("pogo-pokemon-presets-v1")');
  assert.equal(JSON.parse(savedPresets).presets.length, 1);
  assert.equal(JSON.parse(savedPresets).presets[0].keys.length, 2);
  await typePokemon("pika");
  await mkdir(new URL("../.test-artifacts/", import.meta.url), { recursive: true });
  const suggestionsImage = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await writeFile(new URL("../.test-artifacts/pokemon-lists-mobile.png", import.meta.url), Buffer.from(suggestionsImage.data, "base64"));
  await key("Escape");
  await click("#save-pokemon-preset");
  await evaluate('globalThis.originalPresetSetItem=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key==="pogo-pokemon-presets-v1")throw new DOMException("Quota exceeded","QuotaExceededError");return globalThis.originalPresetSetItem.call(this,key,value)};document.querySelector("#pokemon-preset-name").value="Quota failure"');
  await click("#confirm-pokemon-preset");
  assert.equal(await evaluate('document.querySelector("#pokemon-preset-dialog").open'), true);
  assert.match(await evaluate('document.querySelector("#pokemon-preset-error").textContent'), /Could not save/);
  assert.equal(await evaluate('localStorage.getItem("pogo-pokemon-presets-v1")'), savedPresets);
  assert.equal(await evaluate('document.querySelectorAll(".pokemon-chip").length'), 2);
  await evaluate('Storage.prototype.setItem=globalThis.originalPresetSetItem;delete globalThis.originalPresetSetItem;document.querySelector("#pokemon-preset-dialog").close();localStorage.setItem("pogo-pokemon-presets-v1","invalid saved data")');
  await reload();
  assert.match(await evaluate('document.querySelector("#pokemon-preset-message").textContent'), /could not be read/);
  assert.equal(await evaluate('localStorage.getItem("pogo-pokemon-presets-v1")'), "invalid saved data");
  assert.equal(await evaluate('document.querySelector("#pokemon-search").disabled'), false);
  await evaluate(`localStorage.setItem('pogo-pokemon-presets-v1',${JSON.stringify(savedPresets)})`);
  await reload();
  await evaluate(`document.querySelector('#pokemon-preset').value=${JSON.stringify(presetId)};document.querySelector('#pokemon-preset').dispatchEvent(new Event('change'))`);
  await click("#load-pokemon-preset");
  await click("#delete-pokemon-preset");
  assert.equal(await evaluate('document.querySelectorAll(".pokemon-chip").length'), 2);
  assert.deepEqual(JSON.parse(await evaluate('localStorage.getItem("pogo-pokemon-presets-v1")')).presets, []);
  console.log("PASS: removing a Pokémon, updating/deleting a preset, quota failure and corrupt storage preserve the correct saved/current data");
  const blockedStorageScript = await send("Page.addScriptToEvaluateOnNewDocument", { source: 'Storage.prototype.getItem=function(){throw new DOMException("Storage blocked","SecurityError")}' });
  await reload();
  assert.match(await evaluate('document.querySelector("#pokemon-preset-message").textContent'), /storage is blocked/);
  assert.equal(await evaluate('document.querySelector("#connection-notice").hidden'), true);
  await typePokemon("dratini");
  await key("Enter");
  await click("#search-button");
  await until('!document.querySelector("#search-button").disabled && document.querySelectorAll(".result-card").length===23');
  assert.deepEqual(lastPayload.pokemon_ids, [147]);
  await send("Page.removeScriptToEvaluateOnNewDocument", { identifier: blockedStorageScript.identifier });
  console.log("PASS: blocked browser storage disables saved presets while Pokémon selection and the configured search service still work");
  await reload();
  await click("#pokemon-picker");
  await evaluate("document.querySelector('#picker-search').value='Dratini';document.querySelector('#picker-search').dispatchEvent(new Event('input'))");
  await click(".picker-option input");
  assert.match(await evaluate("document.querySelector('#selection-count').textContent"), /1 selected/);
  await noOverflow("390px species picker");
  await click("#picker-dialog [data-close]");
  await evaluate("document.querySelector('[name=iv_percent_min]').value='100'");
  await click("#search-button");
  await until("document.querySelectorAll('.result-card').length===23");
  assert.equal(lastPayload.iv_percent_min, 100);
  assert.deepEqual(lastPayload.pokemon_ids, [147]);
  assert.match(await evaluate("document.querySelector('#search-message').textContent"), /all 23 results/);
  assert.doesNotMatch(await evaluate("document.querySelector('#search-message').textContent"), /10|limit|account/);
  for (const width of [320, 360, 375, 390, 430, 520, 768, 850, 1024, 1280]) { await viewport(width); await noOverflow(`23 results ${width}`); }
  assert.ok(await evaluate('parseFloat(getComputedStyle(document.querySelector(".countdown-value")).fontSize) >= 22'));
  const beforeToggle = searchCount;
  await evaluate('globalThis.realClock=Date.now;Date.now=()=>Date.parse("2026-12-12T14:00:00Z")');
  await click("#community-day");
  await until('document.querySelector(".local-clock").textContent === "Local time 14:00"');
  assert.equal(await evaluate('document.querySelectorAll(".result-card:not([hidden])").length'), 1);
  await evaluate('Date.now=()=>Date.parse("2026-12-12T17:00:00Z")');
  await until('!document.querySelector("#community-empty").hidden');
  await click("#community-day");
  await evaluate('Date.now=globalThis.realClock');
  await until('!document.querySelector(".find-button").disabled');
  assert.equal(await evaluate('document.querySelectorAll(".result-card:not([hidden])").length'), 23);
  assert.equal(searchCount, beforeToggle, "Event toggle and time transitions must not re-search");
  console.log("PASS: all 23 results rendered despite cap 10 / total_matches 0, at all 10 widths");
  await viewport(390);
  await evaluate("document.querySelector('.find-button').scrollIntoView({block:'center'})");
  await click(".find-button");
  await until("document.querySelector('.revealed-coords').textContent==='44.4268, 26.1025'");
  await until("document.querySelector('#toast').textContent.includes('Coordinates copied')");
  const clipboard = await evaluate("navigator.clipboard.readText()", true);
  assert.equal(clipboard, "44.4268, 26.1025");
  await click(".find-button");
  assert.equal(revealCount, 1);
  console.log("PASS: Find copies to the real Chromium clipboard; copy again does not re-reveal");
  assert.equal(await evaluate('document.querySelector(".find-button").classList.contains("used")'), true);
  assert.equal(await evaluate('document.querySelector(".result-card:nth-child(2) .find-button").classList.contains("used")'), false);
  const beforeCachedSearch = searchCount;
  const originalMeta = await evaluate('document.querySelector("#results-meta").textContent');
  await evaluate('globalThis.fixtureCopies=0;globalThis.fixtureWrite=navigator.clipboard.writeText.bind(navigator.clipboard);navigator.clipboard.writeText=async text=>{globalThis.fixtureCopies++;return globalThis.fixtureWrite(text)}');
  await click("#search-button");
  await until('!document.querySelector("#search-button").disabled');
  assert.equal(searchCount, beforeCachedSearch);
  assert.equal(await evaluate('document.querySelector("#results-meta").textContent'), `${originalMeta} · cached`);
  assert.equal(await evaluate('document.querySelector(".find-button").textContent'), "Copy again");
  assert.equal(await evaluate('globalThis.fixtureCopies'), 0, "Search must not automatically copy cached coordinates");
  await advanceTime(15001);
  results[0].reveal_code = "replacement-code";
  await click("#search-button");
  await until('!document.querySelector("#search-button").disabled');
  assert.equal(searchCount, beforeCachedSearch + 1);
  await click(".find-button");
  assert.equal(revealCount, 1, "A changed reveal code for the same encounter reuses coordinates");
  assert.equal(await evaluate('globalThis.fixtureCopies'), 1);
  console.log("PASS: identical searches stay local for 15s without changing fetched time or copying; expired searches fetch again and reuse encounter coordinates across code changes");
  revealMode = "limit";
  await click(".result-card:nth-child(2) .find-button");
  await until('!document.querySelector("#provider-notice").hidden');
  assert.equal(revealCount, 2);
  assert.match(await evaluate('document.querySelector("#provider-guidance").textContent'), /Guest.*Cloudflare.*account/);
  assert.equal(await evaluate('document.querySelectorAll(".find-button:disabled").length'), 22);
  await click(".result-card:nth-child(3) .find-button");
  await click(".find-button");
  assert.equal(revealCount, 2, "Cooldown blocks other results but copying revealed coordinates remains local");
  for (const width of [320, 390, 768, 1280]) { await viewport(width); await noOverflow(`provider limit ${width}`); }
  await viewport(320);
  await evaluate('document.querySelector("#provider-notice").scrollIntoView({block:"start"})');
  await screenshot("provider-limit-mobile");
  await click("#search-button");
  await until('!document.querySelector("#search-button").disabled');
  assert.equal(await evaluate('document.querySelectorAll(".find-button:disabled").length'), 22, "A new search retains cooldown and cached coordinates");
  await until('!document.querySelector(".result-card:nth-child(2) .find-button").disabled');
  assert.equal(revealCount, 2, "Cooldown expiry must not retry automatically");
  revealMode = "delay";
  await click(".result-card:nth-child(2) .find-button");
  await until('document.querySelector(".result-card:nth-child(2) .find-button").textContent === "Finding…"');
  assert.equal(await evaluate('document.querySelectorAll(".find-button:disabled").length'), 22);
  await click(".result-card:nth-child(2) .find-button");
  assert.equal(revealCount, 3);
  await fulfill(delayedReveal, { coords: "44.4268, 26.1025" });
  await until('document.querySelector(".result-card:nth-child(2) .find-button").textContent === "Copy again"');
  assert.equal(await evaluate('document.querySelector("#provider-notice").hidden'), true);
  revealMode = "success";
  console.log("PASS: one shared cooldown survives a new search, preserves local copies, never auto-retries, and prevents simultaneous reveals");
  await click("#connection-button");
  await click(".account-help summary");
  for (const width of [320, 390, 768]) { await viewport(width); await noOverflow(`account connection ${width}`); }
  await viewport(320);
  await screenshot("provider-account-mobile");
  await evaluate('document.querySelector("#api-token").value="invalid-fixture-token"');
  accountMode = "invalid";
  await click("#save-connection");
  await until('document.querySelector("#connection-error").textContent.includes("rejected")');
  assert.equal(await evaluate('document.querySelector("#connection-dialog").open'), true);
  assert.equal(await evaluate('document.querySelectorAll(".result-card").length'), 23);
  accountMode = "free";
  await evaluate('document.querySelector("#api-token").value="Bearer fixture-own-token"');
  await click("#save-connection");
  await until('!document.querySelector("#connection-dialog").open');
  assert.equal(lastAuthorization, "Bearer fixture-own-token");
  assert.equal(await evaluate('document.querySelector("#api-token").value'), "");
  assert.equal(await evaluate('JSON.parse(localStorage.getItem("pogo-provider-connection-v1")).token'), "fixture-own-token");
  assert.equal(await evaluate('JSON.stringify(sessionStorage).includes("fixture-own-token")'), false);
  assert.equal(await evaluate('document.querySelectorAll(".result-card").length'), 0, "New account requires a fresh search");
  const beforeRestoringAccount = accountCount;
  const beforeRestoringSearch = searchCount;
  await reload();
  assert.equal(accountCount, beforeRestoringAccount, "Restoring a token must not make an account request");
  assert.equal(searchCount, beforeRestoringSearch, "Restoring a token must not automatically search");
  await click("#connection-button");
  assert.equal(await evaluate('document.querySelector("#api-token").value'), "fixture-own-token");
  assert.match(await evaluate('document.querySelector("#provider-account-state").textContent'), /Saved provider token restored/);
  await click("#connection-dialog [data-close]");
  await click("#search-button");
  await until('document.querySelectorAll(".result-card").length===23');
  assert.equal(lastAuthorization, "Bearer fixture-own-token");
  await click(".find-button");
  await until('document.querySelector(".find-button").textContent === "Copy again"');
  assert.equal(lastAuthorization, "Bearer fixture-own-token");
  const beforeRestoredCopy = revealCount;
  await reload();
  await click("#search-button");
  await until('!document.querySelector("#search-button").disabled && document.querySelectorAll(".result-card").length===23');
  assert.equal(await evaluate('document.querySelector(".find-button").textContent'), "Copy again");
  assert.match(await evaluate('document.querySelector(".find-button").getAttribute("aria-label")'), /^Copy coordinates/);
  assert.equal(await evaluate('document.querySelector(".result-card:nth-child(2) .find-button").textContent'), "⌖ Find", "Another spawn of the same species must not inherit coordinates");
  await click(".find-button");
  assert.equal(revealCount, beforeRestoredCopy, "Revisiting and copying must not reveal the same encounter again");
  assert.doesNotMatch(await evaluate('localStorage.getItem("pogo-revealed-coordinates-v1")'), /fixture-own-token|reveal_code/);
  console.log("PASS: remembered coordinates return as Copy again after reload and search, without another reveal; another spawn stays separate");
  revealMode = "auth";
  await click(".result-card:nth-child(2) .find-button");
  await until('document.querySelector("#provider-status").textContent === "Provider access rejected"');
  assert.equal(await evaluate('document.querySelectorAll(".find-button:disabled").length'), 22);
  await click("#provider-connect");
  assert.match(await evaluate('document.querySelector("#provider-account-state").textContent'), /needs verification/);
  await click("#save-connection");
  await until('!document.querySelector("#connection-dialog").open');
  assert.equal(await evaluate('document.querySelectorAll(".result-card").length'), 0);
  revealMode = "success";
  await click("#search-button");
  await until('document.querySelectorAll(".result-card").length===23');
  await click(".find-button");
  await until('document.querySelector(".find-button").textContent === "Copy again"');
  console.log("PASS: verified tokens persist across reload without extra requests, reach search/reveal, and recover from rejected access with fresh results");
  revealMode = "delay";
  delayedReveal = null;
  await click(".result-card:nth-child(2) .find-button");
  await until('document.querySelector(".result-card:nth-child(2) .find-button").textContent === "Finding…"');
  assert.ok(delayedReveal);
  await click("#connection-button");
  await evaluate('document.querySelector("#api-token").value="fixture-next-token"');
  await click("#save-connection");
  await until('!document.querySelector("#connection-dialog").open');
  try { await fulfill(delayedReveal, { coords: "1, 2" }); } catch { /* The cancelled interception may already have been removed by Chromium. */ }
  assert.equal(await evaluate('document.querySelectorAll(".revealed-coords").length'), 0);
  assert.match(await evaluate('document.querySelector("#toast").textContent'), /account verified/);
  revealMode = "success";
  await click("#search-button");
  await until('document.querySelectorAll(".result-card").length===23');
  assert.equal(lastAuthorization, "Bearer fixture-next-token");
  await click(".find-button");
  await until('document.querySelector(".find-button").textContent === "Copy again"');
  console.log("PASS: changing accounts cancels an outstanding reveal; its late response cannot display or copy old-account coordinates");
  await evaluate("navigator.clipboard.writeText=async()=>{throw new Error('Permission denied')} ");
  await click(".find-button");
  await until("document.querySelector('#copy-dialog').open");
  assert.equal(await evaluate("document.querySelector('#manual-coords').value"), "44.4268, 26.1025");
  await noOverflow("390px manual clipboard fallback");
  await click("#copy-dialog [data-close]");
  console.log("PASS: denied clipboard permission shows manual coordinates");
  mode = "error";
  await advanceTime(15001);
  await click("#search-button");
  await until("document.querySelector('#search-message').classList.contains('error')");
  assert.equal(await evaluate("document.querySelectorAll('.result-card').length"), 23);
  console.log("PASS: failed search keeps previous results and shows a settled error");
  await click("[data-location=coords]");
  await click("[data-stats=pvp]");
  for (const width of [320, 390, 768, 1280]) { await viewport(width); await noOverflow(`PvP/coordinates ${width}`); }
  mode = "one";
  await evaluate("document.querySelector('#center_lat').value='0';document.querySelector('#center_lng').value='0';document.querySelector('#radius_km').value='10';document.querySelector('#pvp_top_rank').value='1'");
  await click("#search-button");
  await until("document.querySelectorAll('.result-card').length===1");
  assert.equal(lastPayload.pvp_mode, true);
  assert.equal(lastPayload.iv_percent_min, null);
  assert.equal(lastPayload.center_lat, 0);
  console.log("PASS: PvP and coordinates include zero latitude, omit inactive stats, and remain responsive");
  mode = "zero";
  await advanceTime(15001);
  await click("#search-button");
  await until("document.querySelector('#result-count').textContent==='0'");
  assert.match(await evaluate("document.querySelector('#results').textContent"), /No spawns/);
  mode = "delay";
  await advanceTime(5001);
  await click("#search-button");
  while (!delayedRequest) await new Promise(resolve => setTimeout(resolve, 20));
  await click("button[type=reset]");
  try { await fulfill(delayedRequest, { results }); } catch { /* An aborted Chromium interception may already be gone. */ }
  await evaluate("new Promise(resolve=>setTimeout(resolve,100))");
  assert.equal(await evaluate("document.querySelectorAll('.result-card').length"), 0);
  assert.equal(await evaluate("document.querySelector('#search-button').disabled"), false);
  console.log("PASS: zero results are explicit; reset cancels a pending search and prevents stale replacement");
  mode = "many";
  await click("#search-button");
  await until("document.querySelectorAll('.result-card').length===23");
  await mkdir(new URL("../.test-artifacts/", import.meta.url), { recursive: true });
  for (const [width, name] of [[390, "mobile"], [1280, "desktop"]]) {
    await viewport(width);
    await evaluate("scrollTo(0,0)");
    const screenshot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    await writeFile(new URL(`../.test-artifacts/${name}.png`, import.meta.url), Buffer.from(screenshot.data, "base64"));
  }
  for (const failure of ["error", "malformed"]) {
    mode = failure;
    await evaluate(`document.querySelector('[name=cp_min]').value=${JSON.stringify(failure === "error" ? "1" : "2")}`);
    const before = searchCount;
    for (let i = 0; i < 2; i++) {
      await click("#search-button");
      await until('!document.querySelector("#search-button").disabled && document.querySelector("#search-message").classList.contains("error")');
      assert.equal(searchCount, before + i + 1);
      assert.equal(await evaluate('document.querySelectorAll(".result-card").length'), 23);
    }
  }
  mode = "many";
  searchHeaders = [{ name: "X-Pokesearch-Cache", value: "hit" }, { name: "X-Pokesearch-Age-Ms", value: "14000" }, { name: "X-Pokesearch-TTL-Ms", value: "1000" }];
  await evaluate('document.querySelector("[name=cp_min]").value="3"');
  await click("#search-button");
  await until('!document.querySelector("#search-button").disabled');
  const beforeAgedHit = searchCount;
  assert.match(await evaluate('document.querySelector("#results-meta").textContent'), /cached/);
  await click("#search-button");
  assert.equal(searchCount, beforeAgedHit);
  await advanceTime(1001);
  await click("#search-button");
  await until('!document.querySelector("#search-button").disabled');
  assert.equal(searchCount, beforeAgedHit + 1, "Aged bridge data must not start another 15-second browser lifetime");
  searchHeaders = [];
  console.log("PASS: failed/malformed searches are never cached; bridge cache age and remaining lifetime are respected");

  await click("#connection-button");
  await evaluate('document.querySelector("#api-endpoint").value="http://127.0.0.1:4173/api/bridge/"');
  await click("#save-connection");
  await until('!document.querySelector("#connection-dialog").open');
  const beforeEndpointSearch = searchCount;
  await click("#search-button");
  await until('!document.querySelector("#search-button").disabled');
  assert.equal(searchCount, beforeEndpointSearch + 1);
  assert.equal(await evaluate('document.querySelector(".revealed-coords").hidden'), true);
  await click(".find-button");
  await until('document.querySelector("#copy-dialog").open');
  await click("#copy-dialog [data-close]");
  const originalDespawn = results[0].despawn_at;
  results[0].despawn_at = new Date(await evaluate('Date.now()+2000')).toISOString();
  await evaluate('document.querySelector("[name=cp_min]").value="4"');
  await click("#search-button");
  await until('!document.querySelector("#search-button").disabled');
  assert.equal(await evaluate('document.querySelector(".find-button").textContent'), "Copy again");
  results[0].despawn_at = originalDespawn;
  await advanceTime(2001);
  await evaluate('document.querySelector("[name=cp_min]").value="5"');
  await click("#search-button");
  await until('!document.querySelector("#search-button").disabled');
  assert.equal(await evaluate('document.querySelector(".revealed-coords").hidden'), true, "A corrected earlier despawn must permanently shorten the cached coordinate lifetime");
  await click(".find-button");
  await until('document.querySelector("#copy-dialog").open');
  await click("#copy-dialog [data-close]");
  const beforeExpiryReveals = revealCount;
  const millisecondsToDespawn = await evaluate(`Date.parse(${JSON.stringify(results[0].despawn_at)})-Date.now()+1`);
  await advanceTime(millisecondsToDespawn);
  await until('document.querySelector(".find-button").textContent==="Despawned"');
  assert.equal(await evaluate('document.querySelector(".revealed-coords").hidden'), true);
  await click(".find-button");
  assert.equal(revealCount, beforeExpiryReveals);
  console.log("PASS: changing endpoints clears both caches; despawn removes cached coordinates and prevents copying or revealing expired encounters");
  await click("button[type=reset]");
  assert.equal(await evaluate('document.querySelector("#save-pokemon-preset").disabled'), false);
  assert.equal(await evaluate('document.querySelector("#save-pokemon-preset").textContent'), "Save favorite");
  await click("[data-location=coords]");
  await click("[data-stats=pvp]");
  await evaluate('document.querySelector("#center_lat").value="0";document.querySelector("#center_lng").value="0";document.querySelector("#radius_km").value="10";document.querySelector("#sort").value="DISTANCE";document.querySelector("#pvp_league").value="ultra";document.querySelector("#pvp_top_rank").value="1";document.querySelector("#pvp_include_pre_evolutions").value="false"');
  await savePreset("Any Pokémon PvP");
  const anyPresetId = await evaluate('document.querySelector("#pokemon-preset").value');
  assert.ok(anyPresetId);
  const savedAny = JSON.parse(await evaluate('localStorage.getItem("pogo-pokemon-presets-v1")')).presets.find(p => p.id === anyPresetId);
  assert.deepEqual(savedAny.keys, []);
  assert.equal(savedAny.search.pvp, true);
  await reload();
  await evaluate(`document.querySelector('#pokemon-preset').value=${JSON.stringify(anyPresetId)};document.querySelector('#pokemon-preset').dispatchEvent(new Event('change'))`);
  const beforePresetLoad = searchCount;
  await click("#load-pokemon-preset");
  assert.equal(await evaluate('document.querySelector("#coordinate-fields").hidden'), false);
  assert.equal(await evaluate('document.querySelector("#pvp-fields").hidden'), false);
  assert.equal(await evaluate('document.querySelector("#center_lat").value'), "0");
  assert.equal(await evaluate('document.querySelector("#pvp_league").value'), "ultra");
  assert.equal(await evaluate('document.querySelector("#pvp_include_pre_evolutions").value'), "false");
  assert.equal(await evaluate('document.querySelector("#sort").value'), "DISTANCE");
  assert.equal(searchCount, beforePresetLoad);
  for (const width of [320, 390, 768, 1280]) { await viewport(width); await noOverflow(`saved full PvP preset ${width}`); }
  const legacyPreset = { id: "legacy-list", name: "My old list", mode: "exclude", keys: ["p147"] };
  await evaluate(`localStorage.setItem('pogo-pokemon-presets-v1',${JSON.stringify(JSON.stringify({version:1,presets:[legacyPreset]}))})`);
  await reload();
  await evaluate('document.querySelector("[name=cp_min]").value="456";document.querySelector("#pokemon-preset").value="legacy-list";document.querySelector("#pokemon-preset").dispatchEvent(new Event("change"))');
  await click("#load-pokemon-preset");
  assert.equal(await evaluate('document.querySelector("[name=cp_min]").value'), "456");
  assert.equal(await evaluate('document.querySelectorAll(".pokemon-chip").length'), 1);
  assert.equal(await evaluate('document.querySelector("#pokemon-mode").value'), "exclude");
  console.log("PASS: prominent save control works with no Pokémon selected; complete PvP/coordinate presets survive reload; legacy Pokémon-only presets preserve other filters");
  const savedAccount = await evaluate('localStorage.getItem("pogo-provider-connection-v1")');
  assert.equal(JSON.parse(savedAccount).token, "fixture-next-token");
  await click("#connection-button");
  accountMode = "invalid";
  await evaluate('document.querySelector("#api-token").value="invalid-replacement-token"');
  await click("#save-connection");
  await until('document.querySelector("#connection-error").textContent.includes("rejected")');
  assert.equal(await evaluate('localStorage.getItem("pogo-provider-connection-v1")'), savedAccount);
  accountMode = "free";
  await evaluate('globalThis.fixtureSetItem=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key==="pogo-provider-connection-v1")throw new DOMException("Storage full","QuotaExceededError");return globalThis.fixtureSetItem.call(this,key,value)};document.querySelector("#api-token").value="unsaved-replacement-token"');
  await click("#save-connection");
  await until('document.querySelector("#connection-error").textContent.includes("could not be saved")');
  assert.equal(await evaluate('localStorage.getItem("pogo-provider-connection-v1")'), savedAccount);
  await evaluate('Storage.prototype.setItem=globalThis.fixtureSetItem;delete globalThis.fixtureSetItem');
  await click("#connection-dialog [data-close]");
  await click("#connection-button");
  assert.equal(await evaluate('document.querySelector("#api-token").value'), "fixture-next-token", "Failed saving preserves the active account");
  await evaluate('globalThis.fixtureRemoveItem=Storage.prototype.removeItem;Storage.prototype.removeItem=function(key){if(key==="pogo-provider-connection-v1")throw new DOMException("Storage blocked","SecurityError");return globalThis.fixtureRemoveItem.call(this,key)}');
  await click("#clear-connection");
  assert.match(await evaluate('document.querySelector("#connection-error").textContent'), /Could not remove the saved connection/);
  assert.equal(await evaluate('document.querySelector("#connection-dialog").open'), true);
  assert.equal(await evaluate('localStorage.getItem("pogo-provider-connection-v1")'), savedAccount);
  await evaluate('Storage.prototype.removeItem=globalThis.fixtureRemoveItem;delete globalThis.fixtureRemoveItem');
  await click("#clear-connection");
  assert.equal(await evaluate('localStorage.getItem("pogo-provider-connection-v1")'), null);
  await reload();
  await click("#connection-button");
  assert.equal(await evaluate('document.querySelector("#api-token").value'), "");
  assert.match(await evaluate('document.querySelector("#provider-account-state").textContent'), /Guest access/);
  await evaluate('document.querySelector("#api-token").value="fixture-persistent-token"');
  await click("#save-connection");
  await until('!document.querySelector("#connection-dialog").open');
  await click("#connection-button");
  await evaluate('document.querySelector("#api-token").value=""');
  await click("#save-connection");
  await until('!document.querySelector("#connection-dialog").open');
  await reload();
  await click("#connection-button");
  assert.equal(await evaluate('document.querySelector("#api-token").value'), "");
  assert.equal(await evaluate('JSON.parse(localStorage.getItem("pogo-provider-connection-v1")).token'), "");
  await evaluate('document.querySelector("#api-token").value="fixture-persistent-token"');
  await click("#save-connection");
  await until('!document.querySelector("#connection-dialog").open');
  for (const result of results) result.despawn_at = new Date(Date.now() + 1200000).toISOString();
  mode = "many";
  await click("#search-button");
  await until('!document.querySelector("#search-button").disabled && document.querySelectorAll(".result-card").length===23');
  assert.equal(lastAuthorization, "Bearer fixture-persistent-token");
  await evaluate('localStorage.removeItem("pogo-provider-connection-v1");window.dispatchEvent(new StorageEvent("storage",{key:"pogo-provider-connection-v1",newValue:null,storageArea:localStorage}))');
  assert.equal(await evaluate('document.querySelectorAll(".result-card").length'), 0);
  await click("#search-button");
  await until('!document.querySelector("#search-button").disabled && document.querySelectorAll(".result-card").length===23');
  assert.equal(lastAuthorization, undefined, "Disconnecting in another tab removes current authorization and caches");
  await evaluate('globalThis.fixtureCoordinatesSet=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key==="pogo-revealed-coordinates-v1")throw new DOMException("Storage full","QuotaExceededError");return globalThis.fixtureCoordinatesSet.call(this,key,value)}');
  await click(".find-button");
  await until('document.querySelector(".find-button").textContent==="Copy again"');
  assert.match(await evaluate('document.querySelector("#toast").textContent'), /storage is unavailable/);
  const afterUnsavedReveal = revealCount;
  await click(".find-button");
  assert.equal(revealCount, afterUnsavedReveal, "A cache write failure must not spend another reveal in this tab");
  await evaluate('Storage.prototype.setItem=globalThis.fixtureCoordinatesSet;delete globalThis.fixtureCoordinatesSet');
  console.log("PASS: invalid replacement and blocked saving preserve the existing account; failed removal is explicit; Disconnect and guest saving survive reload; cross-tab removal clears authorization/results");
  await click("#account-button");
  await evaluate('document.querySelector("#account-mode").value="save"; document.querySelector("#account-mode").dispatchEvent(new Event("change"))');
  await noOverflow("account signup");
  await evaluate('document.querySelector("#account-name").value="trainer";document.querySelector("#account-password").value="fixture password!";document.querySelector("#account-token").value="fixture-profile-token"');
  await click("#account-submit");
  await until('document.querySelector("#account-button").textContent === "Account"');
  await until('!document.querySelector("#save-pokemon-preset").disabled');
  await evaluate('document.querySelector("[name=cp_min]").value="321";document.querySelector("#community-day").checked=true');
  await savePreset("Account favorite");
  await until('!document.querySelector("#pokemon-preset-dialog").open');
  assert.equal(favoriteList.presets[0].search.values.cp_min, "321");
  assert.equal(favoriteList.presets[0].search.values.community_day, true);
  // Mark both a successful and a rejected Find. A click is not proof of a reveal.
  await evaluate('document.querySelector("#community-day").checked=false');
  await click("#search-button");
  await until('document.querySelectorAll(".result-card").length === 23');
  const fourth = ".result-card:nth-child(4)";
  const fifth = ".result-card:nth-child(5)";
  await click(fourth + " .find-button");
  await until('document.querySelector(".result-card:nth-child(4) .find-button").textContent === "Copy again"');
  revealMode = "auth";
  await click(fifth + " .find-button");
  await until('!document.querySelector(".result-card:nth-child(5) .card-error").hidden');
  revealMode = "success";
  const marked = selector => evaluate(`document.querySelector(${JSON.stringify(selector + " .clicked-badge")})?.textContent === "✓ Clicked"`);
  assert.ok(await marked(fifth));
  await reload();
  assert.equal(await evaluate('document.querySelector("#account-button").textContent'), "Account");
  await click("#search-button");
  await until('document.querySelectorAll(".result-card").length === 23');
  assert.ok(await marked(fourth));
  assert.ok(await marked(fifth));
  await click("#account-button");
  await click("#account-logout");
  assert.equal(await evaluate('localStorage.getItem("pogo-provider-connection-v1")'), null);
  await click("#search-button");
  await until('document.querySelectorAll(".result-card").length === 23');
  assert.equal(await marked(fourth), false, "Guest must not inherit the trainer's history");
  await click("#account-button");
  await evaluate('document.querySelector("#account-name").value="trainer";document.querySelector("#account-password").value="fixture wrong password"');
  await click("#account-submit");
  await until('document.querySelector("#account-error").textContent.includes("Incorrect")');
  await evaluate('document.querySelector("#account-password").value="fixture password!"');
  await click("#account-submit");
  await until('document.querySelector("#account-button").textContent === "Account"');
  await until('document.querySelector("#pokemon-preset").options.length === 2');
  await evaluate('document.querySelector("#pokemon-preset").selectedIndex=1;document.querySelector("#pokemon-preset").dispatchEvent(new Event("change"))');
  await click("#load-pokemon-preset");
  assert.equal(await evaluate('document.querySelector("[name=cp_min]").value'), "321");
  assert.equal(await evaluate('document.querySelector("#community-day").checked'), true);
  await click("#delete-pokemon-preset");
  await until('document.querySelector("#pokemon-preset").options.length === 1');
  await click("#search-button");
  await until('document.querySelectorAll(".result-card").length === 23');
  assert.equal(lastAuthorization, "Bearer fixture-profile-token");
  assert.ok(await marked(fourth), "History survives signing back in with a new connection ID");
  assert.ok(await marked(fifth));
  assert.equal(await evaluate('document.querySelector(".result-card:nth-child(4) .find-button").textContent'), "⌖ Find", "History does not retain coordinates after logout");
  assert.equal(await marked(".result-card:nth-child(6)"), false);
  const guestFavorite = { id: "guest-legacy", name: "Old device favorite", mode: "include", keys: ["p25"] };
  await evaluate(`localStorage.setItem("pogo-pokemon-presets-v1", ${JSON.stringify(JSON.stringify({version: 1, presets: [guestFavorite]}))})`);
  await click("#import-favorites");
  await until('document.querySelector("#pokemon-preset-message").textContent.includes("Imported 1")');
  await click("#import-favorites");
  assert.match(await evaluate('document.querySelector("#pokemon-preset-message").textContent'), /No new/);
  assert.equal(favoriteList.presets.length, 1);
  // A second device finished a save after this tab loaded its list.
  favoriteList = { revision: favoriteList.revision + 1, presets: [{ ...guestFavorite, name: "Another device" }] };
  await savePreset("Stale save");
  await until('document.querySelector("#pokemon-preset-error").textContent.includes("another device")');
  assert.equal(favoriteList.presets[0].name, "Another device");
  await click("#pokemon-preset-dialog [data-close]");
  delete results[0].timezone;
  results[0].location = "United States";
  await advanceTime(16000);
  await click("#community-day");
  await click("#search-button");
  await until('document.querySelector(".local-clock").textContent.startsWith("Possible local times:")');
  await click(".find-button");
  await until('document.querySelector(".find-button").textContent==="Copy again"');
  assert.match(await evaluate('document.querySelector(".local-clock").textContent'), /^Local time [0-9]{2}:[0-9]{2}$/);
  await advanceTime(31 * 86400000);
  await until('document.querySelector("#account-button").textContent === "Sign in"');
  assert.equal(await evaluate('localStorage.getItem("pogo-provider-connection-v1")'), null);
  console.log("PASS: Community Day toggling and boundary rollover; account creation, reopen, sign-out, rejected password, token-free login and session expiry");
  assert.deepEqual(errors, [], "No uncaught browser errors");
  console.log(`PASS: no uncaught browser exceptions; ${searchCount} fixture searches, ${revealCount} reveal; screenshots saved`);
} finally { ws.close(); }
