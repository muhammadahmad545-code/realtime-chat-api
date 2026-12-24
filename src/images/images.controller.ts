import {
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  StreamableFile,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ImagesService } from './images.service';

@ApiTags('Images')
@Controller('images')
export class ImagesController {
  constructor(private readonly images: ImagesService) {}

  /** Open without a sign-in because an `<img>` tag cannot send a token. */
  @Get(':id')
  @ApiOperation({ summary: 'A profile picture or a picture from a message' })
  @Header('Cache-Control', 'private, max-age=31536000, immutable')
  @Header('Cross-Origin-Resource-Policy', 'cross-origin')
  @Header('Content-Security-Policy', "default-src 'none'; sandbox")
  async show(@Param('id', ParseUUIDPipe) id: string): Promise<StreamableFile> {
    const image = await this.images.get(id);
    return new StreamableFile(image.data, {
      type: image.type,
      length: image.data.length,
    });
  }
}
