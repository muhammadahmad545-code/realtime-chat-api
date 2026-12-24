import { ConflictException, Injectable, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { isDuplicateKey } from '../common/mongo';
import { IGNORE_CASE, User, UserDocument } from './user.schema';

/** The only user details that ever leave the server. */
export interface PublicUser {
  username: string;
  avatar: string | null;
}

export const toPublicUser = (user: UserDocument): PublicUser => ({
  username: user.username,
  avatar: user.avatar ?? null,
});

@Injectable()
export class UsersService implements OnModuleInit {
  constructor(@InjectModel(User.name) private readonly users: Model<User>) {}

  async onModuleInit() {
    await this.users.init();
  }

  async create(username: string, passwordHash: string): Promise<UserDocument> {
    try {
      return await this.users.create({ username, password: passwordHash });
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

  findWithPassword(username: string) {
    return this.users
      .findOne({ username })
      .collation(IGNORE_CASE)
      .select('+password');
  }

  /** Current pictures of many people at once: username to picture id. */
  async avatarsOf(usernames: string[]): Promise<Map<string, string>> {
    const users = await this.users.find({
      username: { $in: [...new Set(usernames)] },
      avatar: { $exists: true },
    });
    return new Map(users.map((user) => [user.username, user.avatar!]));
  }

  /** Changes or removes the picture. Returns the id of the old one. */
  async setAvatar(id: string, avatar: string | null) {
    const before = await this.users.findByIdAndUpdate(
      id,
      avatar ? { $set: { avatar } } : { $unset: { avatar: 1 } },
    );
    return before?.avatar;
  }
}
