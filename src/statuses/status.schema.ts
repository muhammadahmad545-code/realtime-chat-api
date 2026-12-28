import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { MessageImage } from '../chat/chat.schemas';

@Schema({ _id: false })
export class Viewer {
  @Prop({ required: true })
  username: string;

  @Prop({ type: Date, required: true })
  at: Date;
}

/** A text or picture that people you write with can see for a day. */
@Schema({ collection: 'statuses', versionKey: false })
export class Status {
  @Prop({ required: true })
  username: string;

  @Prop({ default: '' })
  text: string;

  /** Behind a text without a picture. */
  @Prop({ default: '' })
  colour: string;

  @Prop({ type: SchemaFactory.createForClass(MessageImage) })
  image?: MessageImage;

  @Prop({ type: [SchemaFactory.createForClass(Viewer)], default: [] })
  seenBy: Viewer[];

  @Prop({ type: Date, required: true })
  createdAt: Date;

  /** Not an index that deletes by itself: the picture must go too. */
  @Prop({ type: Date, required: true })
  expiresAt: Date;
}
export type StatusDocument = HydratedDocument<Status>;
export const StatusSchema = SchemaFactory.createForClass(Status);
StatusSchema.index({ username: 1, expiresAt: 1 });
StatusSchema.index({ expiresAt: 1 });
