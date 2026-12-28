import { Throttle } from '@nestjs/throttler';
import { loadAuthAttempts } from '../config';

/** Slows down password guessing and mass sign-ups. */
export const LimitAttempts = () =>
  Throttle({ default: { ttl: 15 * 60_000, limit: () => loadAuthAttempts() } });
