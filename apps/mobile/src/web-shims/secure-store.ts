// Web stand-in for expo-secure-store. Browsers have no keychain, so tokens live in localStorage
// for this origin only (the API issues short-lived access tokens and rotates refresh tokens).
const PREFIX = 'duely.secure.';
export async function getItemAsync(key: string): Promise<string | null> {
  return globalThis.localStorage?.getItem(PREFIX + key) ?? null;
}
export async function setItemAsync(key: string, value: string): Promise<void> {
  globalThis.localStorage?.setItem(PREFIX + key, value);
}
export async function deleteItemAsync(key: string): Promise<void> {
  globalThis.localStorage?.removeItem(PREFIX + key);
}
export function isAvailableAsync(): Promise<boolean> {
  return Promise.resolve(!!globalThis.localStorage);
}
