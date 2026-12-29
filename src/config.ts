import { randomBytes } from 'crypto';

/** Everything that can be set from outside. See `.env.example`. */
export interface AppConfig {
  port: number;
  mongoUri: string;
  jwtSecret: string;
  /** How long a sign-in lasts, in seconds. */
  sessionSeconds: number;
  /** Websites allowed to call this API. */
  clientOrigins: string[];
  /** How many proxies sit in front of the app (0 when it is reached directly). */
  trustProxy: number;
  /** Sign-in and sign-up attempts allowed per address, every 15 minutes. */
  authAttempts: number;
  /** Requests allowed per address and endpoint, every minute. */
  requestsPerMinute: number;
  /** What helps two browsers find a way to each other for a call. */
  callServers: CallServer[];
  /** How big the database may get. 0 when there is no limit. */
  storageMb: number;
  /** The username of whoever looks after the website, in small letters. */
  siteOwner: string;
  /** On a live site, that account must be there before the setting. */
  siteOwnerMayRegister: boolean;
}

export interface CallServer {
  urls: string[];
  username?: string;
  credential?: string;
}

export const APP_CONFIG = Symbol('APP_CONFIG');

function wholeNumber(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  min: number,
): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min) {
    throw new Error(`${name} must be a whole number of at least ${min}`);
  }
  return value;
}

const listOf = (text: string) =>
  text
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

/** Free, and they only tell a browser its own address. */
const PUBLIC_STUN =
  'stun:stun.cloudflare.com:3478,stun:stun.l.google.com:19302';

function callServers(env: NodeJS.ProcessEnv): CallServer[] {
  const stun = listOf(env.STUN_URLS ?? PUBLIC_STUN);
  const turn = listOf(env.TURN_URLS ?? '');
  if (turn.length && !(env.TURN_USERNAME && env.TURN_PASSWORD)) {
    throw new Error('TURN_URLS also needs TURN_USERNAME and TURN_PASSWORD');
  }
  return [
    ...(stun.length ? [{ urls: stun }] : []),
    ...(turn.length
      ? [
          {
            urls: turn,
            username: env.TURN_USERNAME,
            credential: env.TURN_PASSWORD,
          },
        ]
      : []),
  ];
}

/** These two are separate because the rate limit decorator cannot use injected settings. */
export function loadAuthAttempts(env: NodeJS.ProcessEnv = process.env): number {
  return wholeNumber(env, 'AUTH_ATTEMPTS', 20, 1);
}

export function loadRequestsPerMinute(
  env: NodeJS.ProcessEnv = process.env,
): number {
  return wholeNumber(env, 'REQUESTS_PER_MINUTE', 300, 1);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  // Anything that is not clearly a developer's machine is treated as a live site.
  const local = env.NODE_ENV === 'development' || env.NODE_ENV === 'test';

  let jwtSecret = env.JWT_SECRET ?? '';
  if (!jwtSecret && local) {
    // Never a fixed fallback: a secret written in the code is not a secret.
    jwtSecret = randomBytes(32).toString('hex');
  }
  if (jwtSecret.length < 32) {
    throw new Error('JWT_SECRET must be set to at least 32 characters');
  }

  return {
    port: wholeNumber(env, 'PORT', 3000, 0),
    mongoUri: env.MONGODB_URI || 'mongodb://localhost:27017/realtime-chat',
    jwtSecret,
    sessionSeconds: wholeNumber(env, 'SESSION_HOURS', 2160, 1) * 3600,
    clientOrigins: listOf(env.CLIENT_URL || 'http://localhost:3001').map(
      (origin) => origin.replace(/\/$/, ''),
    ),
    trustProxy: wholeNumber(env, 'TRUST_PROXY', 0, 0),
    authAttempts: loadAuthAttempts(env),
    requestsPerMinute: loadRequestsPerMinute(env),
    callServers: callServers(env),
    storageMb: wholeNumber(env, 'STORAGE_MB', 512, 0),
    siteOwner: (env.SITE_OWNER ?? '').trim().replace(/^@/, '').toLowerCase(),
    siteOwnerMayRegister: local,
  };
}
