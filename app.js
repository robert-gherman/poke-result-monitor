import { accountKeys, sealToken, openToken } from "./account-vault.mjs";
import { encounterClock, encounterZones, inCommunityDay } from "./community-day.mjs";
import { buildSearchPayload, parseSearchResponse, parseCoordinates, remainingTime, normalizeEndpoint, SearchError } from "./search-core.mjs";
import { POKEMON_PRESETS_KEY, MAX_PRESETS, MAX_PRESET_NAME, matchPokemonOptions, parsePokemonPresets, serializePokemonPresets } from "./pokemon-lists.mjs";
import { ExpiringCache, searchKey, searchExpiry, encounterKey, coordinateExpiry, SEARCH_TTL } from "./cache.mjs";
import { normalizeSearchPreset } from "./search-presets.mjs";
import { REMEMBER_MS, CONNECTION_KEY, parseSavedConnection, serializeConnection } from "./connection-storage.mjs";
import { RememberedCoordinates } from "./coordinate-storage.mjs";
import { pokemonImage } from "./sprites.mjs";

const $ = selector => document.querySelector(selector);
const form = $("#search-form");
const state = { pokemonMode: "include", formMode: "include", pokemonIds: [], speciesForms: [], forms: [], locationMode: "area", pvp: false, catalog: [], formCatalog: [], options: [], picker: "pokemon", token: "", busy: false, generation: 0, cards: [] };
const pokemonLists = { presets: [], available: true, catalogReady: false, suggestions: [], active: -1 };
const revealAccess = { retryAt: 0, busy: false, issue: "", generation: 0, controller: null };
const searches = new ExpiringCache(8);
const coordinates = new RememberedCoordinates();
let accountTier = "";
let toastTimer;
let endpoint = "";
let savedConnection = null;
let expiresAt = 0;
let username = "";
let favoriteSession = "";
let favoriteRevision = 0;
let favoriteRequest;
let presetScope;
let lastWindowMinute = -1;
let resultsSummary = "";
let connectionId = crypto.randomUUID();
// Local development/personal use takes the computer's direct bridge by default.
let configuredEndpoint = ["localhost", "127.0.0.1"].includes(location.hostname) ? new URL("./api/bridge", location.href).href : window.POGO_CONFIG?.apiEndpoint || "";
try {
  const raw = localStorage.getItem(CONNECTION_KEY);
  savedConnection = parseSavedConnection(raw);
  if (raw && !savedConnection) localStorage.removeItem(CONNECTION_KEY);
  // One-time migration: reloads must never extend an existing deadline.
  if (savedConnection?.token && !savedConnection.expiresAt) {
    savedConnection.expiresAt = Date.now() + REMEMBER_MS;
    localStorage.setItem(CONNECTION_KEY, JSON.stringify(savedConnection));
  }
  configuredEndpoint = savedConnection?.endpoint || localStorage.getItem("pogo-api-endpoint") || configuredEndpoint;
} catch { savedConnection = null; /* Use public configuration when storage is blocked. */ }
try { endpoint = normalizeEndpoint(configuredEndpoint, location.href); } catch { /* Invalid saved URL: use the connection dialog. */ }
if (!endpoint && !location.hostname.endsWith("github.io")) endpoint = new URL("./api/bridge", location.href).href;
if (savedConnection?.endpoint === endpoint) { state.token = savedConnection.token; connectionId = savedConnection.id; expiresAt = savedConnection.expiresAt || 0; username = savedConnection.username || ""; favoriteSession = savedConnection.favoriteSession || ""; }
savedConnection = null;
coordinates.connect(endpoint, state.token ? connectionId : "guest");

function node(tag, className = "", text = "") {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== "") element.textContent = text;
  return element;
}

function announce(message, kind = "") {
  const box = $("#search-message");
  box.textContent = message;
  box.className = `notice ${kind}`;
  box.hidden = !message;
}

function toast(message) {
  clearTimeout(toastTimer);
  $("#toast").textContent = message;
  $("#toast").hidden = false;
  toastTimer = setTimeout(() => { $("#toast").hidden = true; }, 3500);
}

function setGroup(selector, enabled) {
  const group = $(selector);
  group.hidden = !enabled;
  for (const input of group.querySelectorAll("input,select")) input.disabled = !enabled;
}

function updateGroups() {
  setGroup("#coordinate-fields", state.locationMode === "coords");
  setGroup("#area-fields", state.locationMode === "area");
  setGroup("#stats-fields", !state.pvp);
  setGroup("#pvp-fields", state.pvp);
  const raw = form.elements.iv_mode.value === "raw";
  setGroup("#raw-fields", !state.pvp && raw);
  setGroup("#percent-fields", !state.pvp && !raw);
  for (const button of document.querySelectorAll("[data-location]")) button.setAttribute("aria-pressed", button.dataset.location === state.locationMode);
  for (const button of document.querySelectorAll("[data-stats]")) button.setAttribute("aria-pressed", (button.dataset.stats === "pvp") === state.pvp);
}

async function requestApi(route, payload, signal, connection = { endpoint, token: state.token }) {
  const startedAt = Date.now();
  if (!connection.endpoint) throw new SearchError("Connect your API server using the settings button to start searching.");
  const url = new URL(connection.endpoint);
  url.searchParams.set("route", route);
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  const timeout = setTimeout(abort, 25000);
  try {
    const headers = { Accept: "application/json" };
    if (payload !== undefined) headers["Content-Type"] = "application/json";
    if (connection.token) headers.Authorization = `Bearer ${connection.token}`;
    const response = await fetch(url, { method: payload === undefined ? "GET" : "POST", headers, body: payload === undefined ? undefined : JSON.stringify(payload), signal: controller.signal, credentials: "omit", cache: "no-store", redirect: "error" });
    let data;
    try { data = await response.json(); } catch { throw new SearchError("The API server returned an invalid response. Check its URL in connection settings."); }
    if (!response.ok) {
      const retryAfter = typeof data?.retry_after === "number" && Number.isFinite(data.retry_after) && data.retry_after > 0 ? Math.min(86400, Math.ceil(data.retry_after)) : 60;
      const error = new SearchError(response.status === 401 || response.status === 403 ? "Access was rejected. Verify your provider token in connection settings; it may have expired." : response.status === 429 ? `The data provider is limiting requests. Wait ${retryAfter}s before trying again. This is separate from Cloudflare's free hosting quota.` : response.status === 404 || response.status === 410 ? route === "account" ? "This bridge does not support account verification. Deploy the latest bridge, then try again." : "This encounter has expired or is no longer available." : "The search service is unavailable. Try again in a moment.");
      error.status = response.status;
      error.retryAfter = retryAfter;
      throw error;
    }
    const remaining = Number(response.headers.get("X-Pokesearch-TTL-Ms"));
    const age = Number(response.headers.get("X-Pokesearch-Age-Ms"));
    const hasTiming = response.headers.has("X-Pokesearch-TTL-Ms") && Number.isFinite(remaining) && remaining >= 0;
    return { data, fetchedAt: hasTiming && Number.isFinite(age) && age >= 0 ? startedAt - age : startedAt,
      expiresAt: startedAt + (hasTiming ? Math.min(SEARCH_TTL, remaining) : SEARCH_TTL),
      cached: response.headers.get("X-Pokesearch-Cache") === "hit" };
  } catch (error) {
    if (error instanceof SearchError) throw error;
    if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
    throw new SearchError(controller.signal.aborted ? "The request timed out. Try again when the service is available." : "Cannot connect to the API server. Check your connection and server URL, then try again.");
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
  }
}

