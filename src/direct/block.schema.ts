import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/** Someone who does not want direct messages or invitations from another person. */
@Schema({ collection: 'blocks', versionKey: false })
export class Block {
  @Prop({ required: true })
  by: string;

  @Prop({ required: true })
  username: string;

  @Prop({ type: Date, default: () => new Date() })
  createdAt: Date;
}
export const BlockSchema = SchemaFactory.createForClass(Block);
BlockSchema.index({ by: 1, username: 1 }, { unique: true });
BlockSchema.index({ username: 1 });
