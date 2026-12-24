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
import { loadRequestsPerMinute } from '../config';
import { ImagesService, MAX_IMAGE_BYTES } from './images.service';

const SLOWEST_DOWNLOAD_MS = 2 * 60_000;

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
    summary: 'A profile picture, or a picture or recording from a message',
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
    const { size } = await this.images.about(id);
    // A file never changes, so a browser that has it does not need it again.
    response.set('ETag', `"${id}"`);
    if (request.fresh) {
      response.status(304);
      return;
    }
    // It is in memory until the last byte has left.
    const done = this.images.leaving.take(
      request.ip ?? '',
      size || MAX_IMAGE_BYTES,
    );
    if (!done) {
      response.set({ 'Cache-Control': 'no-store', 'Retry-After': '5' });
      throw new HttpException(
        'Many files are being loaded right now. Please try again in a moment.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    const timer = setTimeout(
      () => response.destroy(),
      SLOWEST_DOWNLOAD_MS,
    ).unref();
    response.once('close', () => {
      clearTimeout(timer);
      done();
    });

    const { type, data } = await this.images.get(id);
    // Safari only plays sound that can be asked for in parts.
    const parts = request.range(data.length);
    if (Array.isArray(parts) && parts.type === 'bytes' && parts.length === 1) {
      const [{ start, end }] = parts;
      response.status(206);
      response.set('Content-Range', `bytes ${start}-${end}/${data.length}`);
      return new StreamableFile(data.subarray(start, end + 1), {
        type,
        length: end - start + 1,
      });
    }
    return new StreamableFile(data, { type, length: data.length });
  }
}