function updateRevealAccess() {
  const waiting = Math.max(0, Math.ceil((revealAccess.retryAt - Date.now()) / 1000));
  $("#provider-notice").hidden = !revealAccess.issue;
  if (revealAccess.issue) {
    $("#provider-status").textContent = revealAccess.issue === "auth" ? "Provider access rejected" : "Provider reveal limit";
    $("#provider-guidance").textContent = revealAccess.issue === "auth" ? "Check your account token in connection settings, then search again." : `${state.token ? "Your provider account is rate-limited. Check your limits on the provider website." : "Guest reveals through the shared Cloudflare connection are limited. Connect your own provider account, or use the provider website."} ${waiting ? `Find is paused for ${waiting}s. No automatic retries.` : "The cooldown has ended. You can try Find once; access is still controlled by the provider."}`;
    $("#provider-connect").textContent = state.token ? "Check connection" : "Connect provider account";
  }
  for (const card of state.cards) card.tick();
}

async function loadCatalog() {
  try {
    const responses = await Promise.all([fetch("./data/pokemon.json"), fetch("./data/forms.json")]);
    if (responses.some(r => !r.ok)) throw new Error("catalog");
    const [catalog, forms] = await Promise.all(responses.map(r => r.json()));
    if (!Array.isArray(catalog) || !Array.isArray(forms)) throw new Error("catalog");
    state.catalog = catalog;
    state.formCatalog = forms;
    const seen = new Set();
    for (const p of catalog) {
      if (!seen.has(p.pokemon_id)) {
        state.options.push({ key: `p${p.pokemon_id}`, label: p.species_name || `Pokémon #${p.pokemon_id}`, pokemon_id: p.pokemon_id, species: true });
        seen.add(p.pokemon_id);
      }
      if (p.form_suffix || p.costume_id != null) {
        const label = `${p.species_name} (${p.costume_name || p.form_suffix?.replaceAll("_", " ") || "Costume"})`;
        state.options.push({ key: `p${p.pokemon_id}f${p.form_id}c${p.costume_id ?? ""}`, label, pokemon_id: p.pokemon_id, form_id: p.form_id, costume_id: p.costume_id ?? null, form_suffix: p.form_suffix || null });
      }
    }
    $("#pokemon-picker").disabled = false;
    $("#pokemon-search").disabled = false;
    $("#forms-picker").disabled = false;
    pokemonLists.catalogReady = true;
    updatePresetControls();
  } catch {
    announce("Pokémon filter options could not load. Reload the page to try again; the other filters remain available.", "error");
  }
}

function optionSelected(option) {
  return option.species ? state.pokemonIds.includes(option.pokemon_id) : state.speciesForms.some(s => s.pokemon_id === option.pokemon_id && s.form_id === option.form_id && (s.costume_id ?? null) === option.costume_id);
}

function selectedPokemonOptions() { return state.options.filter(optionSelected); }

function setPokemonSelected(option, selected) {
  if (option.species) state.pokemonIds = selected ? [...new Set([...state.pokemonIds, option.pokemon_id])] : state.pokemonIds.filter(id => id !== option.pokemon_id);
  else {
    state.speciesForms = state.speciesForms.filter(s => !(s.pokemon_id === option.pokemon_id && s.form_id === option.form_id && (s.costume_id ?? null) === option.costume_id));
    if (selected) state.speciesForms.push({ pokemon_id: option.pokemon_id, form_id: option.form_id, costume_id: option.costume_id });
  }
}

function updateSelection() {
  const options = selectedPokemonOptions();
  const excluded = state.pokemonMode === "exclude";
  $("#pokemon-summary").textContent = options.length ? `${options.length} Pokémon ${excluded ? "excluded" : "selected"}` : "Any Pokémon";
  $("#forms-summary").textContent = state.forms.length ? `${state.forms.length} ${state.formMode === "exclude" ? "excluded" : "selected"} · ${state.forms.join(", ")}` : "Any form";
  $("#pokemon-chips").replaceChildren(...options.map(option => {
    const chip = node("li", "pokemon-chip");
    const remove = node("button", "remove-pokemon", "×");
    remove.type = "button";
    remove.setAttribute("aria-label", `Remove ${option.label}`);
    remove.addEventListener("click", () => {
      setPokemonSelected(option, false);
      updateSelection();
      $("#pokemon-search").focus();
    });
    chip.append(pokemonImage(option, { size: 26, className: "sprite chip-sprite" }), node("span", "", `${excluded ? "− " : ""}${option.label}`), remove);
    return chip;
  }));
  $("#selection-count").textContent = `${state.picker === "pokemon" ? options.length : state.forms.length} selected`;
  updatePresetControls();
}

function closePokemonSuggestions() {
  $("#pokemon-suggestions").hidden = true;
  $("#pokemon-search").setAttribute("aria-expanded", "false");
  $("#pokemon-search").removeAttribute("aria-activedescendant");
  $("#pokemon-suggestion-status").textContent = "";
  pokemonLists.active = -1;
}

function renderPokemonSuggestions() {
  const input = $("#pokemon-search");
  if (!input.value.trim() || !pokemonLists.catalogReady) { closePokemonSuggestions(); return; }
  const matches = matchPokemonOptions(state.options, input.value).filter(option => !optionSelected(option));
  pokemonLists.suggestions = matches.slice(0, 12);
  pokemonLists.active = -1;
  input.removeAttribute("aria-activedescendant");
  const items = pokemonLists.suggestions.map((option, index) => {
    const item = node("li", "pokemon-suggestion");
    item.id = `pokemon-suggestion-${index}`;
    item.setAttribute("role", "option");
    item.setAttribute("aria-selected", "false");
    item.append(pokemonImage(option, { size: 32, className: "sprite option-sprite" }), node("span", "", option.label), node("small", "", `#${String(option.pokemon_id).padStart(3, "0")}`));
    item.addEventListener("pointerdown", event => event.preventDefault());
    item.addEventListener("click", () => addPokemonSuggestion(option));
    return item;
  });
  if (!items.length) {
    const empty = node("li", "picker-empty", "No more matches. Try another Pokémon name or number.");
    empty.setAttribute("role", "presentation");
    items.push(empty);
  }
  $("#pokemon-suggestions").replaceChildren(...items);
  $("#pokemon-suggestions").hidden = false;
  input.setAttribute("aria-expanded", "true");
  $("#pokemon-suggestion-status").textContent = matches.length > 12 ? `${matches.length} matches. Showing the first 12; keep typing to narrow them down.` : `${matches.length} matches. Use the arrow keys to choose and Enter to add.`;
}

function addPokemonSuggestion(option) {
  setPokemonSelected(option, true);
  $("#pokemon-search").value = "";
  closePokemonSuggestions();
  updateSelection();
  $("#pokemon-search").focus();
}

