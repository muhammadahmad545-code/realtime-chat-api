import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { CallResult } from '../chat/chat.schemas';
import { ChatService } from '../chat/chat.service';
import { RateLimiter } from '../common/rate-limiter';
import { APP_CONFIG, AppConfig } from '../config';
import { DirectService } from '../direct/direct.service';
import type { ChatSocket } from '../live/live.service';
import { LiveService } from '../live/live.service';
import { PushService } from '../push/push.service';
import { MembersService } from '../rooms/members.service';
import { isDirect } from '../rooms/rooms.schemas';
import { PublicUser, UsersService } from '../users/users.service';

interface Side {
  username: string;
  /** The connection that the call runs on. */
  socket?: string;
  /** Runs while that connection is away. */
  away?: NodeJS.Timeout;
}
interface Call {
  id: string;
  room: string;
  video: boolean;
  caller: Side;
  callee: Side;
  answeredAt?: number;
  /** Since when they can hear each other. */
  talkingSince?: number;
  /** Until nobody has answered. */
  ringing?: NodeJS.Timeout;
}

const RING_SECONDS = 45;

/**
 * Calls between two people. The sound and picture go from browser to browser; this only
 * lets them find each other, and writes down that there was a call. What is going on now
 * is kept in memory: it is worth nothing after a restart.
 */
@Injectable()
export class CallsService implements OnModuleDestroy {
  /** The tests do not wait this long. */
  ringMs = RING_SECONDS * 1000;
  awayMs = 20_000;

  private readonly logger = new Logger(CallsService.name);
  private readonly calls = new Map<string, Call>();
  /** Nobody is in two calls. */
  private readonly byPerson = new Map<string, Call>();
  private readonly startLimit = new RateLimiter(10, 60_000);

