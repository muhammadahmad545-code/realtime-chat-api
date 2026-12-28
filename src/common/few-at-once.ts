import type { NextFunction, Request, Response } from 'express';
import { networkOf } from './address';
import { Slots, takeSoon } from './slots';

/** Whoever has not read an answer by then is cut off. */
const SLOWEST_ANSWER_MS = 30_000;
/** A page of the website asks for some things at the same time when it opens. */
const AT_ONCE = 60;
const AT_ONCE_PER_NETWORK = 16;
const PATIENCE_MS = 15_000;

/**
 * An answer stays in memory until it has been read. So nobody can ask for many big ones
 * and leave them there. Files have limits of their own.
 */
export function fewAtOnce() {
  const slots = new Slots(AT_ONCE, AT_ONCE_PER_NETWORK);
  return async (request: Request, response: Response, next: NextFunction) => {
    if (request.method !== 'GET' || request.path.startsWith('/images/')) {
      return next();
    }
    const wanted = [{ slots, key: networkOf(request), size: 1 }];
    const done = await takeSoon(
      wanted,
      PATIENCE_MS,
      () => response.destroyed || request.socket.destroyed,
    );
    if (!done) {
      response.status(503).set('Retry-After', '5').json({
        statusCode: 503,
        message: 'The app is busy right now. Please try again in a moment.',
      });
      return;
    }
    const timer = setTimeout(
      () => response.destroy(),
      SLOWEST_ANSWER_MS,
    ).unref();
    response.once('close', () => {
      clearTimeout(timer);
      done();
    });
    next();
  };
}
