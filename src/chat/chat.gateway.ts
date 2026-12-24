import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  Type,
} from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Server, Socket } from 'socket.io';
import { AuthService } from '../auth/auth.service';
import { PublicUser, toPublicUser } from '../users/users.service';
import { ChatService, MessageView } from './chat.service';
import { RoomDto, SeenDto, SendMessageDto, TypingDto } from './dto/chat.dto';
import { Presence } from './presence';
import { RateLimiter } from './rate-limiter';

interface SocketData {
  user: PublicUser;
  expiresAt: number;
  rooms: Set<string>;
  expiry?: NodeJS.Timeout;
}
type ChatSocket = Socket<any, any, any, SocketData>;

/** What every event answers with, so the app always knows if it worked. */
export type Reply<T = object> =
  | ({ ok: true } & T)
  | { ok: false; error: string };

/** Every signed-in connection is here and gets room list updates. */
const LOBBY = 'lobby';
/** The prefix stops a room name from matching Socket.IO's own private channels. */
const channel = (room: string) => `room:${room}`;
/** setTimeout cannot wait longer than this. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

@Injectable()
@WebSocketGateway()
export class ChatGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  @WebSocketServer() private readonly server: Server;

  private readonly logger = new Logger(ChatGateway.name);
  private readonly presence = new Presence();
  private readonly messageLimit = new RateLimiter(10, 10_000);
  private readonly eventLimit = new RateLimiter(100, 10_000);

  constructor(
    private readonly auth: AuthService,
    private readonly chat: ChatService,
  ) {}

  afterInit(server: Server) {
    // Runs before "connect", so no event can arrive from someone not signed in.
    server.use((socket: ChatSocket, next) => {
      this.auth
        .verify(socket.handshake.auth.token)
        .then(({ user, expiresAt }) => {
          socket.data.user = toPublicUser(user);
          socket.data.expiresAt = expiresAt;
          socket.data.rooms = new Set();
          next();
        })
        .catch(() => next(new Error('unauthorized')));
    });
  }

  async handleConnection(socket: ChatSocket) {
    socket.data.expiry = setTimeout(
      () => socket.disconnect(true),
      Math.min(socket.data.expiresAt - Date.now(), MAX_TIMEOUT_MS),
    );
    await socket.join(LOBBY);
  }

  handleDisconnect(socket: ChatSocket) {
    clearTimeout(socket.data.expiry);
    for (const room of socket.data.rooms ?? []) this.exit(socket, room);
  }

  @SubscribeMessage('join')
  join(@ConnectedSocket() socket: ChatSocket, @MessageBody() body: unknown) {
    return this.handle(socket, RoomDto, body, async ({ room }) => {
      await socket.join(channel(room));
      // They may have closed the tab while we waited.
      if (!socket.connected) return {};
      socket.data.rooms.add(room);
      if (this.presence.join(room, socket.id, socket.data.user)) {
        this.announceUsers(room);
      }
      return {
        users: this.presence.usersIn(room),
        readers: await this.chat.readersOf(room),
      };
    });
  }

  @SubscribeMessage('leave')
  leave(@ConnectedSocket() socket: ChatSocket, @MessageBody() body: unknown) {
    return this.handle(socket, RoomDto, body, async ({ room }) => {
      await socket.leave(channel(room));
      this.exit(socket, room);
      return {};
    });
  }

  @SubscribeMessage('message')
  message(@ConnectedSocket() socket: ChatSocket, @MessageBody() body: unknown) {
    return this.handle(socket, SendMessageDto, body, async (dto) => {
      this.mustBeIn(socket, dto.room);
      return { message: await this.publish(socket.data.user.username, dto) };
    });
  }

  @SubscribeMessage('typing')
  typing(@ConnectedSocket() socket: ChatSocket, @MessageBody() body: unknown) {
    // eslint-disable-next-line @typescript-eslint/require-await
    return this.handle(socket, TypingDto, body, async ({ room, typing }) => {
      this.mustBeIn(socket, room);
      const { username } = socket.data.user;
      socket.to(channel(room)).emit('typing', { room, username, typing });
      return {};
    });
  }

  @SubscribeMessage('seen')
  seen(@ConnectedSocket() socket: ChatSocket, @MessageBody() body: unknown) {
    return this.handle(socket, SeenDto, body, async ({ room, messageId }) => {
      this.mustBeIn(socket, room);
      const { username } = socket.data.user;
      if (await this.chat.markSeen(username, room, messageId)) {
        this.server
          .to(channel(room))
          .emit('seen', { room, username, messageId });
      }
      return {};
    });
  }

  /** Saves a message and shows it to everyone. The REST endpoint uses this too. */
  async publish(sender: string, dto: SendMessageDto): Promise<MessageView> {
    if (!this.messageLimit.allow(sender)) {
      throw new HttpException(
        'You are sending messages too quickly. Wait a few seconds.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const { message, created } = await this.chat.create(sender, dto);
    if (created) {
      this.server.to(channel(dto.room)).emit('message', message);
      this.server.to(LOBBY).emit('room', {
        name: dto.room,
        lastMessage: message,
        online: this.presence.count(dto.room),
      });
    }
    return message;
  }

  /** Shows a new profile picture to everyone straight away. */
  announceProfile(user: PublicUser) {
    this.presence.setAvatar(user);
    for (const socket of this.server.sockets.sockets.values() as Iterable<ChatSocket>) {
      if (socket.data.user?.username === user.username) socket.data.user = user;
    }
    this.server.to(LOBBY).emit('profile', user);
  }

  onlineIn(room: string) {
    return this.presence.count(room);
  }

  private exit(socket: ChatSocket, room: string) {
    socket.data.rooms.delete(room);
    if (this.presence.leave(room, socket.id, socket.data.user.username)) {
      this.announceUsers(room);
    }
  }

  private announceUsers(room: string) {
    const users = this.presence.usersIn(room);
    this.server.to(channel(room)).emit('users', { room, users });
    this.server.to(LOBBY).emit('online', { room, online: users.length });
  }

  private mustBeIn(socket: ChatSocket, room: string) {
    if (!socket.data.rooms.has(room)) {
      throw new HttpException('Join the room first', HttpStatus.FORBIDDEN);
    }
  }

  /** Checks what the app sent, runs the action, and turns errors into a clear answer. */
  private async handle<Dto extends object, Result extends object>(
    socket: ChatSocket,
    type: Type<Dto>,
    body: unknown,
    action: (dto: Dto) => Promise<Result>,
  ): Promise<Reply<Result>> {
    if (!this.eventLimit.allow(socket.data.user.username)) {
      return { ok: false, error: 'Too many requests. Wait a few seconds.' };
    }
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
      return { ok: false, error: error ?? 'Invalid request' };
    }
    try {
      return { ok: true, ...(await action(dto)) };
    } catch (error) {
      if (error instanceof HttpException) {
        return { ok: false, error: error.message };
      }
      this.logger.error(error);
      return { ok: false, error: 'Something went wrong. Please try again.' };
    }
  }
}
