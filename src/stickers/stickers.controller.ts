import {
  BadRequestException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UploadedFile,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ForSignedIn, Me } from '../auth/auth.guard';
import { MessageStore } from '../chat/message-store';
import { IdDto } from '../common/rules';
import { needFile, PictureUpload } from '../images/upload';
import { StickersService } from './stickers.service';

@ApiTags('Stickers')
@Controller('stickers')
@ForSignedIn()
export class StickersController {
  constructor(
    private readonly stickers: StickersService,
    private readonly store: MessageStore,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Ids of your own stickers, the newest first' })
  list(@Me() me: string) {
    return this.stickers.list(me);
  }

  @Post()
  @PictureUpload()
  @ApiOperation({ summary: 'Make a sticker from a small picture' })
  add(@Me() me: string, @UploadedFile() file?: Express.Multer.File) {
    return this.stickers.add(me, needFile(file));
  }

  @Post('from/:id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Keep the sticker of this message' })
  async keep(@Me() me: string, @Param() { id }: IdDto) {
    const { sticker } = await this.store.find(me, id);
    if (!sticker) {
      throw new BadRequestException('This message is not a sticker');
    }
    return this.stickers.keep(me, sticker);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Take a sticker out of your own' })
  remove(@Me() me: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.stickers.remove(me, id);
  }
}
