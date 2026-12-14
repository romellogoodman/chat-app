// API keys and other secrets, encrypted with Electron's safeStorage (a key held in the macOS
// Keychain under "<app name> Safe Storage") and kept in userData/secrets.json as base64 ciphertext.
import { safeStorage } from "electron";
import { readJson, writeJson } from "./store.mjs";

const FILE = "secrets.json";
export const SECRET_NAME = /^[A-Za-z0-9._:-]{1,128}$/;
const MAX_VALUE = 64 * 1024;

async function available() {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error("Encrypted storage isn't available on this Mac.");
}

export async function getSecret(name) {
  const stored = readJson(FILE, {})[name];
  if (typeof stored !== "string") return null;
  await available();
  try {
    const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(Buffer.from(stored, "base64"));
    if (shouldReEncrypt) await setSecret(name, result);
    return result;
  } catch {
    return null; // encrypted with a key this copy of the app can't read
  }
}

export async function setSecret(name, value) {
  let encrypted = null;
  if (value !== null && value !== "") {
    if (value.length > MAX_VALUE) throw new Error("That secret is too long.");
    await available();
    encrypted = (await safeStorage.encryptStringAsync(value)).toString("base64");
  }
  const all = readJson(FILE, {});
  if (encrypted) all[name] = encrypted;
  else delete all[name];
  writeJson(FILE, all);
}
