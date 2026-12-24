import { ApiProperty } from '@nestjs/swagger';
import {
  IsBoolean,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export const ROOM_NAME = /^[a-z0-9][a-z0-9-]{0,29}$/;

export class RoomDto {
  @ApiProperty({ example: 'general' })
  @IsString()
  @Matches(ROOM_NAME, {
    message:
      'Room names use small letters, numbers and dashes, up to 30 characters',
  })
  room: string;
}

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
}

export class TypingDto extends RoomDto {
  @IsBoolean()
  typing: boolean;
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
}
