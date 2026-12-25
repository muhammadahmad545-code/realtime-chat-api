import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/** The most that is read from the database, and kept in memory, at once. */
export const PART_BYTES = 256 * 1024;

/**
 * A piece of a bigger file. In pieces, someone who takes minutes to load a file does not
 * keep all of it in the memory of the server.
 */
@Schema({ collection: 'image_parts', versionKey: false })
export class ImagePart {
  @Prop({ type: String, required: true })
  image: string;

  /** Its place, from 0. */
  @Prop({ required: true })
  n: number;

  @Prop({ type: Buffer, required: true })
  data: Buffer;

  @Prop({ type: Date, default: () => new Date() })
  createdAt: Date;
}

export const ImagePartSchema = SchemaFactory.createForClass(ImagePart);
ImagePartSchema.index({ image: 1, n: 1 }, { unique: true });
