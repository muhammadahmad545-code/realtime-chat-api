import { ApiProperty } from '@nestjs/swagger';
import {
  IsBoolean,
  IsBooleanString,
  IsIn,
  IsInt,
  IsMongoId,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { CanBeMissing } from '../common/missing';
import { IsEmoji } from '../common/emoji';
import { Trim } from '../users/users.dto';
import { KEEP_HOURS, MAX_MEMBERS, NOTIFY, Notify } from './rooms.schemas';

export const ROOM_NAME = /^[a-z0-9][a-z0-9-]{0,29}$/;
/** A room, or a conversation between two people. */
const ANY_NAME = /^([a-z0-9][a-z0-9-]{0,29}|dm\.[0-9a-f]{24})$/;

export class RoomDto {
  @ApiProperty({ example: 'general' })
  @IsString()
  @Matches(ANY_NAME, {
    message:
      'Room names use small letters, numbers and dashes, up to 30 characters',
  })
  room: string;
}

export class ChangeRoomDto {
  @ApiProperty({ required: false, maxLength: 200 })
  @CanBeMissing()
  @Trim()
  @IsString()
  @MaxLength(200, { message: 'A description can be up to 200 characters' })
  description?: string;

  @ApiProperty({ required: false, example: '🏏' })
  @ValidateIf(({ icon }: ChangeRoomDto) => icon !== undefined && icon !== '')
  @IsString()
  @IsEmoji()
  icon?: string;

  @ApiProperty({ required: false, enum: ['public', 'private'] })
  @CanBeMissing()
  @IsIn(['public', 'private'])
  visibility?: 'public' | 'private';

  @ApiProperty({ required: false, minimum: 2, maximum: MAX_MEMBERS })
  @CanBeMissing()
  @IsInt({ message: 'The limit must be a whole number' })
  @Min(2, { message: 'A room needs space for at least 2 people' })
  @Max(MAX_MEMBERS, { message: `A room can have up to ${MAX_MEMBERS} people` })
  capacity?: number;
}

export class CreateRoomDto extends ChangeRoomDto {
  @ApiProperty({ example: 'weekend-cricket' })
  @IsString()
  @Matches(ROOM_NAME, {
    message:
      'Room names use small letters, numbers and dashes, up to 30 characters',
  })
  name: string;
}

export class UsernameDto {
  @ApiProperty({ example: 'ahmad' })
  @IsString()
  @MaxLength(100)
  username: string;
}

export class RoomMemberDto extends RoomDto {
  @ApiProperty({ example: 'ahmad' })
  @IsString()
  @MaxLength(100)
  username: string;
}

export class RoomReportDto extends RoomDto {
  @IsMongoId()
  id: string;
}

export class ChangeMemberDto {
  @ApiProperty({ required: false, enum: ['member', 'admin'] })
  @CanBeMissing()
  @IsIn(['member', 'admin'])
  role?: 'member' | 'admin';

  @ApiProperty({
    required: false,
    description: 'Minutes during which they may read but not write; 0 ends it',
  })
  @CanBeMissing()
  @IsInt()
  @Min(0)
  @Max(7 * 24 * 60)
  muteMinutes?: number;
}

export class RemoveMemberDto {
  @ApiProperty({ required: false, description: 'Also stop them coming back' })
  @CanBeMissing()
  @IsBooleanString()
  ban?: string;
}

export class MyRoomDto {
  @ApiProperty({ required: false, enum: NOTIFY })
  @CanBeMissing()
  @IsIn(NOTIFY)
  notify?: Notify;

  @ApiProperty({ required: false, description: 'Keep above your other chats' })
  @CanBeMissing()
  @IsBoolean()
  top?: boolean;
}

export class TimerDto {
  @ApiProperty({ enum: KEEP_HOURS, description: '0 keeps messages for good' })
  @IsIn(KEEP_HOURS)
  hours: number;
}

export class InviteCodeDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{22}$/, { message: 'This invitation is not valid' })
  code: string;
}

export class ReportDto {
  @ApiProperty({ required: false, maxLength: 300 })
  @CanBeMissing()
  @Trim()
  @IsString()
  @MaxLength(300, { message: 'A reason can be up to 300 characters' })
  reason?: string;
}
