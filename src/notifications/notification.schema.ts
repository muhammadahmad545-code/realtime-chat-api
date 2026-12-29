import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type NotificationType =
  | 'mention'
  | 'bill'
  | 'reply'
  | 'invite'
  | 'report'
  | 'reminder'
  | 'event';
const KEPT_FOR_SECONDS = 30 * 24 * 60 * 60;

/** Something to tell one person. An unanswered invitation also lets them into the room. */
@Schema({ collection: 'notifications', versionKey: false })
export class Notification {
  @Prop({ required: true })
  to: string;

  @Prop({ type: String, required: true })
  type: NotificationType;

  @Prop({ required: true })
  room: string;

  @Prop({ required: true })
  from: string;

  @Prop({ type: Types.ObjectId })
  messageId?: Types.ObjectId;

  /** The beginning of the message. */
  @Prop({ default: '' })
  text: string;

  @Prop({ default: false })
  read: boolean;

  @Prop({
    type: Date,
    default: () => new Date(),
    expires: KEPT_FOR_SECONDS,
  })
  createdAt: Date;
}
export type NotificationDocument = HydratedDocument<Notification>;
export const NotificationSchema = SchemaFactory.createForClass(Notification);
NotificationSchema.index({ to: 1, createdAt: -1 });
NotificationSchema.index({ room: 1 });
NotificationSchema.index({ messageId: 1 }, { sparse: true });
// One open invitation per person and room.
NotificationSchema.index(
  { to: 1, room: 1 },
  { unique: true, partialFilterExpression: { type: 'invite' } },
);
