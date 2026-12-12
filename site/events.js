import { countdownTone } from "./countdown.mjs";
import { FEEDS, normalizeEvents, normalizeRaids, normalizeEggs, normalizeResearch, normalizeRocket, groupEvents, eventTiming, featuredEvent, eventCountdown, formatDuration, typeMeta, RAID_TIERS } from "./events-core.mjs";
import { spriteImage, iconCandidates } from "./sprites.mjs";
import { hatchEgg, raidEgg } from "./egg-icons.mjs";

const CACHE_KEY = "pogo-events-cache-v1";
const FRESH_MS = 30 * 60000;
const STALE_MS = 7 * 86400000;
const $ = selector => document.querySelector(selector);
const state = { feeds: {}, savedAt: 0, events: [], filter: "all", query: "", statuses: "", loading: null, lastRender: 0 };

function node(tag, className = "", text = "") {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== "") element.textContent = text;
  return element;
}
const initials = name => name.replace(/^(Mega|Shadow|Dynamax|Gigantamax|Alolan|Galarian|Hisuian|Paldean|Primal)\s+/i, "").slice(0, 2);

function notice(message, kind = "") {
  const box = $("#events-notice");
  box.textContent = message;
  box.className = `notice ${kind}`;
  box.hidden = !message;
}

// One Pokémon: artwork next to its name, plus a shiny marker when available.
function monChip(mon, { big = false, extra = "" } = {}) {
  const chip = node("li", `mon${big ? " mon-big" : ""}${mon.shiny ? " is-shiny" : ""}`);
  chip.append(spriteImage(iconCandidates(mon.image), { size: big ? 56 : 32, label: initials(mon.name), className: "mon-img" }));
  const label = node("span", "mon-name", mon.name);
  chip.append(label);
  if (mon.shiny) { const s = node("span", "shiny-mark", "✨"); s.title = "Shiny available"; s.setAttribute("aria-label", "shiny available"); chip.append(s); }
  if (extra) chip.append(node("small", "mon-extra", extra));
  return chip;
}

const dateFormat = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const dayHeading = new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" });
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();

function whenText(timing) {
  if (timing.status === "tba") return "Date to be announced";
  const zone = timing.local ? "local time" : "your time";
  const { startsAt, endsAt } = timing;
  if (timing.daily) {
    const first = timing.sessions[0];
    return `${dateFormat.format(startsAt)} – ${dateFormat.format(endsAt)} · ${timeFormat.format(first.startsAt)} – ${timeFormat.format(first.endsAt)} ${zone}, each day`;
  }
  if (sameDay(startsAt, endsAt)) return `${dateFormat.format(startsAt)} · ${timeFormat.format(startsAt)} – ${timeFormat.format(endsAt)} ${zone}`;
  return `${dateFormat.format(startsAt)}, ${timeFormat.format(startsAt)} → ${dateFormat.format(endsAt)}, ${timeFormat.format(endsAt)} ${zone}`;
}

function paintTimer(timer, now) {
  const left = Number(timer.dataset.deadline) - now;
  const text = formatDuration(left);
  if (timer.textContent !== text) timer.textContent = text;
  timer.dataset.tone = countdownTone(left);
}

function statusPill(timing) {
  const { label, deadline } = eventCountdown(timing);
  const pill = node("span", `event-status status-${timing.status}`, label);
  if (Number.isFinite(deadline)) {
    const timer = node("strong", "countdown-value");
    timer.dataset.deadline = deadline;
    paintTimer(timer, Date.now());
    pill.append(" ", timer);
  }
  return pill;
}

function typePill(event) {
  const meta = typeMeta(event.type, event.heading);
  return node("span", `type-pill tone-${meta.tone}`, `${meta.icon} ${meta.label}`);
}

function titleLink(event, tag = "h3") {
  const title = node(tag, "event-title");
  if (event.link) {
    const a = node("a", "", event.name);
    a.href = event.link; a.target = "_blank"; a.rel = "noopener noreferrer";
    title.append(a);
  } else title.textContent = event.name;
  return title;
}

