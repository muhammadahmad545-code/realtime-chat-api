import {
  BeforeApplicationShutdown,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import type { Type } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
} from '@nestjs/websockets';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Server } from 'socket.io';
import { AuthService } from '../auth/auth.service';
import { CallIdDto, SignalDto, StartCallDto } from '../calls/calls.dto';
import { CallsService } from '../calls/calls.service';
import { RateLimiter } from '../common/rate-limiter';
import { DirectService } from '../direct/direct.service';
import { LiveService } from '../live/live.service';
import type { ChatSocket } from '../live/live.service';
import { MembersService } from '../rooms/members.service';
import { RoomDto } from '../rooms/rooms.dto';
import { UsersService } from '../users/users.service';
import { ChatService } from './chat.service';
import {
  OpenRoomDto,
  SeenDto,
  SendMessageDto,
  SwitchDto,
  TypingDto,
} from './dto/chat.dto';
import { ReadingService } from './reading.service';

/** What every event answers with, so the app always knows if it worked. */
export type Reply<T = object> =
  | ({ ok: true } & T)
  | { ok: false; error: string; status: number };

/** setTimeout cannot wait longer than this. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

@Injectable()
@WebSocketGateway()
export class ChatGateway
  implements
    OnGatewayInit,
    OnGatewayConnection,
    OnGatewayDisconnect,
    BeforeApplicationShutdown
{
  private readonly logger = new Logger(ChatGateway.name);
  private readonly eventLimit = new RateLimiter(100, 10_000);
  private readonly connectLimit = new RateLimiter(60, 60_000);

  private closing = false;

  constructor(
    private readonly auth: AuthService,
    private readonly chat: ChatService,
    private readonly reading: ReadingService,
    private readonly members: MembersService,
    private readonly direct: DirectService,
    private readonly live: LiveService,
    private readonly calls: CallsService,
    private readonly users: UsersService,
  ) {}

  afterInit(server: Server) {
    this.live.start(server);
    // Runs before "connect", so no event can arrive from someone not signed in.
    server.use((socket: ChatSocket, next) => {
      this.auth
        .verify(socket.handshake.auth.token)
        .then(({ id, user, expiresAt }) => {
          const { username } = user;
          if (!this.connectLimit.allow(username) || this.live.isFull(username))
            return next(new Error('too many connections'));
          socket.data = {
            username,
            sessionId: id,
            expiresAt,
            open: new Set(),
            hidesOnline: !!user.hidesOnline,
            hidesReading: !!user.hidesReading,
          };
          next();
        })
        .catch((error) => {
          // Only the first makes the website forget the sign-in.
          if (error instanceof UnauthorizedException) {
            return next(new Error('unauthorized'));
          }
          this.logger.error(error);
          next(new Error('unavailable'));
        });
    });
  }

  handleConnection(socket: ChatSocket) {
    socket.data.expiry = setTimeout(
      () => socket.disconnect(true),
      Math.min(socket.data.expiresAt - Date.now(), MAX_TIMEOUT_MS),
    );
    socket.data.ready = this.prepare(socket);
  }

  private async prepare(socket: ChatSocket): Promise<boolean> {
    const { username } = socket.data;
    try {
      if (!(await this.live.connect(socket))) {
        socket.disconnect(true);
        return false;
      }
      // Signed out in the moment between the check and now?
      await this.auth.verify(socket.handshake.auth.token);
      const memberships = await this.members.roomsOf(username);
      const rooms = memberships.map((member) => member.room);
      const quiet = await this.direct.quietAmong(rooms, username);
      await this.live.follow(socket, rooms, quiet);
      // From here on nothing is missed, so now is the time to load.
      socket.emit('ready');
      this.wasHere(socket);
      await this.calls.connected(socket);
      return true;
    } catch {
      socket.disconnect(true);
      return false;
    }
  }

  beforeApplicationShutdown() {
    this.closing = true;
  }

  /** Not when everyone is cut off because the server stops: they are back in a moment. */
  private wasHere(socket: ChatSocket) {
    if (this.closing) return;
    this.users
      .wasHere(socket.data.username)
      .catch((error) => this.logger.error(error));
  }

  handleDisconnect(socket: ChatSocket) {
    clearTimeout(socket.data.expiry);
    if (this.live.disconnect(socket)) {
      this.wasHere(socket);
    }
    this.calls.disconnected(socket);
  }

  /** Opens a room on screen. A public room is joined first, unless `join` is false. */
  @SubscribeMessage('join')
  join(@ConnectedSocket() socket: ChatSocket, @MessageBody() body: unknown) {
    return this.handle(socket, OpenRoomDto, body, async ({ room, join }) => {
      const { username } = socket.data;
      if (join === false) await this.members.need(room, username);
      else await this.members.join(room, username);
      await this.live.open(socket, room);
      try {
        // They may have been removed while the connection was being added.
        await this.members.need(room, username);
      } catch (error) {
        await this.live.close(socket, room);
        throw error;
      }
      return {
        online: socket.data.hidesOnline ? [] : this.live.presence.in(room),
        readers: await this.reading.readersOf(room, username),
      };
    });
  }

  /** Closes a room on screen. The person stays a member. */
  @SubscribeMessage('leave')
  leave(@ConnectedSocket() socket: ChatSocket, @MessageBody() body: unknown) {
    return this.handle(socket, RoomDto, body, async ({ room }) => {
      await this.live.close(socket, room);
      return {};
    });
  }

  /** While someone looks at the public rooms, they are told when the list changes. */
  @SubscribeMessage('browse')
  browse(@ConnectedSocket() socket: ChatSocket, @MessageBody() body: unknown) {
    return this.handle(socket, SwitchDto, body, async ({ on }) => {
      await this.live.browse(socket, on);
      return {};
    });
  }

  /** A hidden page leaves notifications to the browser, see PushService. */
  @SubscribeMessage('away')
  away(@ConnectedSocket() socket: ChatSocket, @MessageBody() body: unknown) {
    return this.handle(socket, SwitchDto, body, ({ on }) => {
      socket.data.away = on;
      return {};
    });
  }

  @SubscribeMessage('message')
  message(@ConnectedSocket() socket: ChatSocket, @MessageBody() body: unknown) {
    return this.handle(socket, SendMessageDto, body, async (dto) => ({
      message: await this.chat.send(socket.data.username, dto),
    }));
  }

  @SubscribeMessage('typing')
  typing(@ConnectedSocket() socket: ChatSocket, @MessageBody() body: unknown) {
    return this.handle(socket, TypingDto, body, async ({ room, typing }) => {
      this.mustBeOpen(socket, room);
      const { username } = socket.data;
      // Not from someone who is muted or blocked.
      if (typing) await this.members.needVoice(room, username);
      this.live.showTyping(socket, room, typing);
      return {};
    });
  }

  @SubscribeMessage('seen')
  seen(@ConnectedSocket() socket: ChatSocket, @MessageBody() body: unknown) {
    return this.handle(socket, SeenDto, body, async ({ room, messageId }) => {
      this.mustBeOpen(socket, room);
      await this.reading.markSeen(socket.data.username, room, messageId);
      return {};
    });
  }

  // ---- Calls: see CallsService ----

  @SubscribeMessage('call:start')
  startCall(
    @ConnectedSocket() socket: ChatSocket,
    @MessageBody() body: unknown,
  ) {
    return this.handle(socket, StartCallDto, body, ({ room, video }) =>
      this.calls.start(socket, room, video),
    );
  }

  @SubscribeMessage('call:answer')
  answer(@ConnectedSocket() socket: ChatSocket, @MessageBody() body: unknown) {
    return this.handle(socket, CallIdDto, body, ({ id }) =>
      this.calls.answer(socket, id),
    );
  }

  @SubscribeMessage('call:signal')
  signal(@ConnectedSocket() socket: ChatSocket, @MessageBody() body: unknown) {
    return this.handle(socket, SignalDto, body, ({ id, data }) => {
      this.calls.signal(socket, id, data);
      return {};
    });
  }

  @SubscribeMessage('call:connected')
  talking(@ConnectedSocket() socket: ChatSocket, @MessageBody() body: unknown) {
    return this.handle(socket, CallIdDto, body, ({ id }) => {
      this.calls.talking(socket, id);
      return {};
    });
  }

  @SubscribeMessage('call:resume')
  resume(@ConnectedSocket() socket: ChatSocket, @MessageBody() body: unknown) {
    return this.handle(socket, CallIdDto, body, ({ id }) =>
      this.calls.resume(socket, id),
    );
  }

  @SubscribeMessage('call:end')
  endCall(@ConnectedSocket() socket: ChatSocket, @MessageBody() body: unknown) {
    return this.handle(socket, CallIdDto, body, async ({ id }) => {
      await this.calls.end(socket, id);
      return {};
    });
  }

  private mustBeOpen(socket: ChatSocket, room: string) {
    if (!socket.data.open.has(room)) {
      throw new ForbiddenException('Join the group first');
    }
  }

  /** Checks what the app sent, runs the action, and turns errors into a clear answer. */
  private async handle<Dto extends object, Result extends object>(
    socket: ChatSocket,
    type: Type<Dto>,
    body: unknown,
    action: (dto: Dto) => Promise<Result> | Result,
  ): Promise<Reply<Result>> {
    const no = (status: number, error: string) => ({
      ok: false as const,
      error,
      status,
    });
    if (!this.eventLimit.allow(socket.data.username)) {
      return no(429, 'Too many requests. Wait a few seconds.');
    }
    // Before that, they would not be online yet in the room they open.
    if (!(await socket.data.ready)) return no(401, 'Please sign in again');
    const dto = plainToInstance(
      type,
      typeof body === 'object' && !Array.isArray(body) ? (body ?? {}) : {},
    );
    const [problem] = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    if (problem) {
      const [error] = Object.values(problem.constraints ?? {});
      return no(400, error ?? 'Invalid request');
    }
    try {
      return { ok: true, ...(await action(dto)) };
    } catch (error) {
      if (error instanceof HttpException) {
        return no(error.getStatus(), error.message);
      }
      this.logger.error(error);
      return no(500, 'Something went wrong. Please try again.');
    }
  }
}
