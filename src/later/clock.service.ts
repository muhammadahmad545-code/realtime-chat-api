import {
  BeforeApplicationShutdown,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { RemovalService } from '../chat/removal.service';
import { EventsService } from '../events/events.service';
import { RemindersService } from '../reminders/reminders.service';
import { StatusesService } from '../statuses/statuses.service';
import { LaterService } from './later.service';
import { MyChatsService } from '../rooms/my-chats.service';

const EVERY_MS = 3000;

/**
 * Does what has to happen at a certain time. The times are in the database, so nothing is
 * forgotten while the server is off: it catches up as soon as it runs again.
 */
@Injectable()
export class ClockService
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger(ClockService.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;

  constructor(
    private readonly later: LaterService,
    private readonly removal: RemovalService,
    private readonly reminders: RemindersService,
    private readonly events: EventsService,
    private readonly myChats: MyChatsService,
    private readonly statuses: StatusesService,
  ) {}

  onApplicationBootstrap() {
    this.timer = setInterval(() => void this.tick(), EVERY_MS).unref();
  }

  async beforeApplicationShutdown() {
    clearInterval(this.timer);
    await this.running;
  }

  /** Never two at the same time, even when one takes long. */
  tick(): Promise<void> {
    this.running ??= this.work().finally(() => (this.running = undefined));
    return this.running;
  }

  private async work() {
    for (const job of [
      () => this.later.sendDue(),
      () => this.removal.removeExpired(),
      () => this.removal.removeOpened(),
      () => this.statuses.removeExpired(),
      () => this.reminders.remindDue(),
      () => this.events.remindDue(),
      () => this.myChats.endQuiet(),
    ]) {
      try {
        await job();
      } catch (error) {
        this.logger.error(error);
      }
    }
  }
}
