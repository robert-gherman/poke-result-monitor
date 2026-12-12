const lifetime = 30 * 86400000;
const response = (data, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

// One strongly consistent object per username. Only an encrypted token and
// a hash of the login proof are stored; neither authenticates provider calls.
export class SearchAccount {
  constructor(ctx) { this.storage = ctx.storage; }

  async fetch(request) {
    const { proof, envelope, save } = await request.json();
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(proof)))).join(".");
    const result = await this.storage.transaction(async txn => {
      const verifier = await txn.get("verifier");
      if ((verifier && hash !== verifier) || (!verifier && !save)) return { status: 401 };
      if (save) {
        const expiresAt = Date.now() + lifetime;
        await txn.put("verifier", hash);
        await txn.put("access", { ...envelope, expiresAt });
        await txn.setAlarm(expiresAt);
        return { data: { expiresAt } };
      }
      const access = await txn.get("access");
      if (!access || access.expiresAt <= Date.now()) return { status: 410 };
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
