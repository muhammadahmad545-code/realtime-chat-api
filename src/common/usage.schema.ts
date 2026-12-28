import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/** What somebody has used up today. Kept here, because a free server restarts often. */
@Schema({ collection: 'usage', versionKey: false })
export class Usage {
  /** What it is, who used it and the day. */
  @Prop({ type: String, required: true })
  _id: string;

  @Prop({ required: true })
  used: number;

  /** MongoDB removes it by itself after this moment. */
  @Prop({ type: Date, required: true, expires: 0 })
  expiresAt: Date;
}
export const UsageSchema = SchemaFactory.createForClass(Usage);
