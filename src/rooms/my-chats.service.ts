import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { LiveService } from '../live/live.service';
import { MembersService } from './members.service';
import { ListOfChatsDto, MAX_LISTS_PER_CHAT, MyRoomDto } from './rooms.dto';
import { Member, MemberDocument } from './rooms.schemas';

const MAX_LISTS = 20;

/** How someone has arranged their own chats. Nobody else can see any of it. */
@Injectable()
export class MyChatsService {
  constructor(
    @InjectModel(Member.name) private readonly memberships: Model<Member>,
    private readonly members: MembersService,
    private readonly live: LiveService,
  ) {}

  /** What only matters to this person: notifications, and the place on their list. */
  async changeMine(room: string, username: string, dto: MyRoomDto) {
    const member = await this.members.need(room, username);
    if (dto.quietMinutes && dto.notify !== 'off') {
      throw new BadRequestException('Only a mute can end by itself');
    }
    if (dto.unmute) {
      if (member.notify === 'off') member.notify = member.notifyAfter ?? 'all';
      member.notifyAfter = undefined;
      member.quietUntil = undefined;
    } else if (dto.notify) {
      // What counted before the mute, also when it is made longer.
      const before =
        member.notify === 'off' ? member.notifyAfter : member.notify;
      const { quietMinutes } = dto;
      member.notify = dto.notify;
      member.notifyAfter = dto.notify === 'off' ? (before ?? 'all') : undefined;
      member.quietUntil = quietMinutes
        ? new Date(Date.now() + quietMinutes * 60_000)
        : undefined;
    }
    if (dto.favourite !== undefined) {
      member.favourite = dto.favourite || undefined;
    }
    if (dto.top !== undefined) member.top = dto.top || undefined;
    if (dto.archived !== undefined) {
      member.archived = dto.archived || undefined;
      if (dto.archived) member.top = undefined;
    } else if (dto.top) member.archived = undefined;
    if (dto.lists) await this.putOnLists(member, dto.lists);
    if (dto.colour !== undefined) member.colour = dto.colour || undefined;
    if (dto.backdrop !== undefined) member.backdrop = dto.backdrop || undefined;
    if (dto.sound !== undefined) member.sound = dto.sound || undefined;
    // Whoever wants it there wants to see it.
    if (dto.top || dto.favourite) member.hiddenUpTo = undefined;
    await member.save();
    this.live.toUser(username, 'rooms');
  }

  /**
   * Makes a list, gives it another name, changes which chats are on it, or deletes it:
   * then no chats are left. All in one go, so it is never half done.
   */
  async setList(username: string, { name, before, rooms }: ListOfChatsDto) {
    const all = await this.memberships.find({ username });
    const wanted = new Set(rooms);
    const same = (a: string, b?: string) =>
      a.toLowerCase() === b?.toLowerCase();
    const others = new Set(
      all
        .flatMap((member) => member.lists ?? [])
        .filter((l) => !same(l, before)),
    );
    if (wanted.size) {
      const taken = [...others].find((list) => same(list, name));
      if (taken) {
        throw new ConflictException(`You have a list called ${taken} already`);
      }
      if (others.size >= MAX_LISTS) throw tooManyLists();
    }
    const changes = all.flatMap((member) => {
      const old = member.lists ?? [];
      const lists = old.filter((list) => !same(list, before));
      const on = wanted.has(member.room);
      if (on) lists.push(name);
      if (on && lists.length > MAX_LISTS_PER_CHAT) {
        throw new BadRequestException(
          `A chat can be on up to ${MAX_LISTS_PER_CHAT} lists, and one of these is already`,
        );
      }
      if (lists.join('\n') === old.join('\n')) return [];
      const update = lists.length
        ? { $set: { lists } }
        : { $unset: { lists: 1 } };
      return [{ updateOne: { filter: { _id: member._id }, update } }];
    });
    if (!changes.length) return;
    await this.memberships.bulkWrite(changes);
    this.live.toUser(username, 'rooms');
  }

  /** "work" goes on the list "Work" when there is one. */
  private async putOnLists(member: MemberDocument, wanted: string[]) {
    const known: string[] = await this.memberships.distinct('lists', {
      username: member.username,
    });
    const names = wanted.map(
      (name) =>
        known.find((other) => other.toLowerCase() === name.toLowerCase()) ??
        name,
    );
    if (new Set([...known, ...names]).size > MAX_LISTS) {
      throw tooManyLists();
    }
    member.lists = names.length ? names : undefined;
  }

  /** Chats that were muted for some hours tell people about messages again. */
  async endQuiet() {
    const over = await this.memberships.find({
      quietUntil: { $lte: new Date() },
    });
    for (const { _id, username, quietUntil, notifyAfter } of over) {
      // Not when it was changed in this very moment.
      const { modifiedCount } = await this.memberships.updateOne(
        { _id, quietUntil },
        {
          $set: { notify: notifyAfter ?? 'all' },
          $unset: { quietUntil: 1, notifyAfter: 1 },
        },
      );
      if (modifiedCount) this.live.toUser(username, 'rooms');
    }
  }
}

const tooManyLists = () =>
  new BadRequestException(
    `You can have up to ${MAX_LISTS} lists. Delete one first`,
  );
