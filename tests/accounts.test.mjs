import test from "node:test";
import assert from "node:assert/strict";
import { SearchAccount } from "../server/accounts.mjs";
import { handleBridge } from "../server/bridge.mjs";
import { accountKeys, openToken, sealToken } from "../site/account-vault.mjs";

test("account bridge verifies the provider, isolates usernames, rejects incorrect passwords and expires the encrypted token", async () => {
  const rows = new Map(), objects = new Map();
  const accounts = { idFromName: name => name, get(name) {
    if (!objects.has(name)) {
      const row = new Map();
      const txn = { get: key => row.get(key), put: (key, value) => row.set(key, value), delete: key => row.delete(key), setAlarm: time => row.set("alarm", time) };
      const object = new SearchAccount({ storage: { transaction: callback => callback(txn) } });
      objects.set(name, { fetch: (url, init) => object.fetch(new Request(url, init)), alarm: () => object.alarm() });
      rows.set(name, row);
    }
    return objects.get(name);
  } };
  const keys = await accountKeys(" Ash ", "fixture password!");
  const token = "fixture-own-token";
  const envelope = await sealToken(keys.key, token);
  const payload = { name: keys.name, proof: keys.proof };
  const call = (action, data, credential = "") => handleBridge(new Request("https://example.test/?route=profile/" + action, {
    method: "POST", headers: credential ? { Authorization: "Bearer " + credential } : {}, body: JSON.stringify(data)
  }), { SEARCH_ACCOUNTS: accounts }, async (url, options) => {
    assert.ok(url.endsWith("/users/me"));
    return Response.json({ is_vip: false }, { status: options.headers.Authorization === "Bearer " + token ? 200 : 401 });
  });
  assert.equal((await call("save", { ...payload, envelope })).status, 401);
  const saved = await call("save", { ...payload, envelope }, token);
  assert.equal(saved.status, 200);
  const { expiresAt, favoriteSession } = await saved.json();
  assert.ok(Math.abs(expiresAt - Date.now() - 30 * 86400000) < 5000);
  assert.equal((await call("login", { ...payload, name: "another" })).status, 401);
  const wrong = await accountKeys("ash", "different password!");
  assert.equal((await call("login", { ...payload, proof: wrong.proof })).status, 401);
  assert.equal((await call("save", { ...payload, proof: wrong.proof, envelope }, token)).status, 401);
  const access = await (await call("login", payload)).json();
  assert.equal(access.expiresAt, expiresAt);
  assert.equal(await openToken(keys.key, access), token);
  await assert.rejects(openToken(wrong.key, access));
  assert.ok(!JSON.stringify([...rows.get("ash")]).includes(token));
  const creds = { name: keys.name, session: favoriteSession };
  const presets = [{ name: "Team", id: "team", mode: "include", keys: Array.from({ length: 4999 }, (_, i) => "p" + (i + 1)) }];
  assert.deepEqual(await (await call("favorites", creds)).json(), { revision: 0, presets: [] });
  assert.equal((await call("favorites", { ...creds, name: "another" })).status, 401);
  assert.equal((await call("favorites", { ...creds, revision: 0, presets })).status, 200);
  assert.deepEqual(await (await call("favorites", creds)).json(), { revision: 1, presets });
  assert.equal((await call("favorites", { ...creds, revision: 0, presets: [] })).status, 409);
  assert.equal((await call("favorites", { ...creds, revision: 1, presets: [null] })).status, 400);
  rows.get("ash").get("access").expiresAt = Date.now();
  assert.equal((await call("login", payload)).status, 410);
  await accounts.get("ash").alarm();
  assert.equal(rows.get("ash").has("access"), false);
  assert.equal((await call("favorites", creds)).status, 401);
  const renewed = await (await call("save", { ...payload, envelope }, token)).json();
  assert.equal((await call("favorites", creds)).status, 401);
  const newCreds = { ...creds, session: renewed.favoriteSession };
  assert.deepEqual((await (await call("favorites", newCreds)).json()).presets, presets);
  assert.equal((await call("favorites", { ...newCreds, revision: 1, presets: [] })).status, 200);
  assert.deepEqual((await (await call("favorites", newCreds)).json()).presets, []);
});
