import { ApiProperty } from '@nestjs/swagger';
import {
  IsBoolean,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { IsEmoji } from '../../common/emoji';
import { RoomDto } from '../../rooms/rooms.dto';
import { Trim } from '../../users/users.dto';

export class SendMessageDto extends RoomDto {
  @ApiProperty({ example: 'Hello everyone', required: false, maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000, { message: 'Messages can be up to 2000 characters' })
  content?: string;

  @ApiProperty({
    required: false,
    description: 'Id of a picture sent to POST /chat/images just before',
  })
  @IsOptional()
  @IsUUID()
  imageId?: string;

  @ApiProperty({ required: false, description: 'Picture width in pixels' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(20_000)
  imageWidth?: number;

  @ApiProperty({ required: false, description: 'Picture height in pixels' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(20_000)
  imageHeight?: number;

  @ApiProperty({
    required: false,
    description:
      'A UUID made by the app. Sending the same one again never creates a second message.',
  })
  @IsOptional()
  @IsUUID()
  clientId?: string;

  @ApiProperty({
    required: false,
    description: 'Id of the message this one answers',
  })
  @IsOptional()
  @IsMongoId()
  replyTo?: string;
}

export class MessageIdDto {
  @IsMongoId()
  id: string;
}

export class EditMessageDto {
  @ApiProperty({ maxLength: 2000 })
  @IsString()
  @MaxLength(2000, { message: 'Messages can be up to 2000 characters' })
  content: string;
}

export class ReactDto {
  @ApiProperty({ example: '👍' })
  @IsString()
  @IsEmoji()
  emoji: string;

  @ApiProperty({ description: 'false takes your reaction back' })
  @IsBoolean()
  on: boolean;
}

export class PinDto {
  @ApiProperty()
  @IsBoolean()
  pinned: boolean;
}

export class SearchMessagesDto {
  @ApiProperty({ minLength: 2, maxLength: 60 })
  @Trim()
  @IsString()
  @Length(2, 60, { message: 'Search for 2 to 60 characters' })
  q: string;
}

export class TypingDto extends RoomDto {
  @IsBoolean()
  typing: boolean;
}

export class BrowseDto {
  @IsBoolean()
  on: boolean;
}

export class SeenDto extends RoomDto {
  @IsMongoId()
  messageId: string;
}

export class HistoryDto {
  @ApiProperty({
    required: false,
    description:
      'Id of the oldest message you have; returns the ones before it',
  })
  @IsOptional()
  @IsMongoId()
  before?: string;

  @ApiProperty({
    required: false,
    description: 'Id of the newest message you have; returns the ones after it',
  })
  @IsOptional()
  @IsMongoId()
  after?: string;

  @ApiProperty({
    required: false,
    description: 'Id of a message to show together with the ones around it',
  })
  @IsOptional()
  @IsMongoId()
  around?: string;
}