function updatePresetControls() {
  const selected = pokemonLists.presets.some(preset => preset.id === $("#pokemon-preset").value);
  $("#save-pokemon-preset").disabled = !pokemonLists.available;
  $("#confirm-pokemon-preset").disabled = !pokemonLists.available;
  $("#refresh-favorites").hidden = !favoriteSession;
  $("#refresh-favorites").disabled = Boolean(favoriteRequest);
  $("#import-favorites").hidden = !favoriteSession || !pokemonLists.available;
  $("#pokemon-preset").disabled = !pokemonLists.available || !pokemonLists.presets.length;
  $("#load-pokemon-preset").disabled = !pokemonLists.available || !pokemonLists.catalogReady || !selected;
  $("#delete-pokemon-preset").disabled = !pokemonLists.available || !selected;
}

function renderPokemonPresets(selectedId = $("#pokemon-preset").value) {
  const placeholder = node("option", "", pokemonLists.presets.length ? "Choose a saved search…" : "No saved searches yet");
  placeholder.value = "";
  $("#pokemon-preset").replaceChildren(placeholder, ...pokemonLists.presets.map(preset => {
    const option = node("option", "", `${preset.name} (${preset.keys.length ? `${preset.keys.length} Pokémon` : "any Pokémon"}${preset.search ? " · all filters" : " · Pokémon list"})`);
    option.value = preset.id;
    return option;
  }));
  $("#pokemon-preset").value = pokemonLists.presets.some(preset => preset.id === selectedId) ? selectedId : "";
  updatePresetControls();
}

const devicePresets = () => parsePokemonPresets(localStorage.getItem(POKEMON_PRESETS_KEY));
const currentPresets = () => username ? pokemonLists.presets : devicePresets();

function accountFavorites(body, signal) {
  // Never send the provider token or a password when synchronizing favorites.
  return requestApi("profile/favorites", { name: username, session: favoriteSession, ...body }, signal, { endpoint: window.POGO_CONFIG?.apiEndpoint, token: "" });
}

async function readPokemonPresets() {
  favoriteRequest?.abort();
  favoriteRequest = null;
  let controller;
  pokemonLists.available = false;
  pokemonLists.presets = [];
  if (username && favoriteSession) {
    controller = new AbortController();
    favoriteRequest = controller;
    $("#pokemon-preset-message").textContent = "Loading account favorites…";
  }
  renderPokemonPresets();
  try {
    if (username) {
      if (!favoriteSession) throw new Error("Sign in again once to enable account favorites. Your device presets are still on this browser.");
      const { data } = await accountFavorites({}, controller.signal);
      if (controller.signal.aborted) return;
      if (!Number.isSafeInteger(data.revision) || !Array.isArray(data.presets)) throw new Error("Could not read account favorites.");
      pokemonLists.presets = parsePokemonPresets(serializePokemonPresets(data.presets));
      favoriteRevision = data.revision;
      $("#pokemon-preset-message").textContent = "Favorites saved to " + username + ".";
    } else {
      pokemonLists.presets = devicePresets();
      $("#pokemon-preset-message").textContent = "Guest presets stay in this browser. Sign in to save favorites across devices.";
    }
    pokemonLists.available = true;
  } catch (error) {
    if (controller?.signal.aborted) return;
    $("#pokemon-preset-message").textContent = error.status === 401 ? "Sign in again to access your favorites." : error instanceof DOMException ? "Saved presets are unavailable because browser storage is blocked. You can still select Pokémon and search." : error.message;
  } finally {
    if (favoriteRequest === controller) favoriteRequest = null;
  }
  renderPokemonPresets();
}

async function writePokemonPresets(presets) {
  if (!pokemonLists.available) throw new Error("Wait for favorites to load.");
  const serialized = serializePokemonPresets(presets);
  if (!username) {
    try { localStorage.setItem(POKEMON_PRESETS_KEY, serialized); }
    catch { throw new Error("Could not save presets. Browser storage may be full or blocked. Your selected Pokémon have been kept."); }
  } else {
    const controller = new AbortController();
    favoriteRequest = controller;
    pokemonLists.available = false;
    updatePresetControls();
    try {
      const { data } = await accountFavorites({ revision: favoriteRevision, presets }, controller.signal);
      if (controller.signal.aborted) throw new DOMException("Account changed.", "AbortError");
      if (data.revision !== favoriteRevision + 1) throw new Error("Unexpected favorites version.");
      favoriteRevision = data.revision;
    } catch (error) {
      if (controller.signal.aborted) throw error;
      // A timeout may have committed; reconcile before allowing another edit.
      const scope = presetScope;
      await readPokemonPresets();
      if (scope !== presetScope) throw new DOMException("Account changed.", "AbortError");
      throw new Error(error.status === 409 ? "Favorites changed on another device. Review the latest list and try again." : "Could not confirm the change. Check the favorites list before retrying.");
    } finally {
      if (favoriteRequest === controller) {
        favoriteRequest = null;
        pokemonLists.available = true;
        updatePresetControls();
      }
    }
  }
  pokemonLists.presets = presets;
}
$("#refresh-favorites").addEventListener("click", readPokemonPresets);
$("#import-favorites").addEventListener("click", async () => {
  try {
    const existing = pokemonLists.presets;
    const names = new Set(existing.map(preset => preset.name.toLowerCase()));
    const additions = devicePresets().filter(preset => !names.has(preset.name.toLowerCase())).map(preset => ({ ...preset, id: crypto.randomUUID() }));
    if (!additions.length) { $("#pokemon-preset-message").textContent = "No new device presets to import."; return; }
    await writePokemonPresets([...existing, ...additions]);
    renderPokemonPresets();
    $("#pokemon-preset-message").textContent = `Imported ${additions.length} favorites. Existing favorites and device copies were kept.`;
  } catch (error) { if (error.name !== "AbortError") $("#pokemon-preset-message").textContent = error.message; }
});

function updatePresetSaveHint() {
  const name = $("#pokemon-preset-name").value.trim().toLowerCase();
  const exists = pokemonLists.presets.some(preset => preset.name.toLowerCase() === name);
  $("#confirm-pokemon-preset").textContent = exists ? "Update favorite" : "Save favorite";
  $("#pokemon-preset-hint").textContent = exists ? "A preset with this name exists. Update replaces its saved search filters." : username ? "Saved to your account on all your devices." : "Saved in this browser, ready for your next visit.";
  $("#pokemon-preset-error").textContent = "";
}

function renderPicker() {
  const search = $("#picker-search").value;
  const options = state.picker === "pokemon" ? state.options : state.formCatalog.map(value => ({ key: value, label: value.replaceAll("_", " ") }));
  const matches = matchPokemonOptions(options, search);
  const fragment = document.createDocumentFragment();
  for (const option of matches) {
    const label = node("label", "picker-option");
    const input = node("input");
    input.type = "checkbox";
    input.checked = state.picker === "pokemon" ? optionSelected(option) : state.forms.includes(option.key);
    input.addEventListener("change", () => {
      if (state.picker === "forms") state.forms = input.checked ? [...state.forms, option.key] : state.forms.filter(f => f !== option.key);
      else setPokemonSelected(option, input.checked);
      updateSelection();
    });
    label.append(input);
    if (option.pokemon_id) label.append(pokemonImage(option, { size: 32, className: "sprite option-sprite" }));
    label.append(node("span", "", option.label));
    if (option.pokemon_id) label.append(node("small", "", `#${String(option.pokemon_id).padStart(3, "0")}`));
    fragment.append(label);
  }
  if (!matches.length) fragment.append(node("p", "picker-empty", "No matches. Try another name or Pokédex number."));
  $("#picker-options").replaceChildren(fragment);
  updateSelection();
}

