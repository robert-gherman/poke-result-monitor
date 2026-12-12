// Original inline SVG egg artwork: hatch eggs by distance and raid eggs by tier.
// Built with DOM APIs, so it works under the strict Content-Security-Policy.
const NS = "http://www.w3.org/2000/svg";
const EGG = "M32 3C19 3 8 25 8 40c0 13.5 10.7 21 24 21s24-7.5 24-21C56 25 45 3 32 3Z";

const HATCH = {
  1: ["#fff6d8", "#f0c54a"], 2: ["#f3fbef", "#58c06b"], 5: ["#fff4ea", "#f08a3c"],
  7: ["#fffbe6", "#e7b726"], 10: ["#f8f1ff", "#9b5de5"], 12: ["#fff0f0", "#d63a4a"],
};
const RAID = {
  1: ["#ffb3d1", "#e85b9c", 1], 3: ["#ffe17a", "#e5a812", 3], 5: ["#6c7187", "#2f3344", 5], 6: ["#6c7187", "#2f3344", 6],
  mega: ["#d2a4ff", "#8b3fd9", 0], primal: ["#ff9f7a", "#c8401f", 0], elite: ["#ffd56a", "#a86b00", 0],
  shadow1: ["#a685d6", "#3d1f6b", 1], shadow3: ["#a685d6", "#3d1f6b", 3], shadow5: ["#7a59b0", "#241042", 5],
  max: ["#ff6fa8", "#b0124f", 0],
};

function el(tag, attrs, parent) {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  parent?.append(node);
  return node;
}

function svg(label, size) {
  const root = el("svg", { viewBox: "0 0 64 64", width: size, height: size, class: "egg-icon", focusable: "false" });
  if (label) { root.setAttribute("role", "img"); root.setAttribute("aria-label", label); el("title", {}, root).textContent = label; }
  else root.setAttribute("aria-hidden", "true");
  return root;
}

export function hatchEgg(km, size = 36, label = `${km} km egg`) {
  const [shell, spot] = HATCH[km] || ["#eef1f6", "#8a94a8"];
  const root = svg(label, size);
  el("path", { d: EGG, fill: shell, stroke: "#0c1018", "stroke-opacity": ".25", "stroke-width": "2" }, root);
  for (const [cx, cy, r] of [[22, 30, 6], [40, 20, 4.5], [42, 42, 7], [24, 50, 4], [33, 37, 3]]) el("circle", { cx, cy, r, fill: spot }, root);
  el("path", { d: "M20 18c3-6 7-9 10-10", stroke: "#fff", "stroke-width": "3", "stroke-linecap": "round", fill: "none", opacity: ".8" }, root);
  return root;
}

export function raidEgg(tier, size = 36, label = "") {
  const [light, dark, stars] = RAID[tier] || ["#c9cfdb", "#5b6477", 0];
  const root = svg(label, size);
  const id = `g${Math.random().toString(36).slice(2, 9)}`;
  const gradient = el("linearGradient", { id, x1: "0", y1: "0", x2: "0", y2: "1" }, el("defs", {}, root));
  el("stop", { offset: "0", "stop-color": light }, gradient);
  el("stop", { offset: "1", "stop-color": dark }, gradient);
  el("path", { d: EGG, fill: `url(#${id})`, stroke: "#0c1018", "stroke-opacity": ".35", "stroke-width": "2" }, root);
  el("path", { d: "M10 38c8 5 36 5 44 0", stroke: "#ffffff", "stroke-opacity": ".55", "stroke-width": "3", fill: "none" }, root);
  if (String(tier).startsWith("shadow")) el("path", { d: "M32 14c6 7 9 12 4 19 3-1 5-3 6-6 3 8-2 15-10 15s-13-7-10-15c1 3 3 5 6 6-5-7-2-12 4-19Z", fill: "#e9d8ff", opacity: ".85" }, root);
  else if (tier === "mega" || tier === "primal") el("path", { d: "M32 13l8 10-8 18-8-18Z M22 27l10 22 10-22", fill: "none", stroke: "#fff", "stroke-width": "3", "stroke-linejoin": "round" }, root);
  else if (tier === "max") el("path", { d: "M20 18h24L32 44Z", fill: "#fff", opacity: ".9" }, root);
  else el("path", { d: "M32 15l3.6 7.4 8.1 1.2-5.9 5.7 1.4 8-7.2-3.8-7.2 3.8 1.4-8-5.9-5.7 8.1-1.2Z", fill: "#fff", opacity: ".92" }, root);
  if (stars > 1) {
    const text = el("text", { x: "32", y: "55", "text-anchor": "middle", "font-size": "13", "font-weight": "800", fill: "#fff", "font-family": "system-ui, sans-serif" }, root);
    text.textContent = `${stars}★`;
  }
  return root;
}
