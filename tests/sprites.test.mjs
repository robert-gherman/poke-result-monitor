import test from "node:test";
import assert from "node:assert/strict";
import { pokemonSpriteUrls, safeImageUrl, iconCandidates } from "../site/sprites.mjs";

const API = "https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/";
const GO = "https://raw.githubusercontent.com/PokeMiners/pogo_assets/master/Images/Pokemon/Addressable%20Assets/";

test("species use the light sprite; forms try the GO form icon first, then the species", () => {
  assert.deepEqual(pokemonSpriteUrls({ pokemon_id: 25 }), [`${API}25.png`]);
  assert.deepEqual(pokemonSpriteUrls({ pokemon_id: 25, shiny: true }), [`${API}shiny/25.png`]);
  assert.deepEqual(pokemonSpriteUrls({ pokemon_id: 37, form_suffix: "ALOLA" }), [`${GO}pm37.fALOLA.icon.png`, `${API}37.png`]);
  assert.deepEqual(pokemonSpriteUrls({ pokemon_id: 37, form_suffix: "ALOLA", shiny: true }), [`${GO}pm37.fALOLA.s.icon.png`, `${API}shiny/37.png`]);
  assert.deepEqual(pokemonSpriteUrls({ pokemon_id: 25, form_suffix: "NORMAL" }), [`${API}25.png`]);
});

test("unsafe or malformed identifiers never become URLs", () => {
  for (const entry of [{}, { pokemon_id: 0 }, { pokemon_id: -1 }, { pokemon_id: 1.5 }, { pokemon_id: "25" }, null, undefined]) assert.deepEqual(pokemonSpriteUrls(entry ?? undefined), []);
  assert.deepEqual(pokemonSpriteUrls({ pokemon_id: 25, form_suffix: "../../x" }), [`${API}25.png`]);
  assert.deepEqual(pokemonSpriteUrls({ pokemon_id: 25, form_suffix: "a b" }), [`${API}25.png`]);
});

test("third-party images are limited to HTTPS artwork hosts", () => {
  assert.equal(safeImageUrl("https://cdn.leekduck.com/a.png"), "https://cdn.leekduck.com/a.png");
  for (const bad of ["http://cdn.leekduck.com/a.png", "https://evil.example/a.png", "javascript:alert(1)", "data:image/png;base64,AA", "https://user:pw@cdn.leekduck.com/a.png", "//cdn.leekduck.com/a.png", 5, null, `https://cdn.leekduck.com/${"a".repeat(600)}`]) assert.equal(safeImageUrl(bad), "", String(bad).slice(0, 40));
  assert.deepEqual(iconCandidates("https://cdn.leekduck.com/assets/img/pokemon_icons/pm810.icon.png"), ["https://cdn.leekduck.com/assets/img/pokemon_icons_crop/pm810.icon.png", "https://cdn.leekduck.com/assets/img/pokemon_icons/pm810.icon.png"]);
  assert.deepEqual(iconCandidates("https://cdn.leekduck.com/assets/img/items/Stardust.png"), ["https://cdn.leekduck.com/assets/img/items/Stardust.png"]);
  assert.deepEqual(iconCandidates("https://evil.example/x.png"), []);
});