function bonusList(bonuses, className = "bonus-row") {
  const ul = node("ul", className);
  for (const bonus of bonuses) {
    const li = node("li", "bonus");
    if (bonus.image) li.append(spriteImage([bonus.image], { size: 22, label: "✦", className: "bonus-img" }));
    li.append(node("span", "", bonus.text));
    ul.append(li);
  }
  return ul;
}

function researchSteps(steps) {
  const box = node("ol", "research-steps");
  for (const step of steps) {
    const li = node("li", "research-step");
    li.append(node("strong", "", step.name));
    const tasks = node("ul", "step-tasks");
    for (const task of step.tasks) {
      const row = node("li", "", task.text);
      if (task.reward) row.append(rewardChip(task.reward));
      tasks.append(row);
    }
    li.append(tasks);
    if (step.rewards.length) {
      const rewards = node("div", "step-rewards");
      rewards.append(node("small", "", "Rewards"), ...step.rewards.map(rewardChip));
      li.append(rewards);
    }
    box.append(li);
  }
  return box;
}

function rewardChip(reward) {
  const chip = node("span", "reward");
  if (reward.image) chip.append(spriteImage([reward.image], { size: 24, label: "", className: "reward-img" }));
  chip.append(node("span", "", reward.text));
  return chip;
}

function eventDetails(event, { bonuses = false } = {}) {
  const parts = [];
  if (bonuses && event.bonuses.length > 3) {
    const box = node("div", "detail-block");
    box.append(node("h4", "", "All bonuses"), bonusList(event.bonuses));
    parts.push(box);
  }
  if (event.shinies.length) {
    const box = node("div", "detail-block");
    box.append(node("h4", "", "Shinies"), monList(event.shinies.map(mon => ({ ...mon, shiny: true }))));
    parts.push(box);
  }
  if (event.research.length) {
    const box = node("div", "detail-block");
    box.append(node("h4", "", "Special research"), researchSteps(event.research));
    parts.push(box);
  }
  if (event.disclaimers.length) {
    const box = node("div", "detail-block");
    box.append(node("h4", "", "Notes"));
    for (const text of event.disclaimers) box.append(node("p", "disclaimer", text));
    parts.push(box);
  }
  if (event.promoCodes.length) {
    const box = node("div", "detail-block");
    box.append(node("h4", "", "Promo codes"));
    for (const code of event.promoCodes) box.append(node("code", "promo", code));
    parts.push(box);
  }
  if (!parts.length) return null;
  const details = node("details", "event-details");
  details.append(node("summary", "", "Details"), ...parts);
  return details;
}

function monList(mons, options) {
  const ul = node("ul", "mon-row");
  ul.append(...mons.map(mon => monChip(mon, options)));
  return ul;
}

function eventCard({ event, timing }) {
  const meta = typeMeta(event.type, event.heading);
  const card = node("li", `event-card tone-${meta.tone}`);
  card.dataset.id = event.id;
  if (event.image) {
    const thumb = spriteImage([event.image], { size: 96, label: meta.icon, className: "event-thumb" });
    thumb.width = 112; thumb.height = 63;
    card.append(thumb);
  } else card.append(node("span", "event-thumb sprite-fallback", meta.icon));
  const body = node("div", "event-body");
  const top = node("div", "event-top");
  top.append(typePill(event), statusPill(timing));
  body.append(top, titleLink(event), node("p", "event-when", whenText(timing)));
  if (event.pokemon.length) {
    const row = monList(event.pokemon);
    if (event.raidTier) row.prepend(tierEggItem(event.raidTier));
    body.append(row);
  } else if (event.raidTier) {
    const row = node("ul", "mon-row");
    row.append(tierEggItem(event.raidTier));
    body.append(row);
  }
  if (event.bonuses.length) {
    // Keep list cards compact: the first bonuses inline, the full list in Details.
    const row = bonusList(event.bonuses.slice(0, 3));
    if (event.bonuses.length > 3) row.append(node("li", "bonus bonus-more", `+${event.bonuses.length - 3} more in Details`));
    body.append(row);
  }
  const flags = [event.hasSpawns ? "Event spawns" : "", event.hasFieldResearch ? "Event field research" : ""].filter(Boolean);
  if (flags.length && !event.pokemon.length) body.append(node("p", "event-flags", flags.join(" · ")));
  const details = eventDetails(event, { bonuses: true });
  if (details) body.append(details);
  card.append(body);
  return card;
}

