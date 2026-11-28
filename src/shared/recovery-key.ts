// The recovery key as the user writes it: 26 characters of Crockford's
// base32, 130 random bits, shown in five groups.

/** The digits and the letters but I, L, O and U, which read as others. */
export const RECOVERY_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
export const RECOVERY_KEY_LENGTH = 26

/**
 * The key's characters as ASCII bytes, in a buffer the caller fills with
 * zeros, or null when the text is not a key. Case, spaces and hyphens are
 * ignored; O reads as 0, and I and L as 1.
 */
export function readRecoveryKey(text: string): Uint8Array | null {
  const bytes = new Uint8Array(RECOVERY_KEY_LENGTH)
  let length = 0
  for (const char of text) {
    if (char === '-' || /\s/.test(char)) continue
    const upper = char >= 'a' && char <= 'z' ? char.toUpperCase() : char
    const read =
      upper === 'O' ? '0' : upper === 'I' || upper === 'L' ? '1' : upper
    if (length === RECOVERY_KEY_LENGTH || !RECOVERY_ALPHABET.includes(read)) {
      bytes.fill(0)
      return null
    }
    bytes[length++] = read.charCodeAt(0)
  }
  if (length < RECOVERY_KEY_LENGTH) {
    bytes.fill(0)
    return null
  }
  return bytes
}

/** Whether the text reads as a key; the bytes read are wiped. */
export function isRecoveryKey(text: string): boolean {
  const bytes = readRecoveryKey(text)
  bytes?.fill(0)
  return bytes !== null
}
