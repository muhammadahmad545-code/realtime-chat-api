import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/** A sticker someone made or kept. The file itself is among the images. */
@Schema({ collection: 'stickers', versionKey: false })
export class Sticker {
  @Prop({ required: true })
  username: string;

  /** Id of the image. Several people can have the same one. */
  @Prop({ required: true })
  image: string;
}
export const StickerSchema = SchemaFactory.createForClass(Sticker);
StickerSchema.index({ username: 1, image: 1 }, { unique: true });
StickerSchema.index({ image: 1 });
