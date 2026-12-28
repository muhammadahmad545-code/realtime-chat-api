import { HttpException, HttpStatus, StreamableFile } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Readable } from 'stream';
import { PART_BYTES } from './image-part.schema';
import { ImagesService } from './images.service';
import { networkOf } from '../common/address';
import { takeSoon } from '../common/slots';

/** For one piece of a file. Whoever is slower than that is cut off. */
const SLOWEST_PART_MS = 60_000;
/** One piece on its way out, one waiting and one being read. */
const PARTS_IN_MEMORY = 3;

/** Answers a request with a file, or with the part of it that was asked for. */
export async function sendFile(
  images: ImagesService,
  id: string,
  request: Request,
  response: Response,
  /** Its address stays secret, and no browser keeps it. */
  secret = false,
): Promise<StreamableFile | undefined> {
  const { size, name, type } = await images.about(id);
  // A file never changes, so a browser that has it does not need it again.
  if (secret) response.set('Cache-Control', 'no-store');
  else response.set('ETag', `"${id}"`);
  if (!secret && request.fresh) {
    response.status(304);
    return;
  }
  // Saved, never shown as a page, whatever its name says it is.
  if (name) response.attachment(name).type('application/octet-stream');
  const { small, big } = images.room;
  const done = await takeSoon(
    [
      {
        slots: (size > PART_BYTES ? big : small).out,
        key: networkOf(request),
        size: Math.min(size, PARTS_IN_MEMORY * PART_BYTES),
      },
    ],
    images.patience,
    () => response.destroyed,
  );
  if (!done) {
    response.set({ 'Cache-Control': 'no-store', 'Retry-After': '5' });
    throw new HttpException(
      'The app is busy right now. Please try again in a moment.',
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }
  let timer: NodeJS.Timeout | undefined;
  const hurry = () => {
    clearTimeout(timer);
    timer = setTimeout(() => response.destroy(), SLOWEST_PART_MS).unref();
  };
  hurry();
  response.once('close', () => {
    clearTimeout(timer);
    done();
  });
  const pieces = async function* (parts: AsyncGenerator<Buffer>) {
    for await (const part of parts) {
      hurry();
      yield part;
    }
  };
  const file = (start: number, end: number) =>
    new StreamableFile(Readable.from(pieces(images.read(id, start, end))), {
      type,
      length: end - start + 1,
    });

  // Safari only plays sound that can be asked for in parts.
  const parts = request.range(size);
  if (Array.isArray(parts) && parts.type === 'bytes' && parts.length === 1) {
    const [{ start, end }] = parts;
    response.status(206);
    response.set('Content-Range', `bytes ${start}-${end}/${size}`);
    return file(start, end);
  }
  return file(0, size - 1);
}
