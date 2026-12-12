// Pure event-calendar logic: feed validation, local/global time windows and grouping.
// Source: ScrapedDuck's public JSON mirror of the LeekDuck event calendar.
import { safeImageUrl } from "./sprites.mjs";

const BASE = "https://raw.githubusercontent.com/bigfoott/ScrapedDuck/data/";
export const FEEDS = Object.freeze({
  events: `${BASE}events.min.json`,
  raids: `${BASE}raids.min.json`,
  eggs: `${BASE}eggs.min.json`,
  research: `${BASE}research.min.json`,
  rocket: `${BASE}rocketLineups.min.json`,
});
export const HOUR = 3600000;
// A local-time event starts first at UTC+14 (Line Islands) and ends last at UTC−12.
export const EARLIEST_OFFSET = 14 * HOUR;
export const LATEST_OFFSET = 12 * HOUR;
const LIMITS = { events: 1000, list: 200, text: 600 };

export const TYPE_META = Object.freeze({
  "community-day": { label: "Community Day", tone: "green", icon: "★" },
  "pokemon-spotlight-hour": { label: "Spotlight Hour", tone: "yellow", icon: "◉" },
  "raid-hour": { label: "Raid Hour", tone: "red", icon: "⬢" },
  "raid-day": { label: "Raid Day", tone: "red", icon: "⬢" },
  "raid-battles": { label: "Raid Battles", tone: "red", icon: "⬢" },
  "raid-weekend": { label: "Raid Weekend", tone: "red", icon: "⬢" },
  "elite-raids": { label: "Elite Raids", tone: "red", icon: "⬢" },
  "max-battles": { label: "Max Battles", tone: "pink", icon: "✦" },
  "max-mondays": { label: "Max Monday", tone: "pink", icon: "✦" },
  "go-battle-league": { label: "GO Battle League", tone: "purple", icon: "⚔" },
  "pokemon-go-tour": { label: "GO Tour", tone: "gold", icon: "✈" },
  "pokemon-go-fest": { label: "GO Fest", tone: "gold", icon: "✈" },
  "safari-zone": { label: "Safari Zone", tone: "gold", icon: "✈" },
  "city-safari": { label: "City Safari", tone: "gold", icon: "✈" },
  "wild-area": { label: "Wild Area", tone: "gold", icon: "✈" },
  "research": { label: "Research", tone: "blue", icon: "✎" },
  "timed-research": { label: "Timed Research", tone: "blue", icon: "✎" },
  "special-research": { label: "Special Research", tone: "blue", icon: "✎" },
  "research-breakthrough": { label: "Research Breakthrough", tone: "blue", icon: "✎" },
  "research-day": { label: "Research Day", tone: "blue", icon: "✎" },
  "choose-your-path": { label: "Choose Your Path", tone: "blue", icon: "⇄" },
  "go-pass": { label: "GO Pass", tone: "teal", icon: "▣" },
  "season": { label: "Season", tone: "teal", icon: "◐" },
  "event": { label: "Event", tone: "accent", icon: "✧" },
});
export const typeMeta = (type, heading = "") => TYPE_META[type] || { label: heading || "Event", tone: "accent", icon: "✧" };

const clip = (value, max = LIMITS.text) => typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
const list = value => Array.isArray(value) ? value.slice(0, LIMITS.list) : [];
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
// Feed text may contain markup. It is only ever displayed as text, never as HTML.
export function plainText(value, max = LIMITS.text) {
  if (typeof value !== "string") return "";
  const stripped = value.replace(/<[^>]*>/g, " ").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code) => {
    if (code[0] !== "#") return ENTITIES[code.toLowerCase()] ?? match;
    const point = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : Number(code.slice(1));
    return Number.isInteger(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : "";
  });
  return clip(stripped, max);
}

export function safeEventLink(value) {
  if (typeof value !== "string") return "";
  try {
    const url = new URL(value);
    return url.protocol === "https:" && (url.hostname === "leekduck.com" || url.hostname.endsWith(".leekduck.com")) ? url.href : "";
  } catch { return ""; }
}

// Times without a zone are local wall-clock times in every time zone (LeekDuck convention).
export function parseEventTime(value) {
  if (typeof value !== "string") return null;
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})?$/);
  if (!match) return null;
  const [, y, mo, d, h, mi, s = "0", zone] = match;
  const parts = [Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)];
  const wall = Date.UTC(...parts);
  const check = new Date(wall);
  if (check.getUTCMonth() !== parts[1] || check.getUTCDate() !== parts[2] || parts[3] > 23 || parts[4] > 59) return null;
  if (!zone) return { local: true, wall, parts };
  if (zone === "Z") return { local: false, wall, instant: wall, parts };
  const sign = zone[0] === "-" ? -1 : 1;
  const [oh, om] = [Number(zone.slice(1, 3)), Number(zone.slice(-2))];
  return { local: false, wall, instant: wall - sign * (oh * 60 + om) * 60000, parts };
}

