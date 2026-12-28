import { BadRequestException } from '@nestjs/common';
import { DAY_MS } from './units';

const MAX_DAYS_AHEAD = 365;

/** A moment that someone chose, within the next year. */
export function inFuture(text: string): Date {
  const time = new Date(text);
  const wait = time.getTime() - Date.now();
  if (!(wait > 0)) throw new BadRequestException('Choose a time in the future');
  if (wait > MAX_DAYS_AHEAD * DAY_MS) {
    throw new BadRequestException('Choose a time within the next year');
  }
  return time;
}
