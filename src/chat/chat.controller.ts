import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UploadedFile,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { AuthGuard, Me } from '../auth/auth.guard';
import { ImagesService, MAX_DOCUMENT_BYTES } from '../images/images.service';
import { sendFile } from '../images/send-file';
import { FileUpload } from '../images/upload';
import { ReportDto, RoomDto } from '../rooms/rooms.dto';
import { ReportsService } from '../rooms/reports.service';
import { ChatService } from './chat.service';
import { ReadingService } from './reading.service';
import { RemovalService } from './removal.service';
import {
  EditMessageDto,
  ForwardDto,
  HistoryDto,
  MessageIdDto,
  PinDto,
  ReactDto,
  SendMessageDto,
  VoteDto,
} from './dto/chat.dto';

export const PictureUpload = () => FileUpload('image');
export const PictureBody = () =>
  ApiBody({
    schema: {
      type: 'object',
      properties: { image: { type: 'string', format: 'binary' } },
    },
  });

export function needFile(
  file?: Express.Multer.File,
  problem = 'Choose a picture',
): Buffer {
  if (!file) throw new BadRequestException(problem);
  return file.buffer;
}

@ApiTags('Messages')
@ApiBearerAuth()
@Controller('chat')
@UseGuards(ThrottlerGuard, AuthGuard)
export class ChatController {
  constructor(
    private readonly chat: ChatService,
    private readonly reading: ReadingService,
    private readonly removal: RemovalService,
    private readonly reports: ReportsService,
    private readonly images: ImagesService,
  ) {}

  @Post('send')
  @ApiOperation({ summary: 'Send a message; people in the chat get it live' })
  send(@Me() me: string, @Body() dto: SendMessageDto) {
    return this.chat.send(me, dto);
  }

  @Post('images')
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

  @Post('voice')
  @FileUpload('voice')
  @ApiBody({
    schema: {
      type: 'object',
      properties: { voice: { type: 'string', format: 'binary' } },
    },
  })
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Upload a recording for a voice message',
    description:
      'WebM, MP4 or Ogg. It is deleted after an hour if no message uses it.',
  })
  async uploadVoice(
    @Me() me: string,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    const data = needFile(file, 'The recording is missing');
    return { id: await this.images.uploadSound(data, me) };
  }

  @Post('files')
  @FileUpload('file', MAX_DOCUMENT_BYTES)
  @ApiBody({
    schema: {
      type: 'object',
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Upload a document for a message',
    description:
      'PDF, Word, Excel, PowerPoint, OpenDocument, text, ZIP and a few more, up to 10 MB. It is deleted after an hour if no message uses it.',
  })
  uploadFile(@Me() me: string, @UploadedFile() file?: Express.Multer.File) {
    const data = needFile(file, 'Choose a document');
    // Multer reads names as Latin-1, but browsers send UTF-8.
    const name = Buffer.from(file!.originalname, 'latin1').toString('utf8');
    return this.images.uploadDocument(data, name, me);
  }

  @Get(':room')
  @ApiOperation({
    summary: 'Messages in a chat, 50 at a time, oldest first',
    description: 'Without before, after or around you get the newest ones.',
  })
  history(
    @Me() me: string,
    @Param() { room }: RoomDto,
    @Query() page: HistoryDto,
  ) {
    return this.reading.history(me, room, page);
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
    return this.removal.remove(me, id);
  }

  @Post('messages/:id/hide')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Delete any message for yourself only',
    description: 'What both people of a direct conversation deleted is erased.',
  })
  hide(@Me() me: string, @Param() { id }: MessageIdDto) {
    return this.removal.hide(me, id);
  }

  @Post('messages/:id/open')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Header('Content-Security-Policy', "default-src 'none'; sandbox")
  @ApiOperation({
    summary: 'Open a one-time picture',
    description:
      'Works for a minute after the first time, in case it did not arrive.',
  })
  async open(
    @Me() me: string,
    @Param() { id }: MessageIdDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const picture = await this.chat.look(me, id);
    return sendFile(this.images, picture, request, response, true);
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

  @Put('messages/:id/vote')
  @ApiOperation({ summary: 'Vote in a poll, change your vote or take it back' })
  vote(
    @Me() me: string,
    @Param() { id }: MessageIdDto,
    @Body() { options }: VoteDto,
  ) {
    return this.chat.vote(me, id, options);
  }

  @Post('messages/:id/close')
  @HttpCode(200)
  @ApiOperation({ summary: 'End a poll (whoever made it, or admins)' })
  closePoll(@Me() me: string, @Param() { id }: MessageIdDto) {
    return this.chat.closePoll(me, id);
  }

  @Post('messages/:id/forward')
  @ApiOperation({ summary: 'Send a copy of a message to another chat' })
  forward(
    @Me() me: string,
    @Param() { id }: MessageIdDto,
    @Body() { room, clientId }: ForwardDto,
  ) {
    return this.chat.forward(me, id, room, clientId);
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
  @ApiOperation({ summary: 'Report a message to the admins of the group' })
  report(
    @Me() me: string,
    @Param() { id }: MessageIdDto,
    @Body() { reason }: ReportDto,
  ) {
    return this.reports.report(me, id, reason);
  }
}
