import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { GAME_NAMES, GAMES } from '../games/rules';
import type { GameKind } from '../games/rules';

@Schema({ _id: false })
export class MessageImage {
  @Prop({ required: true })
  id: string;

  @Prop()
  width?: number;

  @Prop()
  height?: number;
}

@Schema({ _id: false })
export class MessageVoice {
  @Prop({ required: true })
  id: string;

  @Prop({ required: true })
  seconds: number;
}

/** A document. Its name and size are what the server saw, not what the sender says. */
@Schema({ _id: false })
export class MessageFile {
  @Prop({ required: true })
  id: string;

  @Prop({ required: true })
  name: string;

  @Prop({ required: true })
  size: number;
}

@Schema({ _id: false })
export class Vote {
  /** Place in the list of options. */
  @Prop({ required: true })
  option: number;

  @Prop({ required: true })
  username: string;
}

/** The question is the text of the message, so search and previews find it. */
@Schema({ _id: false })
export class Poll {
  @Prop({ type: [String], required: true })
  options: string[];

  @Prop({ default: false })
  multiple: boolean;

  @Prop({ type: [SchemaFactory.createForClass(Vote)], default: [] })
  votes: Vote[];

  @Prop({ type: Date })
  closedAt?: Date;
}

export const ANSWERS = ['going', 'maybe', 'no'] as const;
export type Answer = (typeof ANSWERS)[number];

@Schema({ _id: false })
export class EventAnswer {
  @Prop({ required: true })
  username: string;

  @Prop({ type: String, required: true, enum: ANSWERS })
  answer: Answer;
}

/** Something people meet for. Its name is the text of the message. */
@Schema({ _id: false })
export class ChatEvent {
  @Prop({ type: Date, required: true })
  startsAt: Date;

  @Prop({ default: '' })
  place: string;

  @Prop({ type: [SchemaFactory.createForClass(EventAnswer)], default: [] })
  answers: EventAnswer[];

  /** Not known for every event. */
  @Prop({ type: Date })
  endsAt?: Date;

  /** When to remind the people who come. Taken away once that is done. */
  @Prop({ type: Date })
  remindAt?: Date;

  @Prop({ type: Date })
  cancelledAt?: Date;
}

/** Something to do or to bring. */
@Schema({ _id: false })
export class ListItem {
  @Prop({ required: true })
  id: string;

  @Prop({ required: true })
  text: string;

  /** Who added it. */
  @Prop({ required: true })
  by: string;

  @Prop()
  doneBy?: string;
}

/** A list that everyone in the chat ticks off together. Its name is the text of the message. */
@Schema({ _id: false })
export class ChatList {
  @Prop({ type: [SchemaFactory.createForClass(ListItem)], default: [] })
  items: ListItem[];
}

@Schema({ _id: false })
export class Location {
  @Prop({ required: true })
  lat: number;

  @Prop({ required: true })
  lng: number;
}

/** The sender asked for it and is the first player. Who plays against them joins later. */
@Schema({ _id: false })
export class Game {
  @Prop({ type: String, required: true, enum: GAMES })
  kind: GameKind;

  @Prop({ type: [String], required: true })
  players: string[];

  /** Fields or columns, one after the other: see rules.ts. */
  @Prop({ type: [Number], default: [] })
  moves: number[];

  @Prop({ type: String })
  end?: 'won' | 'draw' | 'stopped';

  @Prop()
  winner?: string;
}

@Schema({ _id: false })
export class Share {
  @Prop({ required: true })
  username: string;

  /** In hundredths, so that nothing is lost by rounding. */
  @Prop({ required: true })
  amount: number;

  @Prop({ type: Date })
  paidAt?: Date;
}

/** Something that several people share the cost of. What it was is the text of the message. */
@Schema({ _id: false })
export class Bill {
  @Prop({ required: true })
  amount: number;

  @Prop({ required: true })
  currency: string;

  /** Who paid all of it, or empty when nobody has. Older bills were paid by the sender. */
  @Prop()
  payer?: string;

  @Prop({ type: [SchemaFactory.createForClass(Share)], required: true })
  shares: Share[];

  /** Messages disappeared in this chat when it was sent. */
  @Prop()
  disappears?: boolean;
}

/** The picture can be looked at one time. A little later it is really gone. */
@Schema({ _id: false })
export class Once {
  @Prop({ default: false })
  opened: boolean;

  @Prop({ type: Date })
  openedAt?: Date;
}

/** "failed": it was answered, but the two browsers did not reach each other. */
export type CallResult = 'answered' | 'declined' | 'missed' | 'failed';
/** A call that is over. The sender is the person who called. */
@Schema({ _id: false })
export class CallRecord {
  @Prop({ required: true })
  video: boolean;

  @Prop({ required: true })
  seconds: number;

  @Prop({ type: String, required: true })
  result: CallResult;
}

/** The status that a message answers, as it was then: it is gone after a day. */
@Schema({ _id: false })
export class AboutStatus {
  @Prop({ default: '' })
  text: string;

  @Prop({ default: false })
  hasImage: boolean;
}

@Schema({ _id: false })
export class Reaction {
  @Prop({ required: true })
  emoji: string;

  @Prop({ required: true })
  username: string;
}

@Schema({
  collection: 'messages',
  timestamps: { createdAt: true, updatedAt: false },
  versionKey: false,
})
export class Message {
  @Prop({ required: true })
  room: string;

  @Prop({ required: true })
  sender: string;

  @Prop({ default: '' })
  content: string;

  @Prop({ type: SchemaFactory.createForClass(MessageImage) })
  image?: MessageImage;

