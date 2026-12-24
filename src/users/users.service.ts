import {
  ConflictException,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { containsText, isDuplicateKey } from '../common/mongo';
import { IGNORE_CASE, User, UserDocument } from './user.schema';
import { ProfileDto } from './users.dto';

/** The user details that other people see. */
export interface PublicUser {
  username: string;
  /** What to show: the chosen name, or the username. */
  name: string;
  avatar: string | null;
  status: string;
}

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

@Injectable()
export class UsersService implements OnModuleInit {
  constructor(@InjectModel(User.name) private readonly users: Model<User>) {}

  async onModuleInit() {
    await this.users.init();
  }

  async create(
    user: Pick<User, 'username' | 'password' | 'recovery'>,
  ): Promise<UserDocument> {
    try {
      return await this.users.create(user);
    } catch (error) {
      if (isDuplicateKey(error)) {
        throw new ConflictException('That username is already taken');
      }
      throw error;
    }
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
      .findOne({ username })
      .collation(IGNORE_CASE)
      .select('+password +recovery');
  }

  async search(text: string): Promise<PublicUser[]> {
    if (!text) return [];
    const matches = containsText(text.replace(/^@/, ''));
    const found = await this.users
      .find({ $or: [{ username: matches }, { name: matches }] })
      .sort({ username: 1 })
      .limit(10);
    return found.map(toPublicUser);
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

  async setSecrets(
    id: string,
    secrets: { password?: string; recovery?: string },
  ) {
    await this.users.updateOne({ _id: id }, { $set: secrets });
  }

  /** Changes or removes the picture. Returns the id of the old one. */
  async setAvatar(id: string, avatar: string | null) {
    const before = await this.users.findByIdAndUpdate(
      id,
      avatar ? { $set: { avatar } } : { $unset: { avatar: 1 } },
    );
    return before?.avatar;
  }

  async remove(id: string) {
    await this.users.deleteOne({ _id: id });
  }
}
