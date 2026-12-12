import { serializePokemonPresets } from "../site/pokemon-lists.mjs";
const lifetime = 30 * 86400000;
const response = (data, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

// Store bounded chunks so large existing filter collections fit KV value limits.
const chunkSize = 24000;
async function favorites(txn, input) {
  const snapshot = await txn.get("favorites-meta") || { revision: 0, count: 0 };
  if (input.presets === undefined) {
    const chunks = [];
    for (let i = 0; i < snapshot.count; i++) {
      const chunk = await txn.get("favorites-" + i);
      if (typeof chunk !== "string") throw new Error("Missing favorites data.");
      chunks.push(chunk);
    }
    return { data: { revision: snapshot.revision, presets: chunks.length ? JSON.parse(chunks.join("")).presets : [] } };
  }
  if (input.revision !== snapshot.revision) return { status: 409 };
  let raw;
  try { raw = serializePokemonPresets(input.presets); }
  catch { return { status: 400 }; }
  const count = Math.ceil(raw.length / chunkSize);
  for (let i = 0; i < count; i++) await txn.put("favorites-" + i, raw.slice(i * chunkSize, (i + 1) * chunkSize));
  for (let i = count; i < snapshot.count; i++) await txn.delete("favorites-" + i);
  const revision = snapshot.revision + 1;
  await txn.put("favorites-meta", { revision, count });
  return { data: { revision } };
}
export class SearchAccount {
  constructor(ctx) { this.storage = ctx.storage; }

  async fetch(request) {
    const input = await request.json();
    if (input.favorites) {
      const result = await this.storage.transaction(async txn => {
        const access = await txn.get("access");
        if (!access || access.expiresAt <= Date.now() || !input.session || input.session !== access.favoriteSession) return { status: 401 };
        return favorites(txn, input);
      });
      return response(result.data || { error: "Favorites unavailable." }, result.status);
    }
    const { proof, envelope, save } = input;
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(proof)))).join(".");
    const result = await this.storage.transaction(async txn => {
      const verifier = await txn.get("verifier");
      if ((verifier && hash !== verifier) || (!verifier && !save)) return { status: 401 };
      if (save) {
        const expiresAt = Date.now() + lifetime;
        const favoriteSession = crypto.randomUUID();
        await txn.put("verifier", hash);
        await txn.put("access", { ...envelope, expiresAt, favoriteSession });
        await txn.setAlarm(expiresAt);
        return { data: { expiresAt, favoriteSession } };
      }
      const access = await txn.get("access");
      if (!access || access.expiresAt <= Date.now()) return { status: 410 };
      if (!access.favoriteSession) {
        access.favoriteSession = crypto.randomUUID();
        await txn.put("access", access);
      }
      return { data: access };
    });
    return response(result.data || { error: "Account access unavailable." }, result.status);
  }

  async alarm() {
    await this.storage.transaction(async txn => {
      const access = await txn.get("access");
      if (access && access.expiresAt <= Date.now()) await txn.delete("access");
      else if (access) await txn.setAlarm(access.expiresAt);
    });
  }
}
