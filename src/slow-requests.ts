import type { NextFunction, Request, Response } from 'express';

/** Whoever sends less than this in that time is cut off. It is a very bad connection. */
const LEAST_BYTES = 100 * 1024;
export const pace = {
  lookEvery: 20_000,
  /** For everything but files. It is never more than 100 KB. */
  small: 30_000,
};

/** Ends the connection when a request that is not complete hardly gets any further. */
export function cutOffWhenStuck(request: Request) {
  const { socket } = request;
  let before = socket.bytesRead;
  const timer = setInterval(() => {
    if (request.complete || socket.destroyed) return clearInterval(timer);
    if (socket.bytesRead - before < LEAST_BYTES) socket.destroy();
    before = socket.bytesRead;
  }, pace.lookEvery).unref();
}

/** Nobody can keep connections open by announcing something and never sending it. */
export function noEndlessRequests(
  request: Request,
  response: Response,
  next: NextFunction,
) {
  const { headers, socket } = request;
  if (Number(headers['content-length']) || headers['transfer-encoding']) {
    if (request.is('multipart/form-data')) {
      // Refused, while the rest of the file is still on its way.
      response.once('finish', () => {
        if (!request.complete) cutOffWhenStuck(request);
      });
    } else {
      const timer = setTimeout(() => {
        if (!request.complete) socket.destroy();
      }, pace.small).unref();
      request.once('end', () => clearTimeout(timer));
    }
  }
  next();
}
