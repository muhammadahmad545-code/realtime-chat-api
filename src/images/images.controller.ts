import {
  Controller,
  Get,
  Header,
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
import { ImagesService } from './images.service';
import { sendFile } from './send-file';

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
  show(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile | undefined> {
    return sendFile(this.images, id, request, response);
  }
}
