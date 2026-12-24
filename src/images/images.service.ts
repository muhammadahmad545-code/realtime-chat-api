import {
  BadRequestException,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'crypto';
import { Model } from 'mongoose';
import { Image } from './image.schema';
import { detectImageType } from './image-type';

export const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const UNUSED_IMAGE_LIFETIME_MS = 60 * 60 * 1000;

@Injectable()
export class ImagesService implements OnModuleInit {
  constructor(@InjectModel(Image.name) private readonly images: Model<Image>) {}

  async onModuleInit() {
    await this.images.init();
  }

  /** Throws when the file is not a picture we accept. */
  checkType(data: Buffer) {
    const type = detectImageType(data);
    if (!type) {
      throw new BadRequestException(
        'The picture must be a PNG, JPEG, GIF or WebP file',
      );
    }
    return type;
  }

  /** Saves a picture that is deleted after an hour unless `claim` is called. */
  async upload(data: Buffer, owner: string): Promise<string> {
    const type = this.checkType(data);
    const image = await this.images.create({
      _id: randomUUID(),
      data,
      type,
      owner,
      expiresAt: new Date(Date.now() + UNUSED_IMAGE_LIFETIME_MS),
    });
    return image._id;
  }

  /** Keeps an uploaded picture for good. False if it is gone, used, or someone else's. */
  async claim(id: string, owner: string): Promise<boolean> {
    const result = await this.images.updateOne(
      { _id: id, owner, expiresAt: { $gt: new Date() } },
      { $unset: { expiresAt: 1 } },
    );
    return result.modifiedCount === 1;
  }

  async get(id: string) {
    const image = await this.images.findById(id);
    if (!image) throw new NotFoundException('Picture not found');
    return image;
  }

  async remove(id: string) {
    await this.images.deleteOne({ _id: id });
  }
}
