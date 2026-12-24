import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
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
import { AuthGuard, CurrentUser } from '../auth/auth.guard';
import { AuthService } from '../auth/auth.service';
import { ImagesService, MAX_IMAGE_BYTES } from '../images/images.service';
import { UserDocument } from '../users/user.schema';
import { ChatGateway } from './chat.gateway';
import { ChatService } from './chat.service';
import { HistoryDto, RoomDto, SendMessageDto } from './dto/chat.dto';

const PictureUpload = () =>
  UseInterceptors(
    FileInterceptor('image', {
      limits: { fileSize: MAX_IMAGE_BYTES, files: 1 },
    }),
  );
const PictureBody = () =>
  ApiBody({
    schema: {
      type: 'object',
      properties: { image: { type: 'string', format: 'binary' } },
    },
  });
const LimitUploads = () => Throttle({ default: { ttl: 60_000, limit: 20 } });

function needFile(file?: Express.Multer.File): Buffer {
  if (!file) throw new BadRequestException('Choose a picture');
  return file.buffer;
}

@ApiTags('Chat')
@ApiBearerAuth()
@Controller()
@UseGuards(ThrottlerGuard, AuthGuard)
export class ChatController {
  constructor(
    private readonly chat: ChatService,
    private readonly gateway: ChatGateway,
    private readonly images: ImagesService,
    private readonly auth: AuthService,
  ) {}

  @Get('rooms')
  @ApiOperation({ summary: 'Rooms, with the last message and unread count' })
  async rooms(@CurrentUser() user: UserDocument) {
    const rooms = await this.chat.listRooms(user.username);
    return rooms.map((room) => ({
      ...room,
      online: this.gateway.onlineIn(room.name),
    }));
  }

  @Post('chat/send')
  @ApiOperation({ summary: 'Send a message; people in the room get it live' })
  send(@CurrentUser() user: UserDocument, @Body() dto: SendMessageDto) {
    return this.gateway.publish(user.username, dto);
  }

  @Post('chat/images')
  @LimitUploads()
  @PictureUpload()
  @PictureBody()
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Upload a picture for a message',
    description: 'It is deleted after an hour if no message uses it.',
  })
  async uploadImage(
    @CurrentUser() user: UserDocument,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return { id: await this.images.upload(needFile(file), user.username) };
  }

  @Get('chat/:room')
  @ApiOperation({ summary: 'Messages in a room, 50 at a time, oldest first' })
  history(@Param() { room }: RoomDto, @Query() { before }: HistoryDto) {
    return this.chat.history(room, before);
  }

  @Put('users/me/avatar')
  @LimitUploads()
  @PictureUpload()
  @PictureBody()
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Change your profile picture' })
  async setAvatar(
    @CurrentUser() user: UserDocument,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    const avatar = await this.auth.changeAvatar(user, needFile(file));
    const profile = { username: user.username, avatar };
    this.gateway.announceProfile(profile);
    return profile;
  }

  @Delete('users/me/avatar')
  @ApiOperation({ summary: 'Remove your profile picture' })
  async removeAvatar(@CurrentUser() user: UserDocument) {
    await this.auth.removeAvatar(user);
    const profile = { username: user.username, avatar: null };
    this.gateway.announceProfile(profile);
    return profile;
  }
}
