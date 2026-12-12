// Password and encryption key never leave the browser. The independent proof
// authenticates vault requests without giving the store a token decryption key.
const encoder = new TextEncoder();
const encode = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const decode = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));

export async function accountKeys(username, password) {
  const name = username.trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,48}$/.test(name) || password.length < 12 || password.length > 256)
    throw new Error("Use a 3–48 character username (letters, numbers, - or _) and a password of at least 12 characters.");
  const source = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", iterations: 600000, salt: encoder.encode("pokesearch/v1/" + name) }, source, 512));
  const key = await crypto.subtle.importKey("raw", bits.slice(32), "AES-GCM", false, ["encrypt", "decrypt"]);
  return { name, proof: encode(bits.slice(0, 32)), key };
}

export async function sealToken(key, token) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return { iv: encode(iv), ciphertext: encode(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(token))) };
}

export async function openToken(key, envelope) {
  const bytes = await crypto.subtle.decrypt({ name: "AES-GCM", iv: decode(envelope.iv) }, key, decode(envelope.ciphertext));
  return new TextDecoder().decode(bytes);
}
