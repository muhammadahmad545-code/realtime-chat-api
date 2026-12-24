import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Types } from 'mongoose';

/** A message someone keeps to find it again. Nobody else can see this. */
@Schema({ collection: 'saved', versionKey: false })
export class Saved {
  @Prop({ required: true })
  username: string;

  @Prop({ type: Types.ObjectId, required: true })
  messageId: Types.ObjectId;

  @Prop({ required: true })
  room: string;
}
export const SavedSchema = SchemaFactory.createForClass(Saved);
SavedSchema.index({ username: 1, messageId: 1 }, { unique: true });
SavedSchema.index({ messageId: 1 });
SavedSchema.index({ room: 1 });
