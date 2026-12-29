import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/**
 * The username of a deleted account, unreadable. Nobody gets it again: friends of the
 * person would take the next one for them.
 */
@Schema({ collection: 'gone_names', versionKey: false })
export class GoneName {
  @Prop({ type: String, required: true })
  _id: string;
}

export const GoneNameSchema = SchemaFactory.createForClass(GoneName);
