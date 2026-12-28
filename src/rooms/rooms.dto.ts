import { ApiProperty, OmitType } from '@nestjs/swagger';
import {
  Equals,
  IsBoolean,
  IsBooleanString,
  IsIn,
  IsInt,
  IsMongoId,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { CanBeMissing } from '../common/missing';
import { IsEmoji } from '../common/emoji';
import { OneLine, Trim } from '../users/users.dto';
import { KEEP_HOURS, MAX_MEMBERS, NOTIFY, Notify } from './rooms.schemas';

/** A group, or a conversation between two people. */
const ANY_NAME = /^([a-z0-9][a-z0-9-]{0,29}|dm\.[0-9a-f]{24})$/;

export class RoomDto {
  @ApiProperty({ example: 'general' })
  @IsString()
  @Matches(ANY_NAME, {
    message: 'There is no chat with such an address',
  })
  room: string;
}

const Title = () =>
  Length(1, 50, { message: 'A group needs a name of 1 to 50 characters' });

export class ChangeRoomDto {
  @ApiProperty({ required: false, maxLength: 50 })
  @CanBeMissing()
  @OneLine()
  @IsString()
  @Title()
  title?: string;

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
  @Min(2, { message: 'A group needs space for at least 2 people' })
  @Max(MAX_MEMBERS, { message: `A group can have up to ${MAX_MEMBERS} people` })
  capacity?: number;

  @ApiProperty({
    required: false,
    description: 'Only the owner and admins write; everyone else reads',
  })
  @CanBeMissing()
  @IsBoolean()
  adminsOnly?: boolean;
}

export class CreateRoomDto extends OmitType(ChangeRoomDto, ['title']) {
  @ApiProperty({ example: 'Weekend cricket', maxLength: 50 })
  @OneLine()
  @IsString()
  @Title()
  title: string;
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

export class MyRoomsDto {
  @ApiProperty({ required: false, example: 'true' })
  @CanBeMissing()
  @IsBooleanString()
  off?: string;
}

export class MyRoomDto {
  @ApiProperty({ required: false, enum: NOTIFY })
  @CanBeMissing()
  @IsIn(NOTIFY)
  notify?: Notify;

  @ApiProperty({
    required: false,
    description: 'With notify "off": minutes until the old choice counts again',
  })
  @CanBeMissing()
  @IsInt()
  @Min(1)
  @Max(30 * 24 * 60)
  quietMinutes?: number;

  @ApiProperty({
    required: false,
    description: 'Ends a mute: what you chose before it counts again',
  })
  @CanBeMissing()
  @Equals(true)
  unmute?: true;

  @ApiProperty({ required: false, description: 'Among your favourites' })
  @CanBeMissing()
  @IsBoolean()
  favourite?: boolean;

  @ApiProperty({ required: false, description: 'Keep above your other chats' })
  @CanBeMissing()
  @IsBoolean()
  top?: boolean;

  @ApiProperty({
    required: false,
    description: 'Put aside, without notifications unless someone calls you',
  })
  @CanBeMissing()
  @IsBoolean()
  archived?: boolean;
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
