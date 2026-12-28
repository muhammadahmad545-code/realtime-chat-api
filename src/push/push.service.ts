import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash } from 'crypto';
import { Model } from 'mongoose';
import * as webPush from 'web-push';
import { APP_CONFIG, AppConfig } from '../config';
import { LiveService } from '../live/live.service';
import { QuietHours, User } from '../users/user.schema';
import { SubscribeDto } from './push.dto';
import { PushKeys, Subscription } from './push.schemas';
import { isQuiet, isZone } from './quiet';

const KEYS = 'push keys';
const MAX_BROWSERS = 20;
const AT_ONCE = 10;
/** More than this is dropped: old news, and it must not fill the memory. */
const MAX_WAITING = 2000;
const TEXT_LENGTH = 140;
const TIMEOUT_MS = 10_000;
/** A phone that is off gets it within this time, or not at all. */
const KEEP_SECONDS = 24 * 60 * 60;

export interface Note {
  title: string;
  body: string;
  /** A newer one with the same tag takes its place. */
  tag: string;
  /** The page it opens. */
  url: string;
  /** Nothing that someone wrote. It also shows where people hide what messages say. */
  plain?: true;
  /** For how many seconds it is worth knowing. A day if nothing is said. */
  keep?: number;
}

/** Notifications for browsers in which the website is closed. */
@Injectable()
export class PushService implements OnModuleInit {
  private readonly logger = new Logger(PushService.name);
  private keys: { publicKey: string; privateKey: string };
  /** By browser and tag: only the newest one about a chat is still worth sending. */
  private readonly waiting = new Map<
    string,
    { to: Subscription; note: Note }
  >();
  private busy = 0;

  constructor(
    @InjectModel(Subscription.name)
    private readonly subscriptions: Model<Subscription>,
    @InjectModel(PushKeys.name) private readonly stored: Model<PushKeys>,
    @InjectModel(User.name) private readonly users: Model<User>,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly live: LiveService,
  ) {}

  async onModuleInit() {
    await this.subscriptions.init();
    // Made once and kept: with other keys, every browser would have to sign up again.
    this.keys = await this.stored
      .findOneAndUpdate(
        { _id: KEYS },
        { $setOnInsert: webPush.generateVAPIDKeys() },
        { upsert: true, returnDocument: 'after' },
      )
      .lean();
  }

  async settings(username: string, sessionId: string) {
    const [user, mine] = await Promise.all([
      this.users.findOne({ username }).select('pausedUntil quietHours'),
      this.subscriptions.findOne({ _id: sessionId }),
    ]);
    return {
      key: this.keys.publicKey,
      /** The address this sign-in gets its notifications at. */
      endpoint: mine?.endpoint ?? null,
      pausedUntil: stillPaused(user?.pausedUntil)?.toISOString() ?? null,
      quietHours: user?.quietHours ?? null,
    };
  }

  async subscribe(
    username: string,
    session: { id: string; expiresAt: number },
    { endpoint, p256dh, auth }: SubscribeDto,
  ) {
    // The same browser, but someone else has signed in: the last one gets nothing more.
    await this.subscriptions.deleteMany({
      endpoint,
      _id: { $ne: session.id },
    });
    const others = await this.subscriptions.countDocuments({
      username,
      _id: { $ne: session.id },
    });
    if (others >= MAX_BROWSERS) {
      throw new ConflictException(
        `Up to ${MAX_BROWSERS} browsers can get notifications. Sign out on one you no longer use`,
      );
    }
    await this.subscriptions.updateOne(
      { _id: session.id },
      {
        $set: {
          username,
          endpoint,
          p256dh,
          auth,
          expiresAt: new Date(session.expiresAt),
        },
      },
      { upsert: true },
    );
  }

  /** A sign-in without its notifications must not leave them running. */
  async forgetSessions(ids: string[]) {
    await this.subscriptions.deleteMany({ _id: { $in: ids } });
  }

  async pause(username: string, minutes: number) {
    const until = minutes ? new Date(Date.now() + minutes * 60_000) : null;
    await this.users.updateOne(
      { username },
      until ? { $set: { pausedUntil: until } } : { $unset: { pausedUntil: 1 } },
    );
    const pausedUntil = until?.toISOString() ?? null;
    this.live.toUser(username, 'pause', { pausedUntil });
    return { pausedUntil };
  }

