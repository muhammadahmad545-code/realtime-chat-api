import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomInt } from 'crypto';
import { Model } from 'mongoose';
import { hidden } from '../common/address';
import { containsText, isDuplicateKey } from '../common/mongo';
import { APP_CONFIG, type AppConfig } from '../config';
import { GoneName } from './gone-name.schema';
import { IGNORE_CASE, User, UserDocument } from './user.schema';
import { PrivacyDto, ProfileDto } from './users.dto';

/**
 * Nobody gets these names. In a message, @everyone means everybody in the
 * group, and with the others someone could pose as the people behind the app.
 */
const RESERVED = new Set([
  ...['everyone', 'all', 'here', 'you', 'me', 'nobody', 'deleted'],
  ...['admin', 'administrator', 'moderator', 'mod', 'owner', 'root'],
  ...['support', 'help', 'helpdesk', 'system', 'security', 'staff', 'team'],
  ...['official', 'realtimechat', 'realtime-chat', 'realtime_chat'],
]);
export const isReserved = (username: string) =>
  RESERVED.has(username.toLowerCase());

/** The user details that other people see. */
export interface PublicUser {
  username: string;
  /** What to show: the chosen name, or the username. */
  name: string;
  avatar: string | null;
  status: string;
}

/** The sender of messages whose account is gone. Nobody can have this as a username. */
export const NOBODY = '[deleted]';

/** Shown in place of someone who deleted their account. */
export const GONE: PublicUser = {
  username: NOBODY,
  name: 'Deleted account',
  avatar: null,
  status: '',
};

export interface Profile extends PublicUser {
  bio: string;
  since: string;
}

export const toPublicUser = (user: UserDocument): PublicUser => ({
  username: user.username,
  name: user.name || user.username,
  avatar: user.avatar ?? null,
  status: user.status ?? '',
});

export const toProfile = (user: UserDocument): Profile => ({
  ...toPublicUser(user),
  bio: user.bio ?? '',
  since: user.createdAt.toISOString(),
});

export const privacyOf = (user: UserDocument) => ({
  showOnline: !user.hidesOnline,
  showReading: !user.hidesReading,
});

/** Someone who typed the whole username finds that person first. */
function exactFirst(
  exact: UserDocument | null,
  found: UserDocument[],
  most: number,
) {
  const others = found.filter((user) => user.username !== exact?.username);
  return [...(exact ? [exact] : []), ...others].slice(0, most);
}

@Injectable()
export class UsersService implements OnModuleInit {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    @InjectModel(User.name) private readonly users: Model<User>,
    @InjectModel(GoneName.name) private readonly gone: Model<GoneName>,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async onModuleInit() {
    await this.users.init();
    // The server stopped in the middle of it. They can sign in and try again.
    await this.users.updateMany({ leaving: true }, { $unset: { leaving: 1 } });
    if (this.config.siteOwner && !(await this.siteOwner())) {
      this.logger.warn(
        'Nobody has the username in SITE_OWNER. Take it out, create that account, and set it again.',
      );
    }
  }

  async create(
    user: Pick<User, 'username' | 'password' | 'recovery' | 'madeFrom'>,
  ): Promise<UserDocument> {
    if (await this.wasUsed(user.username)) {
      throw new ConflictException('That username is already taken');
    }
    try {
      return await this.users.create(user);
    } catch (error) {
      if (isDuplicateKey(error)) {
        throw new ConflictException('That username is already taken');
      }
      throw error;
    }
  }

  /** Whether nobody has this name yet, and if not, some like it that are free. */
  async isFree(username: string): Promise<{ free: boolean; ideas: string[] }> {
    const taken = async (names: string[]) => {
      const found = await this.users
        .find({ username: { $in: names } })
        .collation(IGNORE_CASE);
      return new Set(found.map((user) => user.username.toLowerCase()));
    };
    // No "admin_7" either.
    if (isReserved(username)) return { free: false, ideas: [] };
    const used = await this.wasUsed(username);
    if (!used && !(await taken([username])).has(username.toLowerCase())) {
      return { free: true, ideas: [] };
    }
    const start = username.slice(0, 15).replace(/[._-]+$/, '');
    const ideas = [10, 100, 1000, 1000].map(
      (size) =>
        `${start}${size === 10 ? '_' : ''}${randomInt(size, size * 10)}`,
    );
    const others = await taken(ideas);
    return {
      free: false,
      ideas: [...new Set(ideas)]
        .filter((idea) => !others.has(idea.toLowerCase()))
        .slice(0, 3),
    };
  }

