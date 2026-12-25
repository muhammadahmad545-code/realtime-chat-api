import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'crypto';
import { Model } from 'mongoose';
import { RateLimiter } from '../common/rate-limiter';
import { StorageService } from '../common/storage.service';
import { User } from '../users/user.schema';
import { Image } from './image.schema';
import { detectImageType, detectSoundType } from './image-type';
import { Slots } from './slots';

export const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
/** Free databases are small: one person must not be able to fill it. */
export const MAX_BYTES_PER_DAY = 40 * 1024 * 1024;
/** On the first day, so that making many accounts does not help much either. */
export const MAX_BYTES_FIRST_DAY = 10 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
const UNUSED_IMAGE_LIFETIME_MS = 60 * 60 * 1000;

@Injectable()
export class ImagesService implements OnModuleInit {
  /** As many as messages may be sent. Per person, because people on the same network share one address. */
  private readonly uploads = new RateLimiter(60, 60_000);
  /** Files on their way in, by person. */
  readonly arriving = new Slots(20, 3);
  /** Bytes on their way out, by address. */
  readonly leaving = new Slots(60 * 1024 * 1024, 24 * 1024 * 1024);

  constructor(
    @InjectModel(Image.name) private readonly images: Model<Image>,
    @InjectModel(User.name) private readonly users: Model<User>,
    private readonly storage: StorageService,
  ) {}

  async onModuleInit() {
    await this.images.init();
  }

  /** Throws when someone has sent too many files in a short time. */
  mayUpload(owner: string) {
    if (this.uploads.isFull(owner)) throw tooFast();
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
    return this.save(data, this.checkType(data), owner);
  }

  /** The same for a voice message. */
  async uploadSound(data: Buffer, owner: string): Promise<string> {
    const type = detectSoundType(data);
    if (!type) {
      throw new BadRequestException('This is not a recording we can play');
    }
    return this.save(data, type, owner);
  }

  /** A second one for another message, so that deleting one leaves the other. */
  async copy(id: string, owner: string): Promise<string> {
    const { data, type } = await this.get(id);
    return this.save(data, type, owner);
  }

  private async save(data: Buffer, type: string, owner: string) {
    if (!this.uploads.allow(owner)) throw tooFast();
    const [used, isNew] = await Promise.all([
      this.usedToday(owner),
      this.users.exists({
        username: owner,
        createdAt: { $gt: new Date(Date.now() - DAY_MS) },
      }),
    ]);
    const most = isNew ? MAX_BYTES_FIRST_DAY : MAX_BYTES_PER_DAY;
    if (used + data.length > most) {
      throw new ForbiddenException(
        'You have sent a lot of pictures and recordings today. Please try again tomorrow.',
      );
    }
    await this.storage.needRoomForFile(data.length);
    const image = await this.images.create({
      _id: randomUUID(),
      data,
      type,
      owner,
      size: data.length,
      expiresAt: new Date(Date.now() + UNUSED_IMAGE_LIFETIME_MS),
    });
    return image._id;
  }

  /** Keeps an upload for good. False if it is gone, used, someone else's or another kind. */
  async claim(
    id: string,
    owner: string,
    kind: 'image' | 'audio' = 'image',
  ): Promise<boolean> {
    const result = await this.images.updateOne(
      {
        _id: id,
        owner,
        type: new RegExp(`^${kind}/`),
        expiresAt: { $gt: new Date() },
      },
      { $unset: { expiresAt: 1 } },
    );
    return result.modifiedCount === 1;
  }

  /** Everything but the file itself. */
  async about(id: string) {
    const image = await this.images.findById(id).select('-data');
    if (!image) throw new NotFoundException('File not found');
    return image;
  }

  async get(id: string) {
    const image = await this.images.findById(id);
    if (!image) throw new NotFoundException('File not found');
    return image;
  }

  async remove(ids: string[]) {
    if (ids.length) await this.images.deleteMany({ _id: { $in: ids } });
  }

  private async usedToday(owner: string): Promise<number> {
    const [sum] = await this.images.aggregate<{ bytes: number }>([
      { $match: { owner, createdAt: { $gt: new Date(Date.now() - DAY_MS) } } },
      { $group: { _id: null, bytes: { $sum: '$size' } } },
    ]);
    return sum?.bytes ?? 0;
  }
}

const tooFast = () =>
  new HttpException(
    'You are sending files very quickly. Wait a moment.',
    HttpStatus.TOO_MANY_REQUESTS,
  );
