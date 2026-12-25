import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

/** Someone wants to be told about a message again at a later time. */
@Schema({ collection: 'reminders', versionKey: false })
export class Reminder {
  @Prop({ required: true })
  username: string;

  @Prop({ type: Types.ObjectId, required: true })
  messageId: Types.ObjectId;

  @Prop({ required: true })
  room: string;

  @Prop({ type: Date, required: true })
  at: Date;
}
export type ReminderDocument = HydratedDocument<Reminder>;
export const ReminderSchema = SchemaFactory.createForClass(Reminder);
ReminderSchema.index({ username: 1, messageId: 1 }, { unique: true });
ReminderSchema.index({ at: 1 });
ReminderSchema.index({ messageId: 1 });
ReminderSchema.index({ room: 1 });