function openPicker(type) {
  closePokemonSuggestions();
  state.picker = type;
  $("#picker-title").textContent = type === "pokemon" ? "Select Pokémon" : "Select forms";
  $("#picker-search").value = "";
  $("#picker-search").placeholder = type === "pokemon" ? "Search by name or Pokédex number" : "Search forms";
  renderPicker();
  $("#picker-dialog").showModal();
  $("#picker-search").focus();
}

function stat(label, value, perfect = false, detail = "") {
  const box = node("div");
  box.append(node("span", "stat-label", label), node("span", `stat-value${perfect ? " perfect" : ""}`, value));
  if (detail) box.append(node("span", "iv-detail", detail));
  return box;
}

function value(value, suffix = "") { return typeof value === "number" && Number.isFinite(value) ? `${value}${suffix}` : "—"; }
function text(value, fallback = "") { return typeof value === "string" ? value : fallback; }

async function copyCoordinates(coords) {
  try {
    if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
    await navigator.clipboard.writeText(coords);
    toast(coordinates.storageAvailable ? "Coordinates copied. Happy hunting!" : "Coordinates copied. Browser storage is unavailable; remembered for this tab only.");
    return true;
  } catch {
    $("#manual-coords").value = coords;
    if (!$("#copy-dialog").open) $("#copy-dialog").showModal();
    $("#manual-coords").focus();
    $("#manual-coords").select();
    return false;
  }
}

// A distinct storage key per encounter keeps writes from different tabs independent.
// Named accounts use the username, not the connection ID that rotates on sign-in.
const clickPrefix = "pogo-clicked-v1:";
const unsavedClicks = new Set();
function clickKey(encounter) {
  const identity = username ? ["account", username] : state.token ? ["connection", connectionId] : ["guest"];
  return clickPrefix + JSON.stringify([endpoint, identity, encounter]);
}

function clickedLabel(key, mark = false) {
  try {
    if (localStorage.getItem(key) !== "1") {
      if (!mark && !unsavedClicks.has(key)) return "";
      localStorage.setItem(key, "1");
    }
    unsavedClicks.delete(key);
    return "✓ Clicked";
  } catch {
    if (mark) unsavedClicks.add(key);
    return unsavedClicks.has(key) ? "✓ Clicked · this tab only" : "";
  }
}

// Carry over still-remembered reveals even if the first action after updating is logout.
for (const encounter of coordinates.encounterKeys()) clickedLabel(clickKey(encounter), true);

function showClickOnMatchingCards(key, label) {
  for (const view of state.cards) {
    if (view.clickKey === key) view.showClick(label);
  }
}

window.addEventListener("storage", event => {
  if (event.key?.startsWith(clickPrefix)) showClickOnMatchingCards(event.key, clickedLabel(event.key));
});

function createResult(result) {
  const card = node("li", "result-card");
  const formSuffix = typeof result.form === "string" ? result.form.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_") : "";
  const image = pokemonImage({ pokemon_id: result.pokemon_id, form_suffix: formSuffix, shiny: result.shiny === true }, { size: 64, className: "pokemon-image" });
  if (image.tagName !== "IMG") image.className = "pokemon-monogram";
  const main = node("div", "result-main");
  const title = node("div", "result-title");
  title.append(node("h3", "", text(result.pokemon_name, `Pokémon #${result.pokemon_id}`)), node("span", "dex-number", `#${String(result.pokemon_id).padStart(3, "0")}`));
  const badges = node("div", "result-badges");
  for (const label of [result.shiny ? "✧ Shiny" : "", result.background ? "▧ Background" : "", text(result.form), text(result.size), text(result.gender), result.weather_boosted ? "Weather boosted" : ""]) {
    if (label && label !== "NORMAL") badges.append(node("span", "result-badge", label));
  }
  const locationText = [text(result.location, "Location unavailable"), typeof result.distance_km === "number" ? `${result.distance_km} km away` : ""].filter(Boolean).join(" · ");
  const stats = node("div", "result-stats");
  const raw = typeof result.raw_iv === "string" ? result.raw_iv : Array.isArray(result.raw_iv) ? result.raw_iv.join("/") : "";
  stats.append(stat("IV", value(result.iv_percent, "%"), result.iv_percent === 100, raw), stat("CP", value(result.cp)), stat("Level", value(result.level)), stat("Size", text(result.size, "—")));
  const place = node("p", "result-location", locationText + " · ");
  const clock = node("span", "local-clock");
  place.append(clock);
  main.append(title, badges, place, stats);
  const actions = node("div", "result-actions");
  const countdown = node("span", "countdown");
  const timer = node("strong", "countdown-value");
  countdown.append(timer);
  if (result.despawn_verified === false) countdown.append(node("small", "countdown-note", "estimated"));
  const find = node("button", "primary-button find-button", "⌖ Find");
  find.type = "button";
  find.setAttribute("aria-label", `Find ${text(result.pokemon_name, "Pokémon")} and copy coordinates`);
  const encounter = encounterKey(result);
  const markerKey = clickKey(encounter);
  const cachedCoordinates = coordinates.get(encounter);
  let marker;
  function showClick(label) {
    if (label) {
      if (!marker) {
        marker = node("span", "result-badge clicked-badge");
        badges.prepend(marker);
      }
      marker.textContent = label;
    } else {
      marker?.remove();
      marker = null;
    }
    find.classList.toggle("used", Boolean(label));
  }
  showClick(clickedLabel(markerKey) || (cachedCoordinates ? clickedLabel(markerKey, true) : ""));
  let coords = cachedCoordinates?.coords || "";
  const view = { element: card, clickKey: markerKey, showClick, zones: encounterZones(result, coords), tick: null };
  let clockMinute = -1;
  let coordsExpireAt = cachedCoordinates ? Math.min(cachedCoordinates.expiresAt, coordinateExpiry(result)) : 0;
  if (cachedCoordinates) coordinates.set(encounterKey(result), { coords, expiresAt: coordsExpireAt }, coordsExpireAt);
  let busy = false;
  const errorBox = node("div", "card-error");
  errorBox.setAttribute("role", "status");
  errorBox.hidden = true;
  const coordBox = node("div", "revealed-coords");
  coordBox.hidden = !coords;
  coordBox.textContent = coords;
  const tick = () => {
    const now = Date.now();
    const minute = Math.floor(now / 60000);
    if (clockMinute !== minute) {
      clock.textContent = encounterClock(view.zones, now);
      clockMinute = minute;
    }
    if (coords && coordsExpireAt <= Date.now()) { coords = ""; coordBox.textContent = ""; coordBox.hidden = true; }
    const time = remainingTime(result.despawn_at, now);
    card.classList.toggle("is-expired", time.expired);
    timer.textContent = time.text;
    timer.dataset.tone = time.tone;
    const waiting = !coords && Math.max(0, Math.ceil((revealAccess.retryAt - Date.now()) / 1000));
    find.disabled = busy || time.expired || (!coords && (revealAccess.busy || revealAccess.issue === "auth" || waiting > 0 || !result.reveal_code));
    find.setAttribute("aria-label", coords ? `Copy coordinates for ${text(result.pokemon_name, "Pokémon")}` : `Find ${text(result.pokemon_name, "Pokémon")} and copy coordinates`);
    if (!busy) find.textContent = time.expired ? "Despawned" : coords ? "Copy again" : waiting ? `Retry in ${waiting}s` : revealAccess.issue === "auth" ? "Check account" : !result.reveal_code ? "Unavailable" : revealAccess.busy ? "Please wait…" : "⌖ Find";
  };
  find.addEventListener("click", async () => {
    tick();
    if (expireConnection() || find.disabled || busy) return;
    showClickOnMatchingCards(markerKey, clickedLabel(markerKey, true));
    if (coords) { await copyCoordinates(coords); return; }
    // Serialize reveals so another card cannot spend quota while one is pending.
    if (revealAccess.busy || revealAccess.retryAt > Date.now() || revealAccess.issue === "auth") return;
    const generation = revealAccess.generation;
    const controller = new AbortController();
    revealAccess.controller = controller;
    revealAccess.busy = true;
    busy = true;
    find.disabled = true;
    find.textContent = "Finding…";
    errorBox.hidden = true;
    updateRevealAccess();
    try {
      const { data } = await requestApi(`reveal/${encodeURIComponent(result.reveal_code)}`, undefined, controller.signal);
      if (generation !== revealAccess.generation) return;
      coords = parseCoordinates(data);
      coordsExpireAt = coordinateExpiry(result);
      if (coordsExpireAt <= Date.now()) { coords = ""; throw new SearchError("This encounter has despawned. Search again for current results."); }
      coordinates.set(encounterKey(result), { coords, expiresAt: coordsExpireAt }, coordsExpireAt);
      revealAccess.issue = "";
      view.zones = encounterZones(result, coords);
      clockMinute = -1;
      tick();
      if ($("#community-day").checked) updateCommunityWindow();
      coordBox.textContent = coords;
      coordBox.hidden = false;
      await copyCoordinates(coords);
    } catch (error) {
      if (generation !== revealAccess.generation || error.name === "AbortError") return;
      errorBox.textContent = error instanceof SearchError ? error.message : "Unable to find coordinates. Try again.";
      errorBox.hidden = false;
      if (error.status === 429) { revealAccess.retryAt = Date.now() + error.retryAfter * 1000; revealAccess.issue = "limit"; }
      if (error.status === 401 || error.status === 403) { revealAccess.issue = "auth"; accountTier = ""; }
      if (error.status === 404 || error.status === 410) result.despawn_at = new Date(0).toISOString();
    } finally {
      busy = false;
      if (generation === revealAccess.generation) { revealAccess.busy = false; revealAccess.controller = null; updateRevealAccess(); }
    }
  });
  actions.append(countdown, find);
  card.append(image, main, actions, coordBox, errorBox);
  tick();
  view.tick = tick;
  state.cards.push(view);
  return card;
}

