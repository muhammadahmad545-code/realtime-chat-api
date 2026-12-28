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
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import { AuthGuard, Me } from '../auth/auth.guard';
import { needFile, PictureBody, PictureUpload } from '../chat/chat.controller';
import { MessageStore } from '../chat/message-store';
import { MessageIdDto } from '../chat/dto/chat.dto';
import { StickersService } from './stickers.service';

@ApiTags('Stickers')
@ApiBearerAuth()
@Controller('stickers')
@UseGuards(ThrottlerGuard, AuthGuard)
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
  @PictureBody()
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Make a sticker from a small picture' })
  add(@Me() me: string, @UploadedFile() file?: Express.Multer.File) {
    return this.stickers.add(me, needFile(file));
  }

  @Post('from/:id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Keep the sticker of this message' })
  async keep(@Me() me: string, @Param() { id }: MessageIdDto) {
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
