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

  @Prop({ type: Types.ObjectId })
  replyTo?: Types.ObjectId;

  /** Members named with @ in the text. */
  @Prop({ type: [String], default: undefined })
  mentions?: string[];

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
MessageSchema.index(
  { room: 1, pinnedAt: -1 },
  { partialFilterExpression: { pinnedAt: { $exists: true } } },
);
