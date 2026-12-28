import {
  BadRequestException,
  ConflictException,
  Injectable,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Message } from '../chat/chat.schemas';
import { ImagesService } from '../images/images.service';
import { LiveService } from '../live/live.service';
import { isInPack } from './pack';
import { Sticker } from './sticker.schema';

const MAX_STICKERS = 50;
const MAX_BYTES = 400 * 1024;

/**
 * Everyone's own stickers. A message only points to the image, so the same sticker sent a
 * hundred times is stored once. It is deleted when nobody has it and no message shows it.
 */
@Injectable()
export class StickersService implements OnModuleInit {
  constructor(
    @InjectModel(Sticker.name) private readonly stickers: Model<Sticker>,
    @InjectModel(Message.name) private readonly messages: Model<Message>,
    private readonly images: ImagesService,
    private readonly live: LiveService,
  ) {}

  async onModuleInit() {
    await this.stickers.init();
  }

  /** The newest first. */
  async list(username: string): Promise<string[]> {
    const mine = await this.stickers.find({ username }).sort({ _id: -1 });
    return mine.map((sticker) => sticker.image);
  }

  async add(username: string, data: Buffer) {
    if (data.length > MAX_BYTES) {
      throw new BadRequestException('A sticker can be up to 400 KB');
    }
    await this.needPlace(username);
    const id = await this.images.upload(data, username);
    await this.images.claim(id, username);
    await this.stickers.create({ username, image: id });
    await this.mustFit(username, id);
    this.live.toUser(username, 'stickers');
    return { id };
  }

  /** Someone else's sticker, from a message this person can see. */
  async keep(username: string, image: string) {
    if (isInPack(image)) {
      throw new BadRequestException('You have this sticker already');
    }
    if (await this.has(username, image)) return;
    await this.needPlace(username);
    await this.stickers.updateOne(
      { username, image },
      { $setOnInsert: { username, image } },
      { upsert: true },
    );
    await this.mustFit(username, image);
    this.live.toUser(username, 'stickers');
  }

  async remove(username: string, image: string) {
    const mine = await this.stickers.deleteOne({ username, image });
    // Only one of your own: any other id may be a picture of somebody else.
    if (!mine.deletedCount) return;
    await this.release([image]);
    this.live.toUser(username, 'stickers');
  }

  async has(username: string, image: string): Promise<boolean> {
    return !!(await this.stickers.exists({ username, image }));
  }

  /** Deletes the images among these that nobody needs any more. */
  async release(ids: (string | undefined)[]) {
    const own = ids.filter((id): id is string => !!id && !isInPack(id));
    if (!own.length) return;
    const [shown, kept] = await Promise.all([
      this.messages.distinct('sticker', { sticker: { $in: own } }),
      this.stickers.distinct('image', { image: { $in: own } }),
    ]);
    const needed = new Set<string | undefined>([...shown, ...kept]);
    await this.images.remove(own.filter((id) => !needed.has(id)));
  }

  async forgetPerson(username: string) {
    const mine = await this.list(username);
    await this.stickers.deleteMany({ username });
    await this.release(mine);
  }

  private async needPlace(username: string) {
    const count = await this.stickers.countDocuments({ username });
    if (count >= MAX_STICKERS) throw noPlace();
  }

  /** Takes back a sticker that was added together with others for the last place. */
  private async mustFit(username: string, image: string) {
    const count = await this.stickers.countDocuments({ username });
    if (count <= MAX_STICKERS) return;
    await this.stickers.deleteOne({ username, image });
    await this.release([image]);
    throw noPlace();
  }
}

const noPlace = () =>
  new ConflictException(
    `You can keep up to ${MAX_STICKERS} stickers. Remove one first`,
  );