  constructor(
    private readonly chat: ChatService,
    private readonly members: MembersService,
    private readonly direct: DirectService,
    private readonly users: UsersService,
    private readonly push: PushService,
    private readonly live: LiveService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleDestroy() {
    for (const call of this.calls.values()) this.forget(call);
  }

  async start(socket: ChatSocket, room: string, video: boolean) {
    const me = socket.data.username;
    if (!isDirect(room)) {
      throw new BadRequestException('Only two people can call each other');
    }
    // Not when one of them blocked the other, or is gone.
    await this.members.needVoice(room, me);
    const other = await this.direct.otherIn(room, me);
    if (other === me) throw new BadRequestException('You cannot call yourself');
    if (!this.startLimit.allow(me)) {
      throw new HttpException(
        'You are calling very often. Wait a minute.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const [people, hiding] = await Promise.all([
      this.users.publicOf([me, other]),
      this.users.hiding('online', [me, other]),
    ]);
    // From here to where the call is kept, nothing waits: two people who call each other
    // at the same moment never end up in two calls.
    const mine = this.byPerson.get(me);
    if (mine) {
      throw new ConflictException(
        mine.caller.username === other && !mine.answeredAt
          ? 'This person is calling you right now'
          : 'You are in another call already',
      );
    }
    if (!socket.connected) throw over();
    // Whoever does not show when they are online does not show this either.
    const busy = this.byPerson.has(other);
    if (busy && !hiding.size) {
      await this.chat.noteCall(me, room, {
        video,
        seconds: 0,
        result: 'missed',
      });
      throw new ConflictException(
        `${people.get(other)?.name ?? other} is in another call`,
      );
    }
    const call: Call = {
      id: randomUUID(),
      room,
      video,
      caller: { username: me, socket: socket.id },
      callee: { username: other },
    };
    this.calls.set(call.id, call);
    this.byPerson.set(me, call);
    call.ringing = setTimeout(() => void this.finish(call), this.ringMs);
    const answer = {
      id: call.id,
      servers: this.config.callServers,
      /** Is any page of theirs open? Null when one of the two does not show such things. */
      online: hiding.size ? null : this.live.presence.connections(other) > 0,
    };
    if (busy) return answer;
    this.byPerson.set(other, call);
    this.live.toUser(other, 'call:incoming', ringing(call, people));
    this.push.tell([other], {
      title: people.get(me)?.name ?? me,
      body: `Incoming ${video ? 'video' : 'voice'} call`,
      plain: true,
      // What becomes of the call takes its place.
      ...noteOf(room),
    });
    return answer;
  }

  /** Someone who opens the website while it rings hears it too. */
  async connected(socket: ChatSocket) {
    const call = this.byPerson.get(socket.data.username);
    if (!call || call.answeredAt) return;
    if (call.callee.username !== socket.data.username) return;
    const people = await this.users.publicOf([call.caller.username]);
    // It may have stopped in this very moment.
    if (this.calls.has(call.id) && !call.answeredAt) {
      socket.emit('call:incoming', ringing(call, people));
    }
  }

  answer(socket: ChatSocket, id: string) {
    const { username } = socket.data;
    if (!socket.connected) throw over();
    const call = this.need(username, id);
    if (call.answeredAt || call.callee.username !== username) throw over();
    clearTimeout(call.ringing);
    call.answeredAt = Date.now();
    call.callee.socket = socket.id;
    // It stops ringing on their other devices, and the caller begins to connect.
    this.live.toUser(username, 'call:answered', { id });
    this.live.toUser(call.caller.username, 'call:answered', { id });
    this.stopRinging(call, 'You answered on another device');
    return { servers: this.config.callServers };
  }

  signal(socket: ChatSocket, id: string, data: object) {
    const call = this.need(socket.data.username, id);
    const [me, other] = sides(call, socket.data.username);
    if (!call.answeredAt || me.socket !== socket.id || !other.socket) {
      throw over();
    }
    this.live.toConnection(other.socket, 'call:signal', { id, data });
  }

  /** The two browsers have reached each other. Either of them may say so first. */
  talking(socket: ChatSocket, id: string) {
    const call = this.need(socket.data.username, id);
    if (!call.answeredAt) throw over();
    call.talkingSince ??= Date.now();
  }

  /** The same page has a new connection, after the network was away. */
  resume(socket: ChatSocket, id: string) {
    if (!socket.connected) throw over();
    const call = this.need(socket.data.username, id);
    const [me] = sides(call, socket.data.username);
    if (!me.socket) throw over();
    clearTimeout(me.away);
    me.away = undefined;
    me.socket = socket.id;
    return { answered: !!call.answeredAt };
  }

  /** Hanging up, taking back a call, or not taking one. */
  async end(socket: ChatSocket, id: string) {
    const { username } = socket.data;
    const call = this.need(username, id);
    const [me] = sides(call, username);
    // Another of your devices may still think that it rings. But a device that is just back
    // after a gap may hang up as well.
    if (call.answeredAt && !me.away && me.socket !== socket.id) throw over();
    const byCallee = me === call.callee;
    if (byCallee && !call.answeredAt) {
      this.stopRinging(call, 'You declined this call');
    }
    await this.finish(call, byCallee);
  }

  disconnected(socket: ChatSocket) {
    const call = this.byPerson.get(socket.data.username);
    if (!call) return;
    const [me] = sides(call, socket.data.username);
    if (me.socket !== socket.id) return;
    // The sound may well go on: only this connection is gone.
    clearTimeout(me.away);
    me.away = setTimeout(() => void this.finish(call), this.awayMs);
  }

  /** Someone blocked the other, or deletes the account. */
  async endOf(username: string, other?: string) {
    const call = this.byPerson.get(username);
    if (!call) return;
    const [, them] = sides(call, username);
    if (!other || them.username === other) await this.finish(call);
  }

  private need(username: string, id: string): Call {
    const call = this.calls.get(id);
    if (!call || this.byPerson.get(username) !== call) throw over();
    return call;
  }

  /** A closed website cannot be told to take a notification away, only to show another. */
  private stopRinging({ callee, caller, room }: Call, body: string) {
    this.users
      .publicOf([caller.username])
      .then((people) =>
        this.push.tell([callee.username], {
          title: people.get(caller.username)?.name ?? caller.username,
          body,
          plain: true,
          ...noteOf(room),
        }),
      )
      .catch((error) => this.logger.error(error));
  }

  private forget(call: Call) {
    clearTimeout(call.ringing);
    clearTimeout(call.caller.away);
    clearTimeout(call.callee.away);
    this.calls.delete(call.id);
    for (const { username } of [call.caller, call.callee]) {
      // They may be in another one: see `busy`.
      if (this.byPerson.get(username) === call) this.byPerson.delete(username);
    }
  }

  private async finish(call: Call, byCallee = false) {
    if (!this.calls.has(call.id)) return;
    this.forget(call);
    const { id, room, video, caller, callee, answeredAt, talkingSince } = call;
    const result: CallResult = talkingSince
      ? 'answered'
      : answeredAt
        ? 'failed'
        : byCallee
          ? 'declined'
          : 'missed';
    for (const { username } of [caller, callee]) {
      this.live.toUser(username, 'call:ended', { id, result });
    }
    const seconds = talkingSince
      ? Math.round((Date.now() - talkingSince) / 1000)
      : 0;
    try {
      await this.chat.noteCall(caller.username, room, {
        video,
        seconds,
        result,
      });
    } catch (error) {
      // The chat was deleted in the meantime.
      this.logger.warn(`A call was not written down: ${String(error)}`);
    }
  }
}

const sides = ({ caller, callee }: Call, username: string): [Side, Side] =>
  caller.username === username ? [caller, callee] : [callee, caller];

/** What the person who is called gets to know. */
const ringing = (
  { id, room, video, caller }: Call,
  people: Map<string, PublicUser>,
) => ({ id, room, video, from: people.get(caller.username) });

/** Old news a minute later, when a phone that was off comes back. */
const noteOf = (room: string) => ({
  tag: `chat:${room}`,
  url: `/chat/${room}`,
  keep: RING_SECONDS,
});

const over = () => new NotFoundException('This call is over');
