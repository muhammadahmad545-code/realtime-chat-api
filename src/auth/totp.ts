import { createHmac, randomBytes, timingSafeEqual } from 'crypto';

/** Codes that change every half minute, as every authenticator app makes them (RFC 6238). */
const STEP_SECONDS = 30;
const DIGITS = 6;
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function newSecret(): string {
  let bits = 0n;
  const bytes = randomBytes(20);
  for (const byte of bytes) bits = (bits << 8n) | BigInt(byte);
  // 160 bits are exactly 32 letters.
  return Array.from({ length: 32 }, (_, n) => {
    const letter = (bits >> BigInt(5 * (31 - n))) & 31n;
    return LETTERS[Number(letter)];
  }).join('');
}

function bytesOf(secret: string): Buffer {
  let bits = 0n;
  for (const letter of secret) {
    bits = (bits << 5n) | BigInt(LETTERS.indexOf(letter));
  }
  const hex = bits.toString(16).padStart((secret.length * 5) / 4, '0');
  return Buffer.from(hex, 'hex');
}

export const stepNow = () => Math.floor(Date.now() / 1000 / STEP_SECONDS);

export function codeFor(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hash = createHmac('sha1', bytesOf(secret)).update(counter).digest();
  const start = hash[hash.length - 1] & 15;
  const number = hash.readUInt32BE(start) & 0x7fffffff;
  return String(number % 10 ** DIGITS).padStart(DIGITS, '0');
}

/** The step a code belongs to. One before and after, for clocks that are a little off. */
export function stepOf(secret: string, code: string): number | null {
  const given = Buffer.from(code.replace(/\s/g, ''));
  const now = stepNow();
  for (const step of [now, now - 1, now + 1]) {
    const right = Buffer.from(codeFor(secret, step));
    if (given.length === right.length && timingSafeEqual(given, right)) {
      return step;
    }
  }
  return null;
}
