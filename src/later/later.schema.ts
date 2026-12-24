import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

/** A message someone wrote now, to be sent at a later time. */
@Schema({ collection: 'later', versionKey: false })
export class Later {
  @Prop({ required: true })
  username: string;

  @Prop({ required: true })
  room: string;

  @Prop({ required: true })
  content: string;

  @Prop({ type: Date, required: true })
  sendAt: Date;

  /** Set when they had sent too much at once. Others do not have to wait for it. */
  @Prop({ type: Date })
  waitUntil?: Date;

  /** Given to the message, so that it is never sent twice, even after a crash. */
  @Prop({ required: true })
  clientId: string;

  /** Why it could not be sent. It then waits for the person to decide. */
  @Prop()
  problem?: string;
}
export type LaterDocument = HydratedDocument<Later>;
export const LaterSchema = SchemaFactory.createForClass(Later);
LaterSchema.index({ sendAt: 1 });
LaterSchema.index({ username: 1, sendAt: 1 });
LaterSchema.index({ room: 1 });
