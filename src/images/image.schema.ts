import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/**
 * Pictures, voice messages, stickers and documents live in the database, not on disk: free hosts wipe the disk on every restart.
 * The id is a random UUID, so the addresses cannot be guessed.
 */
@Schema({ collection: 'images', versionKey: false })
export class Image {
  @Prop({ type: String, required: true })
  _id: string;

  /** Of a small file. A bigger one is in `image_parts`. */
  @Prop({ type: Buffer })
  data?: Buffer;

  @Prop({ required: true })
  type: string;

  @Prop({ required: true })
  owner: string;

  /** Of a document: what it is called when someone saves it. */
  @Prop()
  name?: string;

  /** In bytes. */
  @Prop({ default: 0 })
  size: number;

  @Prop({ type: Date, default: () => new Date() })
  createdAt: Date;

  /** Set while a file is uploaded but not used yet. MongoDB then removes it by itself. */
  @Prop({ type: Date, expires: 0 })
  expiresAt?: Date;
}

export const ImageSchema = SchemaFactory.createForClass(Image);
// For the daily limit per person.
ImageSchema.index({ owner: 1, createdAt: -1 });