// The instant a wall-clock time happens in the viewer's time zone.
export const localInstant = time => time.local ? new Date(...time.parts).getTime() : time.instant;

function pokemonEntries(items, shinyNames = new Set()) {
  const seen = new Set();
  const out = [];
  for (const item of list(items)) {
    const name = clip(item?.name ?? item?.text, 80);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push({ name, image: safeImageUrl(item.image), shiny: item.canBeShiny === true || shinyNames.has(name.toLowerCase()) });
  }
  return out;
}

const rewards = items => list(items).map(item => ({ text: clip(item?.text ?? item?.name, 80), image: safeImageUrl(item?.image) })).filter(r => r.text || r.image);

export function raidTier(text = "") {
  const value = String(text).toLowerCase();
  if (/shadow/.test(value)) return /1-star|1 star/.test(value) ? "shadow1" : /3-star|3 star/.test(value) ? "shadow3" : "shadow5";
  if (/elite/.test(value)) return "elite";
  if (/max|dynamax|gigantamax/.test(value)) return "max";
  if (/super mega|primal/.test(value)) return "primal";
  if (/mega/.test(value)) return "mega";
  const star = value.match(/([1-6])[- ]star/);
  if (star) return star[1];
  if (/raid hour|legendary/.test(value)) return "5";
  return "";
}
export const RAID_TIERS = Object.freeze({
  1: "1-Star", 3: "3-Star", 5: "5-Star", 6: "6-Star", mega: "Mega", primal: "Primal / Super Mega", elite: "Elite",
  shadow1: "Shadow 1-Star", shadow3: "Shadow 3-Star", shadow5: "Shadow 5-Star", max: "Max Battle",
});
const TIER_ORDER = ["1", "3", "5", "6", "mega", "primal", "elite", "shadow1", "shadow3", "shadow5", "max"];

export function normalizeEvent(raw) {
  if (!raw || typeof raw !== "object") return null;
  const name = plainText(raw.name, 200);
  const id = clip(raw.eventID, 200) || name;
  if (!name || !id) return null;
  const type = /^[a-z0-9-]{1,60}$/.test(raw.eventType) ? raw.eventType : "event";
  const extra = raw.extraData && typeof raw.extraData === "object" ? raw.extraData : {};
  const cd = extra.communityday || {};
  const raid = extra.raidbattles || {};
  const spotlight = extra.spotlight || {};
  const breakthrough = extra.breakthrough || {};
  const shinyNames = new Set([...list(cd.shinies), ...list(raid.shinies)].map(item => clip(item?.name, 80).toLowerCase()).filter(Boolean));
  const pokemon = pokemonEntries([...list(cd.spawns), ...list(raid.bosses), ...list(spotlight.list?.length ? spotlight.list : spotlight.name ? [spotlight] : []), ...list(breakthrough.list?.length ? breakthrough.list : breakthrough.name ? [breakthrough] : [])], shinyNames);
  const bonuses = list(cd.bonuses).map(b => ({ text: plainText(b?.text, 200), image: safeImageUrl(b?.image) })).filter(b => b.text);
  if (plainText(spotlight.bonus, 200)) bonuses.push({ text: plainText(spotlight.bonus, 200), image: "" });
  const research = list(cd.specialresearch).map(step => ({
    name: plainText(step?.name, 160),
    tasks: list(step?.tasks).map(task => ({ text: plainText(task?.text, 200), reward: rewards([task?.reward])[0] || null })).filter(task => task.text),
    rewards: rewards(step?.rewards),
  })).filter(step => step.name || step.tasks.length);
  const start = parseEventTime(raw.start);
  const end = parseEventTime(raw.end);
  // Without a valid start and end the event is still listed, as "date to be announced".
  const dated = Boolean(start && end && start.local === end.local && end.wall >= start.wall);
  return {
    id, name, type,
    heading: plainText(raw.heading, 80),
    link: safeEventLink(raw.link),
    image: safeImageUrl(raw.image),
    start: dated ? start : null,
    end: dated ? end : null,
    pokemon,
    shinies: pokemonEntries([...list(cd.shinies), ...list(raid.shinies)]),
    bonuses,
    disclaimers: list(cd.bonusDisclaimers).map(text => plainText(text, 400)).filter(Boolean),
    research,
    promoCodes: list(extra.promocodes).map(code => clip(code, 60)).filter(code => /^[A-Za-z0-9_-]+$/.test(code)),
    raidTier: /raid|max/.test(type) || raid.bosses ? raidTier(`${type.replace("raid-hour", "raid hour")} ${name}`) : "",
    hasSpawns: extra.generic?.hasSpawns === true,
    hasFieldResearch: extra.generic?.hasFieldResearchTasks === true,
  };
}