function tierEggItem(tier) {
  const li = node("li", "mon tier-egg");
  const label = `${RAID_TIERS[tier] || "Raid"} ${tier === "max" ? "" : "raid"}`.trim();
  li.append(raidEgg(tier, 32, label), node("span", "mon-name", RAID_TIERS[tier] || "Raid"));
  return li;
}

function dateTile(ms) {
  const tile = node("span", "date-tile");
  const d = new Date(ms);
  tile.append(node("b", "", String(d.getDate())), node("small", "", d.toLocaleString(undefined, { month: "short" }).toUpperCase()));
  return tile;
}

function renderFeatured(item) {
  const box = $("#featured");
  if (!item) { box.hidden = true; box.replaceChildren(); delete box.dataset.id; return; }
  const { event, timing } = item;
  box.dataset.id = event.id;
  const meta = typeMeta(event.type, event.heading);
  box.className = `featured tone-${meta.tone}`;
  const head = node("div", "hero-head");
  const tiles = node("div", "date-tiles");
  if (timing.status !== "tba") {
    tiles.append(dateTile(timing.startsAt));
    if (!sameDay(timing.startsAt, timing.endsAt)) tiles.append(node("span", "tile-arrow", "›"), dateTile(timing.endsAt));
  }
  const text = node("div", "hero-text");
  const top = node("div", "event-top");
  top.append(typePill(event), statusPill(timing));
  text.append(top, titleLink(event, "h2"), node("p", "hero-when", whenText(timing)));
  head.append(tiles, text);
  if (event.image) {
    const banner = spriteImage([event.image], { size: 200, label: "", className: "hero-banner" });
    banner.loading = "eager";
    banner.width = 240; banner.height = 135;
    head.append(banner);
  }
  const grid = node("div", "hero-grid");
  if (event.bonuses.length) {
    const block = node("div", "hero-block");
    block.append(node("h3", "", "Bonuses"), bonusList(event.bonuses, "bonus-grid"));
    grid.append(block);
  }
  if (event.pokemon.length) {
    const block = node("div", "hero-block");
    const heading = node("h3", "", "Featured Pokémon ");
    if (event.pokemon.some(mon => mon.shiny)) heading.append(node("small", "", "✨ shiny available"));
    block.append(heading, monList(event.pokemon, { big: true }));
    grid.append(block);
  }
  box.replaceChildren(head, grid);
  const details = eventDetails(event);
  if (details) box.append(details);
  box.hidden = false;
}

function matches(item) {
  if (state.filter !== "all" && item.event.type !== state.filter) return false;
  if (!state.query) return true;
  const haystack = [item.event.name, item.event.heading, ...item.event.pokemon.map(p => p.name), ...item.event.shinies.map(p => p.name)].join(" ").toLowerCase();
  return haystack.includes(state.query);
}

function renderTypeFilters(events) {
  const counts = new Map();
  for (const event of events) counts.set(event.type, (counts.get(event.type) || 0) + 1);
  const buttons = [["all", `All · ${events.length}`], ...[...counts].sort((a, b) => b[1] - a[1]).map(([type, count]) => [type, `${typeMeta(type).icon} ${typeMeta(type, events.find(e => e.type === type)?.heading).label} · ${count}`])];
  if (!counts.has(state.filter)) state.filter = "all";
  $("#type-filters").replaceChildren(...buttons.map(([type, label]) => {
    const button = node("button", "type-filter", label);
    button.type = "button";
    button.dataset.type = type;
    button.setAttribute("aria-pressed", String(state.filter === type));
    return button;
  }));
}

