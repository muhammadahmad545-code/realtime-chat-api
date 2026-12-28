import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsLatitude,
  IsLongitude,
  IsMongoId,
  IsNumber,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { CanBeMissing } from '../../common/missing';
import { IsEmoji } from '../../common/emoji';
import { GAMES } from '../../games/rules';
import type { GameKind } from '../../games/rules';
import { RoomDto } from '../../rooms/rooms.dto';
import { OneLine, OneLines, Trim } from '../../users/users.dto';

/** Five minutes. */
export const MAX_VOICE_SECONDS = 300;
export const MAX_POLL_OPTIONS = 10;
export const MAX_LIST_ITEMS = 50;
const MAX_BILL_PEOPLE = 50;
const MAX_PAGE = 100;
export const MAX_EVENT_MINUTES = 7 * 24 * 60;
const LIST_ITEM_LENGTH = 'Each thing on it needs 1 to 120 characters';

export class SendMessageDto extends RoomDto {
  @ApiProperty({ example: 'Hello everyone', required: false, maxLength: 2000 })
  @CanBeMissing()
  @IsString()
  @MaxLength(2000, { message: 'Messages can be up to 2000 characters' })
  content?: string;

  @ApiProperty({
    required: false,
    description: 'Id of a picture sent to POST /chat/images just before',
  })
  @CanBeMissing()
  @IsUUID()
  imageId?: string;

  @ApiProperty({ required: false, description: 'Picture width in pixels' })
  @CanBeMissing()
  @IsInt()
  @Min(1)
  @Max(20_000)
  imageWidth?: number;

  @ApiProperty({ required: false, description: 'Picture height in pixels' })
  @CanBeMissing()
  @IsInt()
  @Min(1)
  @Max(20_000)
  imageHeight?: number;

  @ApiProperty({
    required: false,
    description:
      'Id of a recording sent to POST /chat/voice just before. It is sent without text or picture.',
  })
  @CanBeMissing()
  @IsUUID()
  voiceId?: string;

  @ApiProperty({ required: false, description: 'Length of the recording' })
  @CanBeMissing()
  @IsInt()
  @Min(1)
  @Max(MAX_VOICE_SECONDS)
  voiceSeconds?: number;

  @ApiProperty({
    required: false,
    description:
      'Id of a document sent to POST /chat/files just before. `content` can say something about it.',
  })
  @CanBeMissing()
  @IsUUID()
  fileId?: string;

  @ApiProperty({
    required: false,
    example: 'thumbs-up',
    description:
      'A name from the pack that everybody has, or the id of one of your own stickers. It is sent on its own.',
  })
  @CanBeMissing()
  @IsString()
  @MaxLength(40)
  sticker?: string;

  @ApiProperty({
    required: false,
    type: [String],
    description: 'Makes this a poll; `content` is the question',
  })
  @CanBeMissing()
  @IsArray()
  @ArrayMinSize(2, { message: 'A poll needs at least two answers' })
  @ArrayMaxSize(MAX_POLL_OPTIONS, {
    message: `A poll can have up to ${MAX_POLL_OPTIONS} answers`,
  })
  @OneLines()
  @IsString({ each: true })
  @Length(1, 80, {
    each: true,
    message: 'Each answer needs 1 to 80 characters',
  })
  @ArrayUnique((text: unknown) => String(text).toLowerCase(), {
    message: 'Two answers are the same',
  })
  pollOptions?: string[];

  @ApiProperty({ required: false, description: 'More than one answer allowed' })
  @CanBeMissing()
  @IsBoolean()
  pollMultiple?: boolean;

  @ApiProperty({
    required: false,
    example: '2030-01-31T18:00:00.000Z',
    description: 'Makes this an event that starts then; `content` is its name',
  })
  @CanBeMissing()
  @IsISO8601({ strict: true }, { message: 'Choose a date and a time' })
  eventAt?: string;

  @ApiProperty({ required: false, description: 'How long the event takes' })
  @CanBeMissing()
  @IsInt()
  @Min(5)
  @Max(MAX_EVENT_MINUTES)
  eventMinutes?: number;

  @ApiProperty({
    required: false,
    maxLength: 500,
    description: 'An address or a link. Links from a map are often long.',
  })
  @CanBeMissing()
  @OneLine()
  @IsString()
  @MaxLength(500, { message: 'The place can be up to 500 characters' })
  eventPlace?: string;

  @ApiProperty({
    required: false,
    type: [String],
    description:
      'Makes this a list that everyone ticks off together; `content` is its name',
  })
  @CanBeMissing()
  @IsArray()
  @ArrayMinSize(1, { message: 'A checklist needs something on it' })
  @ArrayMaxSize(MAX_LIST_ITEMS, {
    message: `A checklist can have up to ${MAX_LIST_ITEMS} things on it`,
  })
  @OneLines()
  @IsString({ each: true })
  @Length(1, 120, { each: true, message: LIST_ITEM_LENGTH })
  listItems?: string[];

  @ApiProperty({
    required: false,
    example: 31.5204,
    description: 'Makes this a location, together with `lng`',
  })
  @CanBeMissing()
  @IsLatitude()
  @IsNumber()
  lat?: number;

