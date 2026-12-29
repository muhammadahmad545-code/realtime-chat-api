import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { APP_CONFIG, AppConfig } from '../config';
import { MB } from './units';

const LOOK_EVERY_MS = 60_000;

/**
 * Free databases are small, and a full one refuses every write. So files are refused
 * first, and new messages and accounts only when there is almost nothing left.
 */
@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);
  private used = 0;
  private lookedAt = 0;

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  needRoomForFile(bytes: number) {
    return this.need(bytes, 0.8, 'There is no space left for files right now');
  }

  needRoomForText() {
    return this.need(1000, 0.95, 'The app has no free space right now');
  }

  /** In whole megabytes, for the owner of the website. Null when it cannot be seen. */
  async space() {
    await this.look();
    return {
      usedMb: this.used ? Math.ceil(this.used / MB) : null,
      limitMb: this.config.storageMb || null,
    };
  }

  private async need(bytes: number, share: number, problem: string) {
    if (!this.config.storageMb) return;
    if (Date.now() - this.lookedAt > LOOK_EVERY_MS) await this.look();
    if (this.used + bytes > this.config.storageMb * MB * share) {
      throw new HttpException(problem, HttpStatus.INSUFFICIENT_STORAGE);
    }
    this.used += bytes;
  }

  private async look() {
    this.lookedAt = Date.now();
    try {
      const { dataSize, indexSize } = await this.connection.db!.stats();
      this.used = Number(dataSize) + Number(indexSize);
    } catch (error) {
      // Not every database user may ask this. The other limits still apply.
      this.logger.warn(`Cannot see how full the database is: ${String(error)}`);
    }
  }
}