function timingKey(event, timing) {
  return `${event.id}:${timing.status}:${eventCountdown(timing).deadline ?? ""}`;
}

function renderEvents(now = Date.now()) {
  const groups = groupEvents(state.events, now);
  state.statuses = groups.live.concat([...groups.upcoming.values()].flat(), groups.tba, groups.ended).map(item => timingKey(item.event, item.timing)).sort().join("|");
  state.lastRender = now;
  renderFeatured(featuredEvent(groups));
  const live = groups.live.filter(matches);
  $("#now-list").replaceChildren(...live.map(eventCard));
  $("#now-count").textContent = live.length;
  $("#nav-now").textContent = groups.live.length;
  $("#now-empty").hidden = live.length > 0;
  $("#now-empty").textContent = groups.live.length ? "No live events match this filter." : "No events are live right now.";
  const days = [];
  let upcomingCount = 0;
  for (const items of groups.upcoming.values()) {
    const shown = items.filter(matches);
    if (!shown.length) continue;
    upcomingCount += shown.length;
    const day = node("section", "day-group");
    const heading = node("h3", "day-heading");
    heading.append(dateTile(shown[0].timing.next), node("span", "", dayHeading.format(shown[0].timing.next)), node("span", "count-badge", String(shown.length)));
    const list = node("ol", "event-list");
    list.append(...shown.map(eventCard));
    day.append(heading, list);
    days.push(day);
  }
  $("#upcoming-list").replaceChildren(...days);
  $("#upcoming-count").textContent = upcomingCount;
  $("#nav-upcoming").textContent = [...groups.upcoming.values()].reduce((sum, items) => sum + items.length, 0);
  $("#upcoming-empty").hidden = upcomingCount > 0;
  const tba = groups.tba.concat(groups.ended).filter(matches);
  $("#tba").hidden = !tba.length;
  $("#tba-list").replaceChildren(...tba.map(eventCard));
  $("#tba-count").textContent = tba.length;
}

function renderRaids(groups) {
  $("#raids-count").textContent = groups.reduce((sum, group) => sum + group.bosses.length, 0);
  $("#raids-list").replaceChildren(...groups.map(group => {
    const box = node("section", "tier-card");
    const heading = node("h3", "tier-heading");
    heading.append(raidEgg(group.tier, 34, `${group.label} raid egg`), node("span", "", group.label), node("span", "count-badge", String(group.bosses.length)));
    const list = node("ul", "boss-list");
    for (const boss of group.bosses) {
      const li = node("li", "boss");
      li.append(spriteImage(iconCandidates(boss.image), { size: 44, label: initials(boss.name), className: "mon-img" }));
      const info = node("div", "boss-info");
      const name = node("span", "mon-name", boss.name);
      if (boss.shiny) { const s = node("span", "shiny-mark", "✨"); s.title = "Shiny available"; name.append(s); }
      const types = node("span", "boss-types");
      for (const type of boss.types) types.append(type.image ? spriteImage([type.image], { size: 16, alt: type.name, label: type.name[0], className: "type-img" }) : node("span", "", type.name));
      name.append(types);
      info.append(name);
      if (boss.cp) {
        const cp = node("span", "boss-cp", `CP ${boss.cp}`);
        if (boss.boosted) {
          const boosted = node("span", "boss-boosted");
          for (const weather of boss.weather) if (weather.image) boosted.append(spriteImage([weather.image], { size: 14, alt: weather.name, label: "", className: "weather-img" }));
          boosted.append(` ${boss.boosted}`);
          cp.append(" · ", boosted);
        }
        info.append(cp);
      }
      li.append(info);
      list.append(li);
    }
    box.append(heading, list);
    return box;
  }));
}

