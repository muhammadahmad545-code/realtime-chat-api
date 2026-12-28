import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

/** The sender of messages whose account is gone. Nobody can have this as a username. */
export const NOBODY = '[deleted]';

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

// To know whether a sticker is still needed.
MessageSchema.index({ sticker: 1 }, { sparse: true });

/** What a message says in lists and notifications. */
export const shortText = ({
  content,
  voice,
  file,
  sticker,
}: Pick<Message, 'content'> & {
  voice?: object | null;
  file?: { name: string } | null;
  sticker?: string | null;
}) => {
  if (content) return content;
  if (voice) return 'Sent a voice message';
  if (sticker) return 'Sent a sticker';
  return file ? `Sent ${file.name}` : 'Sent a picture';
};

type Files = Pick<Message, 'image' | 'voice' | 'file'>;
/** Ids of the files that belong to messages, and go when they go. */
export const filesIn = (...messages: Files[]): string[] =>
  messages.flatMap(({ image, voice, file }) =>
    [image, voice, file].flatMap((one) => one?.id ?? []),
  );