  async setQuietHours(username: string, hours: QuietHours | null) {
    if (hours && hours.from === hours.to) {
      throw new BadRequestException('Choose two different times');
    }
    if (hours && !isZone(hours.zone)) {
      throw new BadRequestException('There is no such time zone');
    }
    await this.users.updateOne(
      { username },
      hours ? { $set: { quietHours: hours } } : { $unset: { quietHours: 1 } },
    );
    this.live.toUser(username, 'quiet', { quietHours: hours });
    return { quietHours: hours };
  }

  /** Who has paused them, or has quiet hours now. */
  private async quietPeople(among: string[]): Promise<Set<string>> {
    const found = await this.users
      .find({
        username: { $in: among },
        $or: [
          { pausedUntil: { $gt: new Date() } },
          { quietHours: { $exists: true } },
        ],
      })
      .select('username pausedUntil quietHours')
      .lean();
    return new Set(
      found
        .filter(
          ({ pausedUntil, quietHours }) =>
            stillPaused(pausedUntil) || (quietHours && isQuiet(quietHours)),
        )
        .map(({ username }) => username),
    );
  }

  /**
   * Tells these people, wherever the website is closed. Never throws and is not waited for:
   * a message is sent even if nobody can be told about it.
   */
  tell(people: string[], note: Note, evenPaused = false) {
    if (!people.length) return;
    this.queue(people, note, evenPaused).catch((error) =>
      this.logger.error(error),
    );
  }

  private async queue(people: string[], note: Note, evenPaused: boolean) {
    const found = await this.subscriptions
      .find({ username: { $in: people }, expiresAt: { $gt: new Date() } })
      .lean();
    // An open page shows it by itself.
    const closed = found.filter(({ _id }) => !this.live.isOpen(_id));
    if (!closed.length) return;
    const quiet = evenPaused
      ? new Set<string>()
      : await this.quietPeople(closed.map((to) => to.username));
    const short = {
      ...note,
      title: note.title.slice(0, TEXT_LENGTH),
      body: note.body.slice(0, TEXT_LENGTH),
    };
    for (const to of closed) {
      if (quiet.has(to.username)) continue;
      const key = `${to._id} ${note.tag}`;
      // Times that people chose are never dropped.
      const isFull = this.waiting.size >= MAX_WAITING && !this.waiting.has(key);
      if (isFull && note.tag.startsWith('chat:')) {
        this.logger.warn('Too many notifications at once, some are left out');
        break;
      }
      this.waiting.set(key, { to, note: short });
    }
    while (this.busy < AT_ONCE && this.waiting.size) void this.work();
  }

  private async work() {
    this.busy++;
    // Also takes what is added while this runs.
    for (const [key, { to, note }] of this.waiting) {
      this.waiting.delete(key);
      try {
        await this.post(to, note);
      } catch (error) {
        const { statusCode } = error as { statusCode?: number };
        // The browser was uninstalled, or its owner has turned them off there.
        if (statusCode === 404 || statusCode === 410) {
          await this.subscriptions
            .deleteOne({ _id: to._id, endpoint: to.endpoint })
            .catch(() => {});
        } else {
          this.logger.warn(
            `A notification was not accepted: ${statusCode ?? String(error)}`,
          );
        }
      }
    }
    this.busy--;
  }

  /** The text is encrypted, so whoever passes it on cannot read it. */
  async post({ endpoint, p256dh, auth }: Subscription, note: Note) {
    const [website] = this.config.clientOrigins;
    await webPush.sendNotification(
      { endpoint, keys: { p256dh, auth } },
      JSON.stringify(note),
      {
        vapidDetails: {
          subject: website.startsWith('https:')
            ? website
            : // A contact is required, and one on this computer is refused.
              'https://example.com',
          publicKey: this.keys.publicKey,
          privateKey: this.keys.privateKey,
        },
        TTL: note.keep ?? KEEP_SECONDS,
        urgency: 'high',
        // Only the newest of each chat waits for a phone that is off.
        topic: createHash('sha256')
          .update(note.tag)
          .digest('base64url')
          .slice(0, 32),
        timeout: TIMEOUT_MS,
      },
    );
  }
}

const stillPaused = (until?: Date) =>
  until && until.getTime() > Date.now() ? until : null;
