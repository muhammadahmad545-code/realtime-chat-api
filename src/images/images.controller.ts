import {
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Req,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { ImagesService } from './images.service';

@ApiTags('Images')
@Controller('images')
export class ImagesController {
  constructor(private readonly images: ImagesService) {}

  /** Open without a sign-in because `<img>` and `<audio>` tags cannot send a token. */
  @Get(':id')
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
  ): Promise<StreamableFile> {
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
