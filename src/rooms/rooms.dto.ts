import { ApiProperty, OmitType } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayUnique,
  Equals,
  IsArray,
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
import { OneLine, OneLines, Trim } from '../users/users.dto';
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

export const MAX_LISTS_PER_CHAT = 5;
const MAX_LIST_NAME = 24;
const LIST_NAME = {
  message: `The name of a list needs 1 to ${MAX_LIST_NAME} characters`,
};
/** The website knows what they look like. */
const LOOK = /^[a-z]{0,20}$/;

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

  @ApiProperty({
    required: false,
    type: [String],
    example: ['Work'],
    description:
      'Your own lists that this chat is on. Replaces what was there.',
  })
  @CanBeMissing()
  @IsArray()
  @ArrayMaxSize(MAX_LISTS_PER_CHAT, {
    message: `A chat can be on up to ${MAX_LISTS_PER_CHAT} lists`,
  })
  @OneLines()
  @IsString({ each: true })
  @Length(1, MAX_LIST_NAME, { each: true, ...LIST_NAME })
  @ArrayUnique((name: unknown) => String(name).toLowerCase(), {
    message: 'Two lists have the same name',
  })
  lists?: string[];

  @ApiProperty({
    required: false,
    example: 'violet',
    description: 'The colour of this chat for you. Empty for the usual one.',
  })
  @CanBeMissing()
  @Matches(LOOK, { message: 'There is no such colour' })
  colour?: string;

  @ApiProperty({ required: false, example: 'dots' })
  @CanBeMissing()
  @Matches(LOOK, { message: 'There is no such background' })
  backdrop?: string;

  @ApiProperty({
    required: false,
    example: 'bell',
    description: 'What you hear when someone writes here. Empty for as usual.',
  })
  @CanBeMissing()
  @Matches(LOOK, { message: 'There is no such sound' })
  sound?: string;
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

export class ListOfChatsDto {
  @ApiProperty({ example: 'Work' })
  @OneLine()
  @IsString()
  @Length(1, MAX_LIST_NAME, LIST_NAME)
  name: string;

  @ApiProperty({
    required: false,
    description: 'The name it had until now. Leave it out for a new list.',
  })
  @CanBeMissing()
  @OneLine()
  @IsString()
  before?: string;

  @ApiProperty({
    type: [String],
    description: 'All chats that are on it. With none, the list is deleted.',
  })
  @IsArray()
  @ArrayMaxSize(2000)
  @IsString({ each: true })
  rooms: string[];
}