function renderEggs(groups) {
  $("#eggs-count").textContent = groups.reduce((sum, group) => sum + group.pokemon.length, 0);
  $("#eggs-list").replaceChildren(...groups.map(group => {
    const box = node("section", "tier-card");
    const heading = node("h3", "tier-heading");
    heading.append(hatchEgg(group.km, 34, `${group.label} egg`), node("span", "", group.label));
    if (group.note) heading.append(node("small", "", group.note));
    heading.append(node("span", "count-badge", String(group.pokemon.length)));
    const list = node("ul", "mon-row");
    list.append(...group.pokemon.map(mon => monChip(mon, { extra: mon.regional ? "Regional" : "" })));
    box.append(heading, list);
    return box;
  }));
}

function renderResearch(tasks) {
  $("#research-count").textContent = tasks.length;
  $("#research-list").replaceChildren(...tasks.map(task => {
    const li = node("li", "research-task");
    li.append(node("span", "task-text", task.text));
    li.append(monList(task.rewards.map(r => ({ name: r.quantity ? `${r.name} ×${r.quantity}` : r.name, image: r.image, shiny: r.shiny }))));
    return li;
  }));
}

function renderRocket(lineups) {
  $("#rocket-count").textContent = lineups.length;
  $("#rocket-list").replaceChildren(...lineups.map(lineup => {
    const li = node("li", "rocket-card");
    const head = node("div", "rocket-head");
    head.append(node("strong", "", lineup.name), node("small", "", [lineup.title, lineup.type].filter(Boolean).join(" · ")));
    const slots = node("div", "rocket-slots");
    lineup.slots.forEach((slot, index) => {
      const column = node("div", "rocket-slot");
      column.append(node("small", "", `Slot ${index + 1}`), monList(slot.map(mon => ({ ...mon }))));
      if (slot.some(mon => mon.encounter)) column.classList.add("is-encounter");
      slots.append(column);
    });
    li.append(head, slots);
    return li;
  }));
}

const NORMALIZE = { events: normalizeEvents, raids: normalizeRaids, eggs: normalizeEggs, research: normalizeResearch, rocket: normalizeRocket };
const RENDER = {
  events: events => { state.events = events; renderTypeFilters(events); renderEvents(); },
  raids: renderRaids, eggs: renderEggs, research: renderResearch, rocket: renderRocket,
};
const SECTION = { events: "#now-list", raids: "#raids-list", eggs: "#eggs-list", research: "#research-list", rocket: "#rocket-list" };

function render(feeds) {
  const failed = [];
  for (const name of Object.keys(FEEDS)) {
    if (!(name in feeds)) continue;
    try { RENDER[name](NORMALIZE[name](feeds[name])); }
    catch { failed.push(name); }
  }
  return failed;
}

function readCache() {
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE_KEY));
    if (cached && Number.isFinite(cached.savedAt) && cached.feeds && typeof cached.feeds === "object" && Date.now() - cached.savedAt < STALE_MS) return cached;
  } catch { /* Ignore unreadable cache. */ }
  return null;
}