  @ApiProperty({ required: false, example: 74.3587 })
  @CanBeMissing()
  @IsLongitude()
  @IsNumber()
  lng?: number;

  @ApiProperty({
    required: false,
    description: 'The username of someone whose contact you send',
  })
  @CanBeMissing()
  @IsString()
  @Length(1, 100)
  contact?: string;

  @ApiProperty({
    required: false,
    enum: GAMES,
    description:
      'Asks someone to play: "three" is tic-tac-toe, "four" is four in a row',
  })
  @CanBeMissing()
  @IsIn(GAMES)
  game?: GameKind;

  @ApiProperty({
    required: false,
    example: 600_000,
    description:
      'Makes this a bill; `content` is what for. In hundredths: 600000 is 6000.00.',
  })
  @CanBeMissing()
  @IsInt({ message: 'Write how much it was' })
  @Min(1, { message: 'Write how much it was' })
  @Max(100_000_000_000, { message: 'This is too much for one bill' })
  billAmount?: number;

  @ApiProperty({ required: false, example: 'PKR' })
  @CanBeMissing()
  @Matches(/^[A-Z]{3}$/, { message: 'Choose a currency' })
  billCurrency?: string;

  @ApiProperty({
    required: false,
    description:
      'Username of the person who paid the whole bill. Empty when nobody has paid yet, and you when it is missing.',
  })
  @CanBeMissing()
  @IsString()
  @MaxLength(100)
  billPaidBy?: string;

  @ApiProperty({
    required: false,
    type: [String],
    description: 'Usernames of everyone who shares it, with or without you',
  })
  @CanBeMissing()
  @IsArray()
  @ArrayMinSize(1, { message: 'Choose who shares the cost' })
  @ArrayMaxSize(MAX_BILL_PEOPLE, {
    message: `Up to ${MAX_BILL_PEOPLE} people can share a bill`,
  })
  @IsString({ each: true })
  @ArrayUnique()
  billPeople?: string[];

  @ApiProperty({
    required: false,
    description:
      'The other person can open the picture one time. Only between two people.',
  })
  @CanBeMissing()
  @IsBoolean()
  once?: boolean;

  @ApiProperty({
    required: false,
    description:
      'Id of the status this answers. Only in your conversation with its owner.',
  })
  @CanBeMissing()
  @IsMongoId()
  statusId?: string;

  @ApiProperty({
    required: false,
    description:
      'A UUID made by the app. Sending the same one again never creates a second message.',
  })
  @CanBeMissing()
  @IsUUID()
  clientId?: string;

  @ApiProperty({
    required: false,
    description: 'Id of the message this one answers',
  })
  @CanBeMissing()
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

export class VoteDto {
  @ApiProperty({
    type: [Number],
    description:
      'Places of the answers you choose, starting at 0. They replace your earlier vote; an empty list takes it back.',
  })
  @IsArray()
  @ArrayMaxSize(MAX_POLL_OPTIONS)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(0, { each: true })
  options: number[];
}

export class ListItemDto {
  @ApiProperty({ maxLength: 120 })
  @OneLine()
  @IsString()
  @Length(1, 120, { message: LIST_ITEM_LENGTH })
  text: string;
}

export class ListItemIdDto extends MessageIdDto {
  @IsUUID()
  item: string;
}

export class DoneDto {
  @ApiProperty({ description: 'false puts it back on the list' })
  @IsBoolean()
  done: boolean;
}

export class ForwardDto extends RoomDto {
  @ApiProperty({ required: false, description: 'Like when sending a message' })
  @CanBeMissing()
  @IsUUID()
  clientId?: string;
}

export class SearchMessagesDto {
  @ApiProperty({ minLength: 2, maxLength: 60 })
  @Trim()
  @IsString()
  @Length(2, 60, { message: 'Search for 2 to 60 characters' })
  q: string;
}

export const SHARED = ['pictures', 'files', 'links', 'recordings'] as const;
export type Shared = (typeof SHARED)[number];

export class SharedDto {
  @ApiProperty({ enum: SHARED })
  @IsIn(SHARED)
  kind: Shared;

  @ApiProperty({ required: false, description: 'Id of the oldest you have' })
  @CanBeMissing()
  @IsMongoId()
  before?: string;
}

export class OpenRoomDto extends RoomDto {
  /** With false it only opens when you are a member already. */
  @CanBeMissing()
  @IsBoolean()
  join?: boolean;
}

export class TypingDto extends RoomDto {
  @IsBoolean()
  typing: boolean;
}

export class SwitchDto {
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
  @CanBeMissing()
  @IsMongoId()
  before?: string;

  @ApiProperty({
    required: false,
    description: 'Id of the newest message you have; returns the ones after it',
  })
  @CanBeMissing()
  @IsMongoId()
  after?: string;

  @ApiProperty({
    required: false,
    description: 'Id of a message to show together with the ones around it',
  })
  @CanBeMissing()
  @IsMongoId()
  around?: string;

  @ApiProperty({
    required: false,
    maximum: MAX_PAGE,
    description: 'How many at a time. 50 when it is missing.',
  })
  @CanBeMissing()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE)
  limit?: number;
}