function updateCommunityWindow() {
  const enabled = $("#community-day").checked;
  const now = Date.now();
  lastWindowMinute = Math.floor(now / 60000);
  let shown = 0;
  let unknown = 0;
  for (const card of state.cards) {
    const matches = enabled ? inCommunityDay(card.zones, now) : true;
    card.element.hidden = matches !== true;
    if (matches === true) shown++;
    if (matches === null) unknown++;
  }
  $("#community-empty").hidden = !enabled || !state.cards.length || shown > 0;
  if (!resultsSummary) return;
  $("#result-count").textContent = shown;
  $("#results-meta").textContent = enabled ? `${shown} of ${state.cards.length} · 2–5 PM local${unknown ? ` · ${unknown} uncertain location${unknown === 1 ? "" : "s"}` : ""}` : resultsSummary;
}
$("#community-day").addEventListener("change", () => {
  updateCommunityWindow();
  if (!resultsSummary && $("#community-day").checked && !state.busy) { form.requestSubmit(); return; }
  if (resultsSummary && !state.busy && !$("#search-message").classList.contains("error")) announce("");
});

function renderResults(data, fetchedAt, cached) {
  state.cards = [];
  $("#result-count").textContent = data.results.length;
  const timestamp = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(fetchedAt));
  resultsSummary = `${data.results.length} returned · fetched ${timestamp}${cached ? " · cached" : ""}`;
  if (!data.results.length) {
    const empty = node("div", "empty-state");
    empty.append(node("span", "empty-icon", "⌕"), node("h3", "", "No spawns match just yet"), node("p", "", "Try a wider area or relax a filter, then search again."));
    $("#results").replaceChildren(empty);
    updateCommunityWindow();
    return;
  }
  const list = node("ol", "result-list");
  const fragment = document.createDocumentFragment();
  for (const result of data.results) fragment.append(createResult(result));
  list.append(fragment);
  $("#results").replaceChildren(list);
  updateCommunityWindow();
  if (!$("#community-day").checked) announce(`Showing all ${data.results.length} results returned by the API.`);
}

function readSearchValues() {
  const values = Object.fromEntries(new FormData(form));
  values.sizes = new FormData(form).getAll("sizes");
  values.location_mode = state.locationMode;
  values.pvp_mode = state.pvp;
  return values;
}

let activeSearch;
form.addEventListener("submit", async event => {
  event.preventDefault();
  if (expireConnection() || state.busy) return;
  const raw = readSearchValues();
  let payload;
  try { payload = buildSearchPayload(raw, state); }
  catch (error) { announce(error.message, "error"); $("#search-message").focus(); return; }
  if (!endpoint) { openConnection(); return; }
  state.busy = true;
  const generation = ++state.generation;
  activeSearch = new AbortController();
  $("#search-button").disabled = true;
  $("#search-button span").textContent = "Searching…";
  $(".results-section").setAttribute("aria-busy", "true");
  announce("Searching for live spawns…");
  try {
    const key = searchKey(payload);
    let entry = searches.get(key);
    let cached = Boolean(entry);
    if (!entry) {
      const response = await requestApi("search", payload, activeSearch.signal);
      if (generation !== state.generation) return;
      const data = parseSearchResponse(response.data);
      entry = { data, fetchedAt: response.fetchedAt };
      searches.set(key, entry, Math.min(response.expiresAt, searchExpiry(data.results, response.fetchedAt)));
      cached = response.cached;
    }
    if (generation !== state.generation) return;
    announce("");
    // Cards may mark an encounter expired; keep the cached response immutable.
    renderResults(structuredClone(entry.data), entry.fetchedAt, cached);
  } catch (error) {
    if (generation !== state.generation || error.name === "AbortError") return;
    announce(`${error instanceof SearchError ? error.message : "Search failed. Please try again."}${state.cards.length ? " Previous results are still shown." : ""}`, "error");
  } finally {
    if (generation === state.generation) {
      state.busy = false;
      $("#search-button").disabled = false;
      $("#search-button span").textContent = "Search Pokémon";
      $(".results-section").setAttribute("aria-busy", "false");
    }
  }
});

