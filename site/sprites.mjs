// Pokémon artwork URLs and a DOM helper with an ordered fallback chain.
// Species use small PokeAPI sprites (<1 KB); forms/costumes try the Pokémon GO
// icon from PokeMiners first, then fall back to the species sprite, then a
// Pokédex-number monogram. Every image is lazy and decoded off the main thread.
const POKEAPI = "https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/";
const GO_ICONS = "https://raw.githubusercontent.com/PokeMiners/pogo_assets/master/Images/Pokemon/Addressable%20Assets/";
const ALLOWED_HOSTS = new Set(["raw.githubusercontent.com", "cdn.leekduck.com", "leekduck.com"]);

export function pokemonSpriteUrls({ pokemon_id: id, form_suffix: form, shiny = false } = {}) {
  if (!Number.isInteger(id) || id < 1 || id > 9999) return [];
  const species = `${POKEAPI}${shiny ? "shiny/" : ""}${id}.png`;
  const suffix = typeof form === "string" && /^[A-Z0-9_]{1,40}$/.test(form) && form !== "NORMAL" ? form : "";
  return suffix ? [`${GO_ICONS}pm${id}.f${suffix}${shiny ? ".s" : ""}.icon.png`, species] : [species];
}

// Only HTTPS images from known artwork hosts are rendered from third-party data.
export function safeImageUrl(value) {
  if (typeof value !== "string" || value.length > 500) return "";
  try {
    const url = new URL(value);
    return url.protocol === "https:" && ALLOWED_HOSTS.has(url.hostname) && !url.username && !url.password ? url.href : "";
  } catch { return ""; }
}

// LeekDuck's full icons carry wide transparent margins; prefer the cropped copy.
export function iconCandidates(value) {
  const url = safeImageUrl(value);
  if (!url) return [];
  const cropped = url.replace("cdn.leekduck.com/assets/img/pokemon_icons/", "cdn.leekduck.com/assets/img/pokemon_icons_crop/");
  return cropped === url ? [url] : [cropped, url];
}

export function spriteImage(urls, { size = 32, alt = "", label = "", className = "sprite" } = {}) {
  const sources = urls.map(safeImageUrl).filter(Boolean);
  const fallback = () => {
    const mono = document.createElement("span");
    mono.className = `${className} sprite-fallback`;
    mono.textContent = label;
    mono.setAttribute("aria-hidden", "true");
    return mono;
  };
  if (!sources.length) return fallback();
  const image = document.createElement("img");
  image.className = className;
  image.width = image.height = size;
  image.alt = alt;
  image.loading = "lazy";
  image.decoding = "async";
  image.referrerPolicy = "no-referrer";
  let index = 0;
  // PokeAPI pixel sprites have ~35% transparent margin; CSS zooms them to match GO icons.
  const show = src => { image.src = src; image.dataset.kind = src.startsWith(POKEAPI) ? "pixel" : "icon"; };
  show(sources[0]);
  image.addEventListener("error", function next() {
    index++;
    if (index < sources.length) { show(sources[index]); return; }
    image.removeEventListener("error", next);
    if (image.parentNode) image.replaceWith(fallback());
    else image.classList.add("sprite-missing");
  });
  return image;
}

export function pokemonImage(entry, options = {}) {
  const id = entry?.pokemon_id;
  return spriteImage(pokemonSpriteUrls(entry), { label: Number.isInteger(id) ? `#${id}` : "?", ...options });
}
