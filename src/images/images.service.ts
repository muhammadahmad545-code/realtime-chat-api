import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'crypto';
import { Model } from 'mongoose';
import { RateLimiter, tooFast } from '../common/rate-limiter';
import { Slots } from '../common/slots';
import { StorageService } from '../common/storage.service';
import { DAY_MS, HOUR_MS, MB } from '../common/units';
import { UsageService } from '../common/usage.service';
import { User } from '../users/user.schema';
import { documentName } from './document';
import { ImagePart, PART_BYTES } from './image-part.schema';
import { detectImageType, detectSoundType } from './image-type';
import { Image } from './image.schema';

export const MAX_IMAGE_BYTES = 3 * MB;
export const MAX_DOCUMENT_BYTES = 10 * MB;
/** Free databases are small: one person must not be able to fill it. */
export const MAX_BYTES_PER_DAY = 40 * MB;
/** On the first day, so that making many accounts does not help much either. */
export const MAX_BYTES_FIRST_DAY = 20 * MB;
const UPLOADING_TOO_FAST = 'You are sending files very quickly. Wait a moment.';
const UNUSED_IMAGE_LIFETIME_MS = HOUR_MS;
const CLEAN_EVERY_MS = HOUR_MS;
/** Longer than it takes to save the pieces of a file. */
const SAVED_BY_NOW_MS = 10 * 60 * 1000;

