import {
  Controller,
  Get,
  Header,
  HttpException,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Req,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { Readable } from 'stream';
import { loadRequestsPerMinute } from '../config';
import { PART_BYTES } from './image-part.schema';
import { ImagesService } from './images.service';
import { takeSoon } from './slots';

/** For one piece of a file. Whoever is slower than that is cut off. */
const SLOWEST_PART_MS = 60_000;
/** One piece on its way out, one waiting and one being read. */
const PARTS_IN_MEMORY = 3;

@ApiTags('Images')
@Controller('images')
@UseGuards(ThrottlerGuard)
export class ImagesController {
  constructor(private readonly images: ImagesService) {}

  /** Open without a sign-in because `<img>` and `<audio>` tags cannot send a token. */
  @Get(':id')
  // One page of a chat can show many pictures.
  @Throttle({
    default: { ttl: 60_000, limit: () => 3 * loadRequestsPerMinute() },
  })
  @ApiOperation({
    summary:
      'A profile picture, or a picture, recording or document from a message',
  })
  @Header('Cache-Control', 'private, max-age=31536000, immutable')
  @Header('Accept-Ranges', 'bytes')
  @Header('Cross-Origin-Resource-Policy', 'cross-origin')
  @Header('Content-Security-Policy', "default-src 'none'; sandbox")
  async show(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile | undefined> {
    const { size, name, type } = await this.images.about(id);
    // A file never changes, so a browser that has it does not need it again.
    response.set('ETag', `"${id}"`);
    if (request.fresh) {
      response.status(304);
      return;
    }
    // Saved, never shown as a page, whatever its name says it is.
    if (name) response.attachment(name).type('application/octet-stream');
    const { small, big } = this.images.room;
    const done = await takeSoon(
      [
        {
          slots: (size > PART_BYTES ? big : small).out,
          key: request.ip ?? '',
          size: Math.min(size, PARTS_IN_MEMORY * PART_BYTES),
        },
      ],
      this.images.patience,
      () => response.destroyed,
    );
    if (!done) {
      response.set({ 'Cache-Control': 'no-store', 'Retry-After': '5' });
      throw new HttpException(
        'Many files are being loaded right now. Please try again in a moment.',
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
      new StreamableFile(
        Readable.from(pieces(this.images.read(id, start, end))),
        { type, length: end - start + 1 },
      );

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
}
