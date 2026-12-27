/**
 * Per-tab identity.
 *
 * The browser has no "tab id" to ask for, so we mint one with randomness and
 * keep it for the lifetime of the runtime. `mintTabId` is exported separately
 * for the in-process memory harness, where N simulated tabs need N distinct ids
 * even though they share one module instance.
 */

const ALPHABET = '0123456789abcdef'

let moduleTabId: string | undefined

/** Mint a new id shaped like `tab_7f3a9c`. */
export function mintTabId(): string {
  const bytes = new Uint8Array(4)
  const cryptoApi =
    typeof globalThis !== 'undefined'
      ? (globalThis as { crypto?: Crypto }).crypto
      : undefined

  if (cryptoApi?.getRandomValues) {
    cryptoApi.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256)
    }
  }

  let out = 'tab_'
  for (const byte of bytes) {
    out += ALPHABET[byte >> 4]
    out += ALPHABET[byte & 0x0f]
  }
  return out
}

/** The runtime's tab id, minted once and reused for every sync instance. */
export function getTabId(): string {
  if (moduleTabId === undefined) moduleTabId = mintTabId()
  return moduleTabId
}