export function normalizeEvents(raw) {
  if (!Array.isArray(raw)) throw new Error("The event calendar has an unexpected format.");
  const seen = new Set();
  const events = [];
  for (const item of raw.slice(0, LIMITS.events)) {
    const event = normalizeEvent(item);
    if (!event || seen.has(event.id)) continue;
    seen.add(event.id);
    events.push(event);
  }
  return events;
}

// Community Days list one span (e.g. Sat 14:00 → Sun 17:00) but run 14:00–17:00 each day.
export function eventSessions(event) {
  const { start, end } = event;
  if (!start || !end) return [];
  const [y, mo, d, sh, sm] = start.parts;
  const [, , , eh, em] = end.parts;
  const days = Math.round((Date.UTC(...end.parts.slice(0, 3)) - Date.UTC(y, mo, d)) / 86400000);
  const daily = event.type === "community-day" && start.local && days >= 1 && days <= 7 && eh * 60 + em > sh * 60 + sm;
  if (!daily) return [{ start, end }];
  return Array.from({ length: days + 1 }, (_, i) => {
    const day = new Date(Date.UTC(y, mo, d + i));
    const make = (h, m) => parseEventTime(`${day.toISOString().slice(0, 10)}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`);
    return { start: make(sh, sm), end: make(eh, em) };
  });
}

// status: live (in the viewer's zone), elsewhere (local-time event live in another
// zone right now), upcoming, ended, or tba when the calendar has no dates yet.
export function eventTiming(event, now = Date.now()) {
  const sessions = eventSessions(event);
  if (!sessions.length) return { status: "tba", sessions };
  const windows = sessions.map(s => {
    const startsAt = localInstant(s.start);
    const endsAt = localInstant(s.end);
    return { startsAt, endsAt, globalStart: s.start.local ? s.start.wall - EARLIEST_OFFSET : startsAt, globalEnd: s.end.local ? s.end.wall + LATEST_OFFSET : endsAt };
  });
  const first = windows[0];
  const last = windows.at(-1);
  const current = windows.find(w => w.startsAt <= now && now < w.endsAt);
  const next = windows.find(w => w.startsAt > now);
  const elsewhere = windows.find(w => w.globalStart <= now && now < w.globalEnd);
  const base = { sessions: windows, local: sessions[0].start.local, startsAt: first.startsAt, endsAt: last.endsAt, daily: windows.length > 1 };
  if (current) return { ...base, status: "live", until: current.endsAt, next: next?.startsAt };
  if (elsewhere) return { ...base, status: "elsewhere", next: next?.startsAt, until: elsewhere.globalEnd };
  if (next) return { ...base, status: "upcoming", next: next.startsAt };
  return { ...base, status: "ended" };
}

