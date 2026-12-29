import { Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

/**
 * Hosts rarely say how many proxies stand in front of an app. So the log tells it after
 * the first visit, next to what is set. No address is written down.
 */
export function countProxies(trusted: number, logger = new Logger('Proxies')) {
  let done = false;
  return (request: Request, _response: Response, next: NextFunction) => {
    const passed = request.headers['x-forwarded-for'];
    if (passed && !done) {
      done = true;
      const count = String(passed).split(',').length;
      const text = `The first visit came through ${count} of them, and TRUST_PROXY is ${trusted}`;
      if (count === trusted) logger.log(text);
      else logger.warn(text);
    }
    next();
  };
}
