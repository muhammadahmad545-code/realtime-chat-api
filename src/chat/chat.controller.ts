import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { AuthGuard, Me } from '../auth/auth.guard';
import { ImagesService, MAX_IMAGE_BYTES } from '../images/images.service';
import { ReportDto, RoomDto } from '../rooms/rooms.dto';
import { ChatService } from './chat.service';
import {
  EditMessageDto,
  HistoryDto,
  MessageIdDto,
  PinDto,
  ReactDto,
  SendMessageDto,
} from './dto/chat.dto';

export const PictureUpload = () =>
  UseInterceptors(
    FileInterceptor('image', {
      limits: { fileSize: MAX_IMAGE_BYTES, files: 1 },
    }),
  );
export const PictureBody = () =>
  ApiBody({
    schema: {
      type: 'object',
      properties: { image: { type: 'string', format: 'binary' } },
    },
  });
export const LimitUploads = () =>
  Throttle({ default: { ttl: 60_000, limit: 20 } });

export function needFile(file?: Express.Multer.File): Buffer {
  if (!file) throw new BadRequestException('Choose a picture');
  return file.buffer;
}

@ApiTags('Messages')
@ApiBearerAuth()
@Controller('chat')
@UseGuards(ThrottlerGuard, AuthGuard)
export class ChatController {
  constructor(
    private readonly chat: ChatService,
    private readonly images: ImagesService,
  ) {}

  @Post('send')
  @ApiOperation({ summary: 'Send a message; people in the room get it live' })
  send(@Me() me: string, @Body() dto: SendMessageDto) {
    return this.chat.send(me, dto);
  }

  @Post('images')
  @LimitUploads()
  @PictureUpload()
  @PictureBody()
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Upload a picture for a message',
    description: 'It is deleted after an hour if no message uses it.',
  })
  async uploadImage(
    @Me() me: string,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return { id: await this.images.upload(needFile(file), me) };
  }

  @Get(':room')
  @ApiOperation({
    summary: 'Messages in a room, 50 at a time, oldest first',
    description: 'Without before, after or around you get the newest ones.',
  })
  history(
    @Me() me: string,
    @Param() { room }: RoomDto,
    @Query() page: HistoryDto,
  ) {
    return this.chat.history(me, room, page);
  }

  @Patch('messages/:id')
  @ApiOperation({ summary: 'Edit your message' })
  edit(
    @Me() me: string,
    @Param() { id }: MessageIdDto,
    @Body() { content }: EditMessageDto,
  ) {
    return this.chat.edit(me, id, content);
  }

  @Delete('messages/:id')
  @ApiOperation({ summary: 'Delete your message, or as an admin any other' })
  remove(@Me() me: string, @Param() { id }: MessageIdDto) {
    return this.chat.remove(me, id);
  }

  @Post('messages/:id/reactions')
  @HttpCode(200)
  @ApiOperation({ summary: 'Add an emoji to a message, or take yours back' })
  react(
    @Me() me: string,
    @Param() { id }: MessageIdDto,
    @Body() { emoji, on }: ReactDto,
  ) {
    return this.chat.react(me, id, emoji, on);
  }

  @Put('messages/:id/pin')
  @ApiOperation({ summary: 'Pin or unpin a message (admins)' })
  pin(
    @Me() me: string,
    @Param() { id }: MessageIdDto,
    @Body() { pinned }: PinDto,
  ) {
    return this.chat.pin(me, id, pinned);
  }

  @Post('messages/:id/report')
  @HttpCode(204)
  @ApiOperation({ summary: 'Report a message to the admins of the room' })
  report(
    @Me() me: string,
    @Param() { id }: MessageIdDto,
    @Body() { reason }: ReportDto,
  ) {
    return this.chat.report(me, id, reason);
  }
}
