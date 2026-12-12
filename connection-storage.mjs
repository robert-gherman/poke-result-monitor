import { normalizeEndpoint, SearchError } from "./search-core.mjs";

export const CONNECTION_KEY = "pogo-provider-connection-v1";

export const REMEMBER_MS = 30 * 86400000;

function normalizeConnection(value) {
  if (!value || value.version !== 1 || typeof value.endpoint !== "string" || typeof value.token !== "string" || value.token.length > 8192 || /\s/.test(value.token) || typeof value.id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(value.id)) throw new SearchError("Invalid saved connection.");
  const endpoint = normalizeEndpoint(value.endpoint);
  if (!endpoint || endpoint !== value.endpoint) throw new SearchError("Invalid saved connection.");
  const connection = { version: 1, endpoint, token: value.token, id: value.id };
  if (value.expiresAt !== undefined) {
    if (!Number.isSafeInteger(value.expiresAt) || value.expiresAt <= Date.now()) throw new SearchError("Saved connection expired.");
    connection.expiresAt = value.expiresAt;
  }
  if (value.username && /^[a-z0-9_-]{3,48}$/.test(value.username)) connection.username = value.username;
  if (connection.username && typeof value.favoriteSession === "string" && /^[0-9a-f-]{36}$/.test(value.favoriteSession)) connection.favoriteSession = value.favoriteSession;
  return connection;
}

export function parseSavedConnection(raw) {
  if (!raw) return null;
  try { return normalizeConnection(JSON.parse(raw)); }
  catch { return null; }
}

export function serializeConnection(endpoint, token, id = crypto.randomUUID(), expiresAt = token ? Date.now() + REMEMBER_MS : undefined, username = "", favoriteSession = "") {
  return JSON.stringify(normalizeConnection({ version: 1, endpoint, token, id, expiresAt, username, favoriteSession }));
}
