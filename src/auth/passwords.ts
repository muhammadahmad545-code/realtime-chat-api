import { createHash, randomInt, timingSafeEqual } from 'crypto';

/** The usual first guesses, of the lengths we allow. */
const COMMON = new Set(
  `password passw0rd password1 password12 password123 password1234 p@ssword
  p@ssw0rd letmein1 letmein123 welcome1 welcome123 iloveyou iloveyou1 sunshine
  princess football baseball basketball superman batman123 trustno1 whatever
  computer internet starwars michelle jennifer jordan23 monkey123 dragon123
  admin123 administrator changeme changeme123 qwerty123 qwerty12 qwerty1234
  1q2w3e4r 1q2w3e4r5t zaq12wsx 1qaz2wsx abcd1234 abc12345 a1b2c3d4 asdf1234
  pakistan pakistan1 pakistan123 bismillah bismillah1 charlie1 michael1
  liverpool chelsea1 arsenal1 cricket1 cricket123 freedom1 master123 shadow123
  test1234 testtest secret123 mypassword chocolate butterfly ashley123`.split(
    /\s+/,
  ),
);
const RUNS = [
  '01234567890123456789',
  '98765432109876543210',
  'abcdefghijklmnopqrstuvwxyz',
  'qwertyuiopasdfghjklzxcvbnm',
];

/** Why a password is too easy to guess, or an empty text when it is fine. */
export function weakness(password: string, username: string): string {
  // bcrypt reads 72 bytes and silently ignores the rest.
  if (Buffer.byteLength(password) > 72) {
    return 'That password is too long';
  }
  const text = password.toLowerCase();
  const name = username.toLowerCase();
  if (
    COMMON.has(text) ||
    new Set(text).size < 4 ||
    RUNS.some((run) => run.includes(text))
  ) {
    return 'That password is too easy to guess. Try a few random words';
  }
  if (text.includes(name) && text.replaceAll(name, '').length < 5) {
    return 'The password must not be your username';
  }
  return '';
}

// Without 0, O, 1, I, L and U, which are easy to mix up on paper.
const LETTERS = '23456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Like "K7QXM-2PBNA-9WFRT-HC4VD": 98 random bits, far too many to guess. */
export function newRecoveryCode(): string {
  const group = () =>
    Array.from({ length: 5 }, () => LETTERS[randomInt(LETTERS.length)]).join(
      '',
    );
  return [group(), group(), group(), group()].join('-');
}

/** A fast hash is enough here because the code is random, unlike a password. */
export function hashRecoveryCode(code: string): string {
  const plain = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return createHash('sha256').update(plain).digest('hex');
}

export function sameHash(a: string, b: string): boolean {
  return (
    a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))
  );
}