form.addEventListener("reset", () => {
  activeSearch?.abort();
  state.generation++;
  state.busy = false;
  state.pokemonIds = []; state.speciesForms = []; state.forms = [];
  state.pokemonMode = state.formMode = "include";
  state.locationMode = "area"; state.pvp = false;
  closePokemonSuggestions();
  $("#search-button").disabled = false;
  $("#search-button span").textContent = "Search Pokémon";
  $(".results-section").setAttribute("aria-busy", "false");
  announce(state.cards.length ? "Filters reset. Results from your last search are still shown; search again to update them." : "");
  queueMicrotask(() => { updateGroups(); updateSelection(); });
});

for (const button of document.querySelectorAll("[data-location]")) button.addEventListener("click", () => { state.locationMode = button.dataset.location; updateGroups(); });
for (const button of document.querySelectorAll("[data-stats]")) button.addEventListener("click", () => { state.pvp = button.dataset.stats === "pvp"; updateGroups(); });
for (const radio of form.querySelectorAll("[name=iv_mode]")) radio.addEventListener("change", updateGroups);
$("#pokemon-mode").addEventListener("change", e => { state.pokemonMode = e.target.value; updateSelection(); });
$("#form-mode").addEventListener("change", e => { state.formMode = e.target.value; updateSelection(); });
$("#pokemon-picker").addEventListener("click", () => openPicker("pokemon"));
$("#forms-picker").addEventListener("click", () => openPicker("forms"));
$("#picker-search").addEventListener("input", renderPicker);
$("#clear-selection").addEventListener("click", () => { if (state.picker === "pokemon") { state.pokemonIds = []; state.speciesForms = []; } else state.forms = []; renderPicker(); });
$("#pokemon-search").addEventListener("input", renderPokemonSuggestions);
$("#pokemon-search").addEventListener("focus", renderPokemonSuggestions);
$("#pokemon-autocomplete").addEventListener("focusout", event => { if (!event.currentTarget.contains(event.relatedTarget)) closePokemonSuggestions(); });
document.addEventListener("pointerdown", event => { if (!$("#pokemon-autocomplete").contains(event.target)) closePokemonSuggestions(); });
$("#pokemon-search").addEventListener("keydown", event => {
  if (event.isComposing) return;
  if (event.key === "Escape") { event.preventDefault(); closePokemonSuggestions(); return; }
  if (event.key === "Enter") {
    event.preventDefault();
    if (!$("#pokemon-suggestions").hidden && pokemonLists.suggestions.length) addPokemonSuggestion(pokemonLists.suggestions[Math.max(0, pokemonLists.active)]);
    return;
  }
  if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
  event.preventDefault();
  if ($("#pokemon-suggestions").hidden) renderPokemonSuggestions();
  if (!pokemonLists.suggestions.length || $("#pokemon-suggestions").hidden) return;
  const direction = event.key === "ArrowDown" ? 1 : -1;
  pokemonLists.active = pokemonLists.active < 0 ? (direction > 0 ? 0 : pokemonLists.suggestions.length - 1) : (pokemonLists.active + direction + pokemonLists.suggestions.length) % pokemonLists.suggestions.length;
  for (const [index, item] of [...$("#pokemon-suggestions").children].entries()) item.setAttribute("aria-selected", String(index === pokemonLists.active));
  const active = $(`#pokemon-suggestion-${pokemonLists.active}`);
  $("#pokemon-search").setAttribute("aria-activedescendant", active.id);
  active.scrollIntoView({ block: "nearest" });
});

$("#pokemon-preset").addEventListener("change", updatePresetControls);
$("#save-pokemon-preset").addEventListener("click", () => {
  $("#pokemon-preset-name").value = "";
  updatePresetSaveHint();
  $("#pokemon-preset-dialog").showModal();
  $("#pokemon-preset-name").focus();
});
$("#pokemon-preset-name").addEventListener("input", updatePresetSaveHint);
$("#pokemon-preset-form").addEventListener("submit", async event => {
  event.preventDefault();
  try {
    const name = $("#pokemon-preset-name").value.trim();
    const keys = selectedPokemonOptions().map(option => option.key);
    if (!name || name.length > MAX_PRESET_NAME) throw new Error(`Enter a preset name from 1 to ${MAX_PRESET_NAME} characters.`);
    const values = readSearchValues();
    values.shiny_only = values.shiny_only === "on";
    values.background_only = values.background_only === "on";
    values.community_day = $("#community-day").checked;
    const search = normalizeSearchPreset({ values, locationMode: state.locationMode, pvp: state.pvp, formMode: state.formMode, forms: state.forms });
    const presets = currentPresets();
    const existing = presets.find(preset => preset.name.toLowerCase() === name.toLowerCase());
    if (!existing && presets.length >= MAX_PRESETS) throw new Error(`You can save up to ${MAX_PRESETS} presets. Delete one before adding another.`);
    const preset = { id: existing?.id || crypto.randomUUID(), name, mode: state.pokemonMode, keys, search };
    await writePokemonPresets(existing ? presets.map(item => item.id === existing.id ? preset : item) : [...presets, preset]);
    renderPokemonPresets(preset.id);
    $("#pokemon-preset-dialog").close();
    toast(existing ? "Search preset updated." : username ? "Favorite saved to your account." : "Search preset saved in this browser.");
  } catch (error) {
    if (error.name === "AbortError") return;
    $("#pokemon-preset-error").textContent = error instanceof DOMException ? "Could not access browser storage. Your Pokémon list is still available." : error.message;
  }
});
$("#load-pokemon-preset").addEventListener("click", () => {
  const preset = pokemonLists.presets.find(item => item.id === $("#pokemon-preset").value);
  if (!preset || !pokemonLists.catalogReady) return;
  const keys = new Set(preset.keys);
  const options = state.options.filter(option => keys.has(option.key));
  if (options.length !== keys.size || preset.search?.forms.some(value => !state.formCatalog.includes(value))) { $("#pokemon-preset-message").textContent = "This preset contains Pokémon or forms missing from the current catalogue. Your filters have been kept."; return; }
  if (preset.search) {
    form.reset();
    for (const [name, value] of Object.entries(preset.search.values)) {
      for (const control of form.querySelectorAll(`[name="${name}"]`)) {
        if (control.type === "checkbox") control.checked = Array.isArray(value) ? value.includes(control.value) : value;
        else if (control.type === "radio") control.checked = control.value === value;
        else control.value = value;
      }
    }
    $("#community-day").checked = preset.search.values.community_day;
    updateCommunityWindow();
    state.locationMode = preset.search.locationMode;
    state.pvp = preset.search.pvp;
    state.formMode = preset.search.formMode;
    state.forms = [...preset.search.forms];
    $("#form-mode").value = state.formMode;
    $(".advanced").open = Boolean(preset.search.values.min_ttl || preset.search.values.shiny_account);
    updateGroups();
  }
  state.pokemonIds = [];
  state.speciesForms = [];
  for (const option of options) setPokemonSelected(option, true);
  state.pokemonMode = preset.mode;
  $("#pokemon-preset").value = preset.id;
  $("#pokemon-mode").value = preset.mode;
  $("#pokemon-search").value = "";
  closePokemonSuggestions();
  updateSelection();
  $("#pokemon-preset-message").textContent = `Loaded “${preset.name}”. ${preset.search ? "All search filters restored." : "Pokémon list restored; other filters are unchanged."} Tap Search Pokémon when ready.`;
});
$("#delete-pokemon-preset").addEventListener("click", async () => {
  const id = $("#pokemon-preset").value;
  try {
    const presets = currentPresets();
    await writePokemonPresets(presets.filter(preset => preset.id !== id));
    renderPokemonPresets("");
    $("#pokemon-preset-message").textContent = "Preset deleted. Your current Pokémon selection has been kept.";
  } catch (error) { if (error.name === "AbortError") return; $("#pokemon-preset-message").textContent = error instanceof DOMException ? "Could not access browser storage. The preset has been kept." : error.message; }
});
window.addEventListener("storage", event => { if (!username && (event.key === POKEMON_PRESETS_KEY || event.key === null)) readPokemonPresets(); });
for (const button of document.querySelectorAll("[data-close]")) button.addEventListener("click", () => button.closest("dialog").close());