  @Prop({ type: SchemaFactory.createForClass(MessageVoice) })
  voice?: MessageVoice;

  @Prop({ type: SchemaFactory.createForClass(MessageFile) })
  file?: MessageFile;

  /** A name from the pack that everybody has, or the id of an image. */
  @Prop()
  sticker?: string;

  @Prop({ type: SchemaFactory.createForClass(Poll) })
  poll?: Poll;

  @Prop({ type: SchemaFactory.createForClass(ChatEvent) })
  event?: ChatEvent;

  @Prop({ type: SchemaFactory.createForClass(ChatList) })
  list?: ChatList;

  @Prop({ type: SchemaFactory.createForClass(Location) })
  location?: Location;

  /** The username of someone the sender recommends. */
  @Prop()
  contact?: string;

  @Prop({ type: SchemaFactory.createForClass(CallRecord) })
  call?: CallRecord;

  @Prop({ type: SchemaFactory.createForClass(AboutStatus) })
  about?: AboutStatus;

  @Prop({ type: SchemaFactory.createForClass(Game) })
  game?: Game;

  @Prop({ type: SchemaFactory.createForClass(Bill) })
  bill?: Bill;

  @Prop({ type: SchemaFactory.createForClass(Once) })
  once?: Once;

  /** Passed on from another chat. It does not say from where or whom. */
  @Prop()
  forwarded?: boolean;

  @Prop({ type: Types.ObjectId })
  replyTo?: Types.ObjectId;

  /** Members named with @ in the text. */
  @Prop({ type: [String], default: undefined })
  mentions?: string[];

  /** Written for everyone in the group, with @everyone. */
  @Prop()
  everyone?: boolean;

  @Prop({
    type: [SchemaFactory.createForClass(Reaction)],
    default: undefined,
  })
  reactions?: Reaction[];

  @Prop()
  clientId?: string;

  @Prop({ type: Date })
  editedAt?: Date;

  /** The text and picture are really gone; only the place in the conversation stays. */
  @Prop({ type: Date })
  deletedAt?: Date;

  @Prop({ type: Date })
  pinnedAt?: Date;

  /** People who deleted it for themselves only. */
  @Prop({ type: [String], default: undefined })
  hiddenFor?: string[];

  /** In chats where messages disappear: when this one does. */
  @Prop({ type: Date })
  expiresAt?: Date;

  createdAt: Date;
}

export type MessageDocument = HydratedDocument<Message>;
export const MessageSchema = SchemaFactory.createForClass(Message);
MessageSchema.index({ room: 1, _id: -1 });
// The same message sent twice (after a lost reply, say) is stored once.
MessageSchema.index(
  { sender: 1, clientId: 1 },
  { unique: true, partialFilterExpression: { clientId: { $exists: true } } },
);
// Not an index that deletes by itself: pictures and open pages must follow.
MessageSchema.index({ expiresAt: 1 }, { sparse: true });
MessageSchema.index({ 'event.remindAt': 1 }, { sparse: true });
MessageSchema.index(
  { room: 1, 'event.startsAt': 1 },
  { partialFilterExpression: { 'event.startsAt': { $exists: true } } },
);
MessageSchema.index(
  { room: 1, pinnedAt: -1 },
  { partialFilterExpression: { pinnedAt: { $exists: true } } },
);

MessageSchema.index({ 'once.openedAt': 1 }, { sparse: true });
MessageSchema.index(
  { room: 1, 'bill.amount': 1 },
  { partialFilterExpression: { 'bill.amount': { $exists: true } } },
);
MessageSchema.index({ 'bill.shares.username': 1 }, { sparse: true });
MessageSchema.index({ 'bill.payer': 1 }, { sparse: true });

// To know whether a sticker is still needed.
MessageSchema.index({ sticker: 1 }, { sparse: true });

type Told = Pick<Message, 'content'> & {
  voice?: object | null;
  file?: { name: string } | null;
  sticker?: string | null;
  location?: object | null;
  contact?: string | object | null;
  call?: { video: boolean; result: CallResult } | null;
  game?: { kind: GameKind } | null;
  bill?: object | null;
  once?: object | null;
};

/** What a message without a text is. */
const whatItIs = (message: Told) => {
  if (message.voice) return 'a voice message';
  if (message.sticker) return 'a sticker';
  if (message.location) return 'a location';
  if (message.contact) return 'a contact';
  if (message.game) return 'a game';
  if (message.once) return 'a one-time picture';
  return 'a picture';
};

/** What a message says in lists and notifications. */
export const shortText = (message: Told) => {
  const { content, call, game } = message;
  if (content) return message.bill ? `Bill: ${content}` : content;
  if (game) return `Wants to play ${GAME_NAMES[game.kind]}`;
  if (call) {
    const kind = call.video ? 'video call' : 'voice call';
    return call.result === 'answered'
      ? kind.replace('v', 'V')
      : `Missed ${kind}`;
  }
  return `Sent ${message.file?.name ?? whatItIs(message)}`;
};

/** The same for the people who look at a report. */
export const whatItSays = (message: Told) =>
  message.content ||
  (message.file?.name ?? whatItIs(message).replace('a', 'A'));

type Files = Pick<Message, 'image' | 'voice' | 'file'>;
/** Ids of the files that belong to messages, and go when they go. */
export const filesIn = (...messages: Files[]): string[] =>
  messages.flatMap(({ image, voice, file }) =>
    [image, voice, file].flatMap((one) => one?.id ?? []),
  );

export const NOT_DELETED = { deletedAt: { $exists: false } };
