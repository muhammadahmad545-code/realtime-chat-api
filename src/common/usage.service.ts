import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { User } from '../users/user.schema';
import { Usage } from './usage.schema';

const MB = 1024 * 1024;
const DAY_MS = 24 * 60 * 60_000;

/**
 * How many bytes may be added in a day. Free databases are small. Making many accounts
 * does not help: all that were made in one network share the second number.
 */
export const DAILY = {
  text: { person: 5 * MB, network: 15 * MB },
  files: { person: 40 * MB, network: 80 * MB },
};

@Injectable()
export class UsageService implements OnModuleInit {
  constructor(
    @InjectModel(Usage.name) private readonly usage: Model<Usage>,
    @InjectModel(User.name) private readonly users: Model<User>,
  ) {}

  async onModuleInit() {
    await this.usage.init();
  }

  /** Counts something new. False when it is too much for today; then it does not count. */
  async add(username: string, what: keyof typeof DAILY, bytes: number) {
    const most = DAILY[what];
    const user = await this.users.findOne({ username }).select('+madeFrom');
    if (!(await this.spend(`${what} person ${username}`, bytes, most.person))) {
      return false;
    }
    if (!user?.madeFrom) return true;
    const network = `${what} network ${user.madeFrom}`;
    if (await this.spend(network, bytes, most.network)) return true;
    await this.change(`${what} person ${username}`, -bytes);
    return false;
  }

  async spend(key: string, amount: number, most: number): Promise<boolean> {
    if ((await this.change(key, amount)) <= most) return true;
    await this.change(key, -amount);
    return false;
  }

  async giveBack(key: string, amount: number) {
    await this.change(key, -amount);
  }

  private async change(key: string, amount: number): Promise<number> {
    const day = Math.floor(Date.now() / DAY_MS);
    const { used } = await this.usage.findOneAndUpdate(
      { _id: `${key} ${day}` },
      {
        $inc: { used: amount },
        $setOnInsert: { expiresAt: new Date((day + 1) * DAY_MS) },
      },
      { upsert: true, returnDocument: 'after' },
    );
    return used;
  }
}