$("#geolocate").addEventListener("click", () => {
  if (!navigator.geolocation) { announce("Location is unavailable in this browser. Enter coordinates manually.", "error"); return; }
  const button = $("#geolocate");
  button.disabled = true;
  button.textContent = "Locating…";
  navigator.geolocation.getCurrentPosition(position => {
    form.elements.center_lat.value = position.coords.latitude.toFixed(6);
    form.elements.center_lng.value = position.coords.longitude.toFixed(6);
    if (!form.elements.radius_km.value) form.elements.radius_km.value = "10";
    button.disabled = false; button.textContent = "⌖ Use my location";
  }, () => {
    announce("Your location could not be accessed. Allow location access or enter coordinates manually.", "error");
    button.disabled = false; button.textContent = "⌖ Use my location";
  }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 });
});

for (const button of document.querySelectorAll("[data-preset]")) button.addEventListener("click", () => {
  form.reset();
  queueMicrotask(() => {
    if (button.dataset.preset === "hundo") form.elements.iv_percent_min.value = "100";
    if (button.dataset.preset === "high-level") form.elements.level_min.value = "30";
    form.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "start" });
    $("#search-button").focus({ preventScroll: true });
    toast("Filters ready. Tap Search Pokémon.");
  });
});

function openConnection() {
  expireConnection();
  $("#api-endpoint").value = endpoint;
  $("#api-token").value = state.token;
  $("#connection-error").textContent = "";
  $("#provider-account-state").textContent = state.token ? revealAccess.issue === "auth" ? "Your provider token needs verification. Save to check it, or replace it with a fresh token." : accountTier ? `Verified provider account (${accountTier === "vip" ? "VIP" : "free"}). Saved in this browser for your next visit. Provider limits still apply.` : "Saved provider token restored. You can search with your account; the provider checks access on each request. Provider limits still apply." : "Guest access. The shared Cloudflare connection may be limited even before your first reveal.";
  $("#connection-dialog").showModal();
}

function connectionChanged() {
  resultsSummary = "";
  $("#community-empty").hidden = true;
  updateAccountButton();
  searches.clear();
  coordinates.clear();
  coordinates.connect(endpoint, state.token ? connectionId : "guest", false);
  activeSearch?.abort();
  state.generation++;
  state.busy = false;
  $("#search-button").disabled = false;
  $("#search-button span").textContent = "Search Pokémon";
  $(".results-section").setAttribute("aria-busy", "false");
  revealAccess.controller?.abort();
  revealAccess.generation++;
  revealAccess.controller = null;
  revealAccess.busy = false;
  revealAccess.retryAt = 0;
  revealAccess.issue = "";
  state.cards = [];
  $("#result-count").textContent = "0";
  $("#results-meta").textContent = "Connection changed";
  const empty = node("div", "empty-state");
  empty.append(node("h3", "", "Ready for a new search"), node("p", "", "Connection changed. Search again to get fresh encounters with your current access."));
  $("#results").replaceChildren(empty);
  announce("");
  updateRevealAccess();
}

let connectionCheck;
$("#connection-button").addEventListener("click", openConnection);
$("#setup-button").addEventListener("click", openConnection);
$("#provider-connect").addEventListener("click", openConnection);
$("#connection-dialog").addEventListener("close", () => {
  connectionCheck?.abort();
  $("#api-token").value = "";
});
$("#connection-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (connectionCheck) return;
  const controller = new AbortController();
  connectionCheck = controller;
  $("#save-connection").disabled = true;
  $("#clear-connection").disabled = true;
  $("#connection-form").setAttribute("aria-busy", "true");
  $("#connection-error").textContent = "";
  try {
    const nextEndpoint = normalizeEndpoint($("#api-endpoint").value, location.href);
    if (!nextEndpoint) throw new SearchError("Enter the URL of your API server.");
    const token = $("#api-token").value.trim().replace(/^Bearer\s+/i, "");
    if (/\s/.test(token) || token.length > 8192) throw new SearchError("Enter a provider token with no spaces or new lines (up to 8192 characters).");
    let tier = "";
    if (token) {
      $("#save-connection").textContent = "Verifying account…";
      const { data: account } = await requestApi("account", undefined, controller.signal, { endpoint: nextEndpoint, token });
      if (account?.authenticated !== true || !["free", "vip"].includes(account.tier)) throw new SearchError("The API server could not verify this provider account. Check the token and bridge deployment.");
      tier = account.tier;
    }
    if (controller.signal.aborted || !$("#connection-dialog").open) return;
    const changed = Boolean(username) || endpoint !== nextEndpoint || state.token !== token;
    const nextConnectionId = changed ? crypto.randomUUID() : connectionId;
    const nextExpiresAt = token ? Date.now() + REMEMBER_MS : 0;
    try { localStorage.setItem(CONNECTION_KEY, serializeConnection(nextEndpoint, token, nextConnectionId, nextExpiresAt || undefined)); }
    catch { throw new SearchError("This connection could not be saved. Browser storage may be full or blocked. Allow site storage and save again; your current connection has been kept."); }
    username = ""; favoriteSession = "";
    expiresAt = nextExpiresAt;
    updateAccountButton();
    endpoint = nextEndpoint;
    state.token = token;
    connectionId = nextConnectionId;
    accountTier = tier;
    if (changed || (token && revealAccess.issue === "auth")) connectionChanged();
    $("#connection-dialog").close();
    $("#api-token").value = "";
    $("#connection-notice").hidden = true;
    toast(token ? "Provider account verified and saved in this browser. Search again to use it." : "Guest connection saved. Provider limits still apply.");
  } catch (error) {
    if (!controller.signal.aborted) $("#connection-error").textContent = error instanceof SearchError ? error.message : "Could not save this connection. Try again.";
  } finally {
    if (connectionCheck === controller) connectionCheck = null;
    $("#save-connection").disabled = false;
    $("#clear-connection").disabled = false;
    $("#save-connection").textContent = "Save connection";
    $("#connection-form").setAttribute("aria-busy", "false");
  }
});
$("#clear-connection").addEventListener("click", () => {
  username = ""; favoriteSession = ""; expiresAt = 0;
  state.token = ""; endpoint = "";
  accountTier = "";
  connectionChanged();
  let removed = true;
  for (const key of [CONNECTION_KEY, "pogo-api-endpoint"]) {
    try { localStorage.removeItem(key); } catch { removed = false; }
  }
  $("#api-endpoint").value = "";
  $("#api-token").value = "";
  $("#connection-notice").hidden = false;
  if (!removed) {
    $("#provider-account-state").textContent = "Disconnected for this tab.";
    $("#connection-error").textContent = "Could not remove the saved connection because browser storage is blocked. Allow site storage and tap Disconnect again, or clear this site's data in your browser settings.";
    return;
  }
  $("#connection-dialog").close();
  toast("Disconnected. Saved token removed from this browser.");
});
window.addEventListener("storage", event => {
  if (event.key !== CONNECTION_KEY && event.key !== null) return;
  let connection;
  try { connection = parseSavedConnection(localStorage.getItem(CONNECTION_KEY)); }
  catch { connection = null; }
  profileCheck?.abort();
  $("#account-dialog").close();
  username = connection?.username || "";
  favoriteSession = connection?.favoriteSession || "";
  expiresAt = connection?.expiresAt || 0;
  const nextEndpoint = connection?.endpoint || endpoint;
  const token = connection?.token || "";
  if (endpoint === nextEndpoint && state.token === token && (!token || connectionId === connection?.id)) { updateAccountButton(); return; }
  connectionCheck?.abort();
  endpoint = nextEndpoint;
  state.token = token;
  connectionId = connection?.id || crypto.randomUUID();
  accountTier = "";
  connectionChanged();
  $("#connection-dialog").close();
  $("#connection-notice").hidden = Boolean(endpoint);
  toast("Saved connection changed in another tab. Search again to use the current account.");
});
function updateAccountButton() {
  const scope = username + "/" + favoriteSession;
  if (presetScope !== scope) {
    presetScope = scope;
    $("#pokemon-preset-dialog").close();
    readPokemonPresets();
  }
  $("#account-button").textContent = username ? "Account" : "Sign in";
}