  private goneId = (username: string) =>
    hidden(`username ${username.toLowerCase()}`, this.config.jwtSecret);

  /**
   * By someone who deleted their account. Or it is the owner of the website, whose account
   * is not there: whoever took that name could do everything.
   */
  private async wasUsed(username: string): Promise<boolean> {
    if (this.isSiteOwner(username) && !this.config.siteOwnerMayRegister) {
      return true;
    }
    return !!(await this.gone.exists({ _id: this.goneId(username) }));
  }

  // ---- For the owner of the website ----

  isSiteOwner(username: string): boolean {
    return username.toLowerCase() === this.config.siteOwner;
  }

  /** Their username as they write it, when there is such an account. */
  async siteOwner(): Promise<string | null> {
    if (!this.config.siteOwner) return null;
    const user = await this.users
      .findOne({ username: this.config.siteOwner })
      .collation(IGNORE_CASE);
    return user?.username ?? null;
  }

  async count() {
    const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60_000);
    const [people, newPeople, locked] = await Promise.all([
      this.users.countDocuments(),
      this.users.countDocuments({ createdAt: { $gt: weekAgo } }),
      this.users.countDocuments({ lockedAt: { $exists: true } }),
    ]);
    return { people, newPeople, locked };
  }

  /** The newest first, but before them whoever has exactly this username. */
  async forOwner(text: string, locked: boolean, most: number) {
    const wanted = text.replace(/^@/, '');
    const which = locked ? { lockedAt: { $exists: true } } : {};
    const matches = containsText(wanted);
    const [exact, found] = await Promise.all([
      this.users.findOne({ username: wanted, ...which }).collation(IGNORE_CASE),
      this.users
        .find({
          ...(wanted && { $or: [{ username: matches }, { name: matches }] }),
          ...which,
        })
        .sort({ _id: -1 })
        .limit(most),
    ]);
    return exactFirst(exact, found, most);
  }

  /** From here on nobody can sign in to it, until this is taken back. */
  async setLocked(id: string, locked: boolean) {
    await this.users.updateOne(
      { _id: id },
      locked ? { $set: { lockedAt: new Date() } } : { $unset: { lockedAt: 1 } },
    );
  }

  findById(id: string) {
    return this.users.findById(id);
  }

  /** Any capital letters. Throws when nobody has this name. */
  async byUsername(username: string): Promise<UserDocument> {
    const user = await this.users.findOne({ username }).collation(IGNORE_CASE);
    if (!user) throw new NotFoundException('There is nobody with that name');
    return user;
  }

  findWithSecrets(username: string) {
    return this.users
      .findOne({ username, leaving: { $ne: true } })
      .collation(IGNORE_CASE)
      .select('+password +recovery +twoStep +twoStepNew');
  }

  async search(text: string): Promise<PublicUser[]> {
    if (!text) return [];
    const wanted = text.replace(/^@/, '');
    const matches = containsText(wanted);
    const open = { lockedAt: { $exists: false } };
    const [exact, found] = await Promise.all([
      this.users.findOne({ username: wanted, ...open }).collation(IGNORE_CASE),
      this.users
        .find({ $or: [{ username: matches }, { name: matches }], ...open })
        .sort({ username: 1 })
        .limit(10),
    ]);
    return exactFirst(exact, found, 10).map(toPublicUser);
  }

  /** Current details of many people at once. People who left the app are missing. */
  async publicOf(usernames: string[]): Promise<Map<string, PublicUser>> {
    const wanted = [...new Set(usernames)];
    if (!wanted.length) return new Map();
    const users = await this.users
      .find({ username: { $in: wanted } })
      .collation(IGNORE_CASE);
    return new Map(users.map((user) => [user.username, toPublicUser(user)]));
  }

  /** Changes only the details that were sent. */
  async update(id: string, changes: ProfileDto) {
    const sent = Object.entries(changes).filter(
      ([, value]) => value !== undefined,
    );
    const user = await this.users.findByIdAndUpdate(
      id,
      { $set: Object.fromEntries(sent) },
      { returnDocument: 'after' },
    );
    return user!;
  }

  /** Null takes one away. False when the recovery code is not this one any more. */
  async setSecrets(
    id: string,
    secrets: {
      password?: string;
      recovery?: string;
      twoStep?: string | null;
      twoStepNew?: string | null;
      twoStepUsed?: number | null;
    },
    recovery?: string,
  ): Promise<boolean> {
    const all = Object.entries(secrets);
    const gone = all.filter(([, value]) => value === null);
    const { matchedCount } = await this.users.updateOne(
      { _id: id, ...(recovery && { recovery }) },
      {
        $set: Object.fromEntries(all.filter(([, value]) => value !== null)),
        ...(gone.length && {
          $unset: Object.fromEntries(gone.map(([name]) => [name, 1])),
        }),
      },
    );
    return matchedCount === 1;
  }

  /** False when this code, or a newer one, was used before. */
  async useStep(id: string, step: number): Promise<boolean> {
    const { modifiedCount } = await this.users.updateOne(
      {
        _id: id,
        $or: [
          { twoStepUsed: { $lt: step } },
          { twoStepUsed: { $exists: false } },
        ],
      },
      { $set: { twoStepUsed: step } },
    );
    return modifiedCount === 1;
  }

  async usesTwoSteps(id: string): Promise<boolean> {
    return !!(await this.users.exists({ _id: id, twoStep: { $exists: true } }));
  }

  // ---- What others see ----

  /** Those among these people who do not show when they are here, or what they read. */
  async hiding(what: 'online' | 'reading', usernames: string[]) {
    const field = what === 'online' ? 'hidesOnline' : 'hidesReading';
    const found = await this.users
      .find({ username: { $in: usernames }, [field]: true })
      .select('username');
    return new Set(found.map((user) => user.username));
  }

  async hides(what: 'online' | 'reading', username: string): Promise<boolean> {
    return (await this.hiding(what, [username])).size > 0;
  }

  async setPrivacy(id: string, { showOnline, showReading }: PrivacyDto) {
    const user = await this.users.findByIdAndUpdate(
      id,
      {
        ...(showOnline !== undefined && { hidesOnline: !showOnline }),
        ...(showReading !== undefined && { hidesReading: !showReading }),
        ...(showOnline === false && { $unset: { lastSeenAt: 1 } }),
      },
      { returnDocument: 'after' },
    );
    return privacyOf(user!);
  }

  /** When a page of theirs is opened, and when the last one is closed. */
  async wasHere(username: string) {
    await this.users.updateOne(
      { username, hidesOnline: { $ne: true } },
      { $set: { lastSeenAt: new Date() } },
    );
  }

  /** When someone was here last, for someone who shows it as well. */
  async lastSeen(username: string, viewer: string): Promise<string | null> {
    const hiding = await this.hiding('online', [username, viewer]);
    if (hiding.size) return null;
    const user = await this.users.findOne({ username });
    return user?.lastSeenAt?.toISOString() ?? null;
  }

  /** Changes or removes the picture. Returns the id of the old one. */
  async setAvatar(id: string, avatar: string | null) {
    const before = await this.users.findByIdAndUpdate(
      id,
      avatar ? { $set: { avatar } } : { $unset: { avatar: 1 } },
    );
    return before?.avatar;
  }

  /** From here on nobody can sign in to it, until it is gone or this is taken back. */
  async setLeaving(id: string, leaving: boolean) {
    await this.users.updateOne(
      { _id: id },
      leaving ? { $set: { leaving } } : { $unset: { leaving: 1 } },
    );
  }

  /** Their name stays taken for good. */
  async remove({ id, username }: UserDocument) {
    const _id = this.goneId(username);
    await this.gone.updateOne({ _id }, { _id }, { upsert: true });
    await this.users.deleteOne({ _id: id });
  }
}