async function fetchFeed(url, signal) {
  const response = await fetch(url, { signal, credentials: "omit", cache: "no-cache", referrerPolicy: "no-referrer" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function updateBadge() {
  const minutes = Math.round((Date.now() - state.savedAt) / 60000);
  $("#events-badge").textContent = state.savedAt ? `${state.events.length} events · updated ${minutes < 1 ? "just now" : minutes < 60 ? `${minutes}m ago` : `${Math.round(minutes / 60)}h ago`}` : "Loading calendar…";
}

async function load(force = false) {
  if (state.loading) return state.loading;
  const cached = readCache();
  if (cached && !state.savedAt) {
    const unreadable = render(cached.feeds);
    state.feeds = Object.fromEntries(Object.entries(cached.feeds).filter(([name]) => name in FEEDS && !unreadable.includes(name)));
    state.savedAt = cached.savedAt;
    updateBadge();
  }
  // A saved copy is reused only when it is recent and complete; a section that failed
  // earlier is fetched again instead of staying empty until the copy expires.
  const complete = Object.keys(FEEDS).every(name => name in state.feeds);
  if (!force && complete && Date.now() - state.savedAt < FRESH_MS) return;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  $("#events-refresh").disabled = true;
  $("#events-refresh").textContent = "Refreshing…";
  state.loading = (async () => {
    const names = Object.keys(FEEDS);
    const results = await Promise.allSettled(names.map(name => fetchFeed(FEEDS[name], controller.signal)));
    const fresh = {};
    results.forEach((result, i) => { if (result.status === "fulfilled") fresh[names[i]] = result.value; });
    const failedFetch = names.filter(name => !(name in fresh));
    const failedParse = render(fresh);
    const good = Object.fromEntries(Object.entries(fresh).filter(([name]) => !failedParse.includes(name)));
    if (Object.keys(good).length) {
      state.feeds = { ...state.feeds, ...good };
      state.savedAt = Date.now();
      try { localStorage.setItem(CACHE_KEY, JSON.stringify({ savedAt: state.savedAt, feeds: state.feeds })); } catch { /* Storage full or blocked: keep in memory. */ }
    }
    const problems = [...failedFetch, ...failedParse];
    for (const name of problems) {
      if (name in state.feeds) continue;
      const target = $(SECTION[name]);
      target.replaceChildren(node(target.tagName === "OL" || target.tagName === "UL" ? "li" : "p", "empty-state compact", "This section could not load. Tap Refresh to try again."));
    }
    // Back off after a failure instead of retrying on every 30-second tick.
    state.retryAt = problems.length ? Date.now() + 5 * 60000 : 0;
    notice(problems.length ? `${problems.length === names.length ? "The event calendar could not load" : `Some sections could not load (${problems.join(", ")})`}.${state.savedAt ? " Showing the last saved copy where available." : " Check your connection and tap Refresh."}` : "", problems.length ? "error" : "");
  })().finally(() => {
    clearTimeout(timer);
    state.loading = null;
    $("#events-refresh").disabled = false;
    $("#events-refresh").textContent = "↻ Refresh";
    updateBadge();
  });
  return state.loading;
}

function tick() {
  if (document.hidden) return;
  const now = Date.now();
  if (!state.events.length) {
    if (!state.loading && now >= (state.retryAt || 0)) load();
    return;
  }
  const statuses = state.events.map(event => timingKey(event, eventTiming(event, now))).sort().join("|");
  // A status boundary moves events between sections: rebuild. Otherwise just refresh countdown text.
  if (statuses !== state.statuses) renderEvents(now);
  else for (const timer of document.querySelectorAll(".event-status [data-deadline]")) paintTimer(timer, now);
  updateBadge();
  const incomplete = Object.keys(FEEDS).some(name => !(name in state.feeds));
  if ((incomplete || now - state.savedAt > FRESH_MS) && now >= (state.retryAt || 0)) load();
}

$("#type-filters").addEventListener("click", event => {
  const button = event.target.closest("[data-type]");
  if (!button) return;
  state.filter = button.dataset.type;
  for (const other of $("#type-filters").children) other.setAttribute("aria-pressed", String(other === button));
  renderEvents();
});
let queryTimer;
$("#event-search").addEventListener("input", () => {
  clearTimeout(queryTimer);
  queryTimer = setTimeout(() => { state.query = $("#event-search").value.trim().toLowerCase(); renderEvents(); }, 120);
});
$("#events-refresh").addEventListener("click", () => load(true));
document.addEventListener("visibilitychange", tick);
let nextCalendarCheck = Date.now() + 30000;
setInterval(() => {
  if (document.hidden) return;
  const now = Date.now();
  const timers = document.querySelectorAll(".event-status [data-deadline]");
  // Refresh group membership at the boundary, not on every one-second tick.
  if (now >= nextCalendarCheck || Array.from(timers).some(timer => Number(timer.dataset.deadline) <= now)) {
    nextCalendarCheck = now + 30000;
    tick();
    return;
  }
  for (const timer of timers) {
    if (Number(timer.dataset.deadline) - now <= 300000) paintTimer(timer, now);
  }
}, 1000);
load();