@Injectable()
export class ImagesService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ImagesService.name);
  private cleaning?: NodeJS.Timeout;
  /** As many as messages may be sent. Per person, because people on the same network share one address. */
  private readonly uploads = new RateLimiter(60, 60_000);
  /**
   * Bytes in memory on their way in, by person and by address, and on their way out, by
   * address. Big files have their own room, so that they never stop the small ones.
   */
  readonly room = {
    small: {
      person: new Slots(48 * MB, 8 * MB),
      address: new Slots(Infinity, 16 * MB),
      out: new Slots(30 * MB, 10 * MB),
    },
    big: {
      person: new Slots(40 * MB, 14 * MB),
      address: new Slots(Infinity, 14 * MB),
      out: new Slots(60 * MB, 10 * MB),
    },
  };
  /** How long someone waits for room before we say that there is none. */
  patience = 15_000;

  constructor(
    @InjectModel(Image.name) private readonly images: Model<Image>,
    @InjectModel(ImagePart.name) private readonly parts: Model<ImagePart>,
    @InjectModel(User.name) private readonly users: Model<User>,
    private readonly storage: StorageService,
    private readonly usage: UsageService,
  ) {}

  async onModuleInit() {
    await Promise.all([this.images.init(), this.parts.init()]);
    this.cleaning = setInterval(() => {
      this.clean().catch((error) => this.logger.error(error));
    }, CLEAN_EVERY_MS).unref();
  }

  onModuleDestroy() {
    clearInterval(this.cleaning);
  }

  /** Throws when someone has sent too many files in a short time. */
  mayUpload(owner: string) {
    if (this.uploads.isFull(owner)) throw tooFast(UPLOADING_TOO_FAST);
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

  /** The same for a document. Browsers save it and never open it as a page. */
  async uploadDocument(data: Buffer, sentName: string, owner: string) {
    const name = documentName(sentName, data);
    const type = 'application/octet-stream';
    return { id: await this.save(data, type, owner, name), name };
  }

  /** A second one for another message, so that deleting one leaves the other. */
  async copy(id: string, owner: string): Promise<string> {
    const { size, type, name, data } = await this.about(id, true);
    await this.maySave(owner, size);
    const copy = randomUUID();
    if (!data) {
      for (let n = 0; n * PART_BYTES < size; n++) {
        await this.parts.create({
          image: copy,
          n,
          data: await this.part(id, n),
        });
      }
    }
    await this.create({ _id: copy, data, size, type, owner, name });
    return copy;
  }

  private async save(data: Buffer, type: string, owner: string, name?: string) {
    const size = data.length;
    await this.maySave(owner, size);
    const _id = randomUUID();
    const small = size <= PART_BYTES;
    if (!small) {
      for (let n = 0; n * PART_BYTES < size; n++) {
        const start = n * PART_BYTES;
        await this.parts.create({
          image: _id,
          n,
          data: data.subarray(start, start + PART_BYTES),
        });
      }
    }
    // Last, so that a file that is there is always complete.
    await this.create({
      _id,
      data: small ? data : undefined,
      size,
      type,
      owner,
      name,
    });
    return _id;
  }

  private create(file: Omit<Image, 'createdAt' | 'expiresAt'>) {
    return this.images.create({
      ...file,
      expiresAt: new Date(Date.now() + UNUSED_IMAGE_LIFETIME_MS),
    });
  }

  private async maySave(owner: string, size: number) {
    this.uploads.check(owner, UPLOADING_TOO_FAST);
    const [used, isNew] = await Promise.all([
      this.usedToday(owner),
      this.users.exists({
        username: owner,
        createdAt: { $gt: new Date(Date.now() - DAY_MS) },
      }),
    ]);
    const most = isNew ? MAX_BYTES_FIRST_DAY : MAX_BYTES_PER_DAY;
    if (used + size > most || !(await this.usage.add(owner, 'files', size))) {
      throw new ForbiddenException(
        'You have sent a lot of files today. Please try again tomorrow.',
      );
    }
    await this.storage.needRoomForFile(size);
  }

  /** For a picture that is used straight away. */
  async uploadToKeep(data: Buffer, owner: string): Promise<string> {
    const id = await this.upload(data, owner);
    await this.claim(id, owner);
    return id;
  }

  /** Keeps an upload for good. False if it is gone, used, someone else's or another kind. */
  async claim(
    id: string,
    owner: string,
    kind: 'image' | 'audio' | 'application' = 'image',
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

  /** What is known about a file, with the file itself only if it is small and asked for. */
  async about(id: string, withData = false) {
    const image = await this.images
      .findById(id)
      .select(withData ? {} : { data: 0 });
    if (!image) throw new NotFoundException('File not found');
    return image;
  }

  /** The bytes from `start` up to and including `end`, one piece after the other. */
  async *read(id: string, start: number, end: number): AsyncGenerator<Buffer> {
    const { data } = await this.about(id, true);
    if (data) {
      yield data.subarray(start, end + 1);
      return;
    }
    for (let n = Math.floor(start / PART_BYTES); n * PART_BYTES <= end; n++) {
      const part = await this.part(id, n);
      const from = n * PART_BYTES;
      yield part.subarray(Math.max(0, start - from), end + 1 - from);
    }
  }

  private async part(image: string, n: number) {
    const part = await this.parts.findOne({ image, n });
    if (!part) throw new NotFoundException('File not found');
    return part.data;
  }

  async remove(ids: string[]) {
    if (!ids.length) return;
    await this.images.deleteMany({ _id: { $in: ids } });
    await this.parts.deleteMany({ image: { $in: ids } });
  }

  /** Removes the pieces of files that were never used, which MongoDB deleted by itself. */
  async clean() {
    const lost = await this.parts.aggregate<{ image: string }>([
      {
        $match: {
          n: 0,
          createdAt: { $lt: new Date(Date.now() - SAVED_BY_NOW_MS) },
        },
      },
      { $project: { image: 1 } },
      {
        $lookup: {
          from: this.images.collection.name,
          localField: 'image',
          foreignField: '_id',
          pipeline: [{ $project: { _id: 1 } }],
          as: 'file',
        },
      },
      { $match: { file: { $size: 0 } } },
    ]);
    const image = { $in: lost.map((part) => part.image) };
    if (lost.length) await this.parts.deleteMany({ image });
  }

  private async usedToday(owner: string): Promise<number> {
    const [sum] = await this.images.aggregate<{ bytes: number }>([
      { $match: { owner, createdAt: { $gt: new Date(Date.now() - DAY_MS) } } },
      { $group: { _id: null, bytes: { $sum: '$size' } } },
    ]);
    return sum?.bytes ?? 0;
  }
}
