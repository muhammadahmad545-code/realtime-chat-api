import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

@Schema({ _id: false })
export class MessageImage {
  @Prop({ required: true })
  id: string;

  @Prop()
  width?: number;

  @Prop()
  height?: number;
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

  @Prop()
  clientId?: string;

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

/** One per room that has messages, so the room list never scans every message. */
@Schema({ collection: 'rooms', versionKey: false })
export class Room {
  @Prop({ required: true, unique: true })
  name: string;

  @Prop({ type: Types.ObjectId, required: true, index: true })
  lastMessageId: Types.ObjectId;
}
export const RoomSchema = SchemaFactory.createForClass(Room);

/** How far one person has read in one room. */
@Schema({ collection: 'readmarks', versionKey: false })
export class ReadMark {
  @Prop({ required: true })
  room: string;

  @Prop({ required: true })
  username: string;

  @Prop({ type: Types.ObjectId, required: true })
  messageId: Types.ObjectId;
}
export const ReadMarkSchema = SchemaFactory.createForClass(ReadMark);
ReadMarkSchema.index({ room: 1, username: 1 }, { unique: true });
ReadMarkSchema.index({ username: 1 });