export function formatDuration(ms) {
  if (ms > 0 && ms <= 300000) {
    const seconds = Math.ceil(ms / 1000);
    return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
  }
  const minutes = Math.max(0, Math.ceil(ms / 60000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h ${minutes % 60 ? `${minutes % 60}m` : ""}`.trim();
  return `${Math.floor(hours / 24)}d ${hours % 24 ? `${hours % 24}h` : ""}`.trim();
}

export function eventCountdown(timing) {
  switch (timing.status) {
    case "live": return { label: "Live · ends in", deadline: timing.until };
    case "elsewhere": return timing.next
      ? { label: "Live in other time zones · starts here in", deadline: timing.next }
      : { label: "Ended here · live in other time zones for", deadline: timing.until };
    case "upcoming": return { label: "Starts in", deadline: timing.next };
    case "ended": return { label: "Ended" };
    default: return { label: "Date to be announced" };
  }
}

export function statusText(timing, now = Date.now()) {
  const { label, deadline } = eventCountdown(timing);
  return deadline == null ? label : label + " " + formatDuration(deadline - now);
}

const dayKey = ms => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

// Every event lands in exactly one section; none are dropped.
export function groupEvents(events, now = Date.now()) {
  const live = [], upcoming = new Map(), tba = [], ended = [];
  const timed = events.map(event => ({ event, timing: eventTiming(event, now) }));
  for (const item of timed) {
    if (item.timing.status === "live" || item.timing.status === "elsewhere") live.push(item);
    else if (item.timing.status === "tba") tba.push(item);
    else if (item.timing.status === "ended") ended.push(item);
  }
  const future = timed.filter(item => item.timing.status === "upcoming").sort((a, b) => a.timing.next - b.timing.next || a.event.name.localeCompare(b.event.name));
  for (const item of future) {
    const key = dayKey(item.timing.next);
    if (!upcoming.has(key)) upcoming.set(key, []);
    upcoming.get(key).push(item);
  }
  live.sort((a, b) => (a.timing.status === "live" ? 0 : 1) - (b.timing.status === "live" ? 0 : 1) || a.timing.until - b.timing.until || a.event.name.localeCompare(b.event.name));
  return { live, upcoming, tba, ended, total: events.length };
}

const FEATURED = ["community-day", "pokemon-go-tour", "pokemon-go-fest", "raid-day", "research-day", "event"];
export function featuredEvent(groups) {
  const rank = item => { const index = FEATURED.indexOf(item.event.type); return index < 0 ? 99 : index; };
  const pick = items => items.filter(item => rank(item) < 99 && (item.event.pokemon.length || item.event.bonuses.length)).sort((a, b) => rank(a) - rank(b))[0];
  return pick(groups.live) || pick([...groups.upcoming.values()].flat().slice(0, 25)) || null;
}

export function normalizeRaids(raw) {
  if (!Array.isArray(raw)) throw new Error("Raid bosses have an unexpected format.");
  const groups = new Map();
  for (const item of raw.slice(0, 500)) {
    const name = clip(item?.name, 80);
    if (!name) continue;
    const tierLabel = clip(item.tier, 60);
    const tier = raidTier(tierLabel) || "other";
    const cp = item.combatPower || {};
    const range = r => Number.isFinite(r?.min) && Number.isFinite(r?.max) ? `${r.min}–${r.max}` : "";
    if (!groups.has(tier)) groups.set(tier, { tier, label: RAID_TIERS[tier] || tierLabel || "Other", bosses: [] });
    groups.get(tier).bosses.push({
      name, image: safeImageUrl(item.image), shiny: item.canBeShiny === true,
      types: list(item.types).map(t => ({ name: clip(t?.name, 20), image: safeImageUrl(t?.image) })).filter(t => t.name),
      weather: list(item.boostedWeather).map(w => ({ name: clip(w?.name, 20), image: safeImageUrl(w?.image) })).filter(w => w.name),
      cp: range(cp.normal), boosted: range(cp.boosted),
    });
  }
  return [...groups.values()].sort((a, b) => (TIER_ORDER.indexOf(a.tier) + 1 || 99) - (TIER_ORDER.indexOf(b.tier) + 1 || 99));
}

export function normalizeEggs(raw) {
  if (!Array.isArray(raw)) throw new Error("Egg pools have an unexpected format.");
  const groups = new Map();
  for (const item of raw.slice(0, 500)) {
    const name = clip(item?.name, 80);
    const km = Number.parseInt(item?.eggType, 10);
    if (!name || !Number.isFinite(km) || km <= 0 || km > 100) continue;
    const key = `${km}${item.isAdventureSync ? "-as" : ""}${item.isGiftExchange ? "-gift" : ""}${item.isRouteGift ? "-route" : ""}`;
    if (!groups.has(key)) groups.set(key, { key, km, label: `${km} km`, note: item.isAdventureSync ? "Adventure Sync rewards" : item.isGiftExchange ? "From gifts" : item.isRouteGift ? "Route gifts" : "", pokemon: [] });
    groups.get(key).pokemon.push({ name, image: safeImageUrl(item.image), shiny: item.canBeShiny === true, regional: item.isRegional === true, rarity: Number.isInteger(item.rarity) ? Math.min(5, Math.max(1, item.rarity)) : 0 });
  }
  return [...groups.values()].sort((a, b) => a.km - b.km || a.key.localeCompare(b.key));
}

export function normalizeResearch(raw) {
  if (!Array.isArray(raw)) throw new Error("Field research has an unexpected format.");
  return raw.slice(0, 500).map(item => ({
    text: plainText(item?.text, 200), type: clip(item?.type, 30),
    rewards: list(item?.rewards).map(r => ({ name: clip(r?.name, 80), image: safeImageUrl(r?.image), shiny: r?.canBeShiny === true, quantity: Number.isInteger(r?.quantity) && r.quantity > 1 ? r.quantity : 0 })).filter(r => r.name || r.image),
  })).filter(task => task.text && task.rewards.length);
}

export function normalizeRocket(raw) {
  if (!Array.isArray(raw)) throw new Error("Team GO Rocket lineups have an unexpected format.");
  const slot = items => list(items).map(p => ({ name: clip(p?.name, 80), image: safeImageUrl(p?.image), shiny: p?.canBeShiny === true, encounter: p?.isEncounter === true })).filter(p => p.name);
  return raw.slice(0, 200).map(item => ({ name: clip(item?.name, 80), title: clip(item?.title, 80), type: clip(item?.type, 20), slots: [slot(item?.firstPokemon), slot(item?.secondPokemon), slot(item?.thirdPokemon)] })).filter(item => item.name && item.slots.some(s => s.length));
}