function signOut() {
  // Clear memory even if storage is blocked. Never erase a newer tab's login.
  let removed = true;
  try {
    const raw = localStorage.getItem(CONNECTION_KEY);
    if (raw && JSON.parse(raw).id === connectionId) localStorage.removeItem(CONNECTION_KEY);
  } catch { removed = false; }
  state.token = ""; username = ""; favoriteSession = ""; expiresAt = 0; accountTier = "";
  connectionId = crypto.randomUUID();
  connectionChanged();
  $("#api-token").value = "";
  $("#account-dialog").close();
  $("#connection-dialog").close();
  return removed;
}

function expireConnection() {
  if (!expiresAt || Date.now() < expiresAt) return false;
  signOut();
  announce("Your 30-day saved access has ended. Sign in and replace your provider token to continue with your account.");
  return true;
}

let profileCheck;
function updateAccountMode() {
  const save = $("#account-mode").value === "save";
  $("#account-token-field").hidden = !save;
  $("#account-token").disabled = !save;
  $("#account-password").autocomplete = save ? "new-password" : "current-password";
  $("#account-submit").textContent = save ? "Save account token" : "Sign in";
  $("#account-error").textContent = "";
}
$("#account-button").addEventListener("click", () => {
  expireConnection();
  profileCheck?.abort();
  profileCheck = null;
  $("#account-submit").disabled = false;
  $("#account-password").value = "";
  $("#account-token").value = "";
  $("#account-mode").value = "login";
  $("#account-name").value = username;
  $("#account-logout").hidden = !username;
  $("#account-status").textContent = username ? `Signed in as ${username}. Token saved until ${new Date(expiresAt).toLocaleDateString()}.` : "Sign in to use your saved search token on this device. New here? Choose Create account and save your provider token once for up to 30 days.";
  updateAccountMode();
  $("#account-dialog").showModal();
});
$("#account-mode").addEventListener("change", updateAccountMode);
$("#account-dialog").addEventListener("close", () => {
  // A queued close event may arrive after the dialog has already reopened.
  if ($("#account-dialog").open) return;
  profileCheck?.abort();
  $("#account-password").value = "";
  $("#account-token").value = "";
});
$("#account-logout").addEventListener("click", () => {
  toast(signOut() ? "Signed out on this device." : "Signed out in this tab. Clear site data to remove the saved login.");
});
$("#account-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (profileCheck) return;
  const controller = new AbortController();
  profileCheck = controller;
  const save = $("#account-mode").value === "save";
  $("#account-submit").disabled = true;
  $("#account-error").textContent = save ? "Saving account…" : "Signing in…";
  try {
    const server = normalizeEndpoint(window.POGO_CONFIG?.apiEndpoint || "", location.href);
    if (!server) throw new Error("No account server configured.");
    const ownToken = $("#account-token").value.trim().replace(/^Bearer\s+/i, "") || (endpoint === server ? state.token : "");
    if (save && (!ownToken || ownToken.length > 8192 || /\s/.test(ownToken))) throw new Error("Enter your own provider token to create or update this account.");
    const { name, proof, key } = await accountKeys($("#account-name").value, $("#account-password").value);
    const envelope = save ? await sealToken(key, ownToken) : undefined;
    if (controller.signal.aborted) return;
    const { data } = await requestApi(save ? "profile/save" : "profile/login", { name, proof, envelope }, controller.signal, { endpoint: server, token: save ? ownToken : "" });
    const token = save ? ownToken : await openToken(key, data);
    if (controller.signal.aborted) return;
    const id = crypto.randomUUID();
    const record = serializeConnection(server, token, id, data.expiresAt, name, data.favoriteSession);
    if (!token || !Number.isSafeInteger(data.expiresAt)) throw new Error("The account service returned an invalid login.");
    try { localStorage.setItem(CONNECTION_KEY, record); }
    catch { throw new Error("The account token exists, but this browser could not remember your login. Allow site storage and sign in again."); }
    state.token = token; endpoint = server; expiresAt = data.expiresAt; username = name; favoriteSession = data.favoriteSession || ""; connectionId = id; accountTier = "";
    connectionChanged();
    $("#connection-notice").hidden = true;
    $("#account-dialog").close();
    toast(`Signed in as ${name}.`);
  } catch (error) {
    if (!controller.signal.aborted) $("#account-error").textContent = error.status === 401 || error.status === 403 ?
      (save ? "Could not save. Check the provider token and, for an existing username, its password." : "Incorrect username or password.") :
      error.status === 410 ? "Your saved token expired. Choose Create account or replace token, then save a fresh token with the same login." :
      error.status === 503 || error.status === 404 ? "Account storage is unavailable on this bridge. Try again later or use connection settings on this device." :
      error instanceof DOMException ? "Could not unlock this account token." : error.message;
  } finally {
    if (profileCheck === controller) { profileCheck = null; $("#account-submit").disabled = false; }
  }
});
$("#manual-copy").addEventListener("click", async () => { if (await copyCoordinates($("#manual-coords").value)) $("#copy-dialog").close(); });
$("#connection-notice").hidden = Boolean(endpoint);
$("#pokemon-picker").disabled = true;
$("#forms-picker").disabled = true;
updateGroups();
loadCatalog();
updateAccountButton();
setInterval(() => {
  expireConnection();
  updateRevealAccess();
  if ($("#community-day").checked && lastWindowMinute !== Math.floor(Date.now() / 60000)) updateCommunityWindow();
}, 1000);
