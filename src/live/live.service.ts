import { Injectable } from '@nestjs/common';
import { Server, Socket } from 'socket.io';
import { Presence } from './presence';

export interface SocketData {
  username: string;
  sessionId: string;
  expiresAt: number;
  /** Rooms open on screen. */
  open: Set<string>;
  expiry?: NodeJS.Timeout;
}
export type ChatSocket = Socket<any, any, any, SocketData>;

/** Why someone can no longer see a room. */
export type RemovedReason = 'left' | 'removed' | 'banned' | 'deleted';

// The prefixes stop a room name from matching Socket.IO's own private channels.
/** People who have the room open: messages, typing, read marks. */
const viewers = (room: string) => `room:${room}`;
/** Every member who is connected: updates for their room list. */
const members = (room: string) => `members:${room}`;
const user = (username: string) => `user:${username}`;
const session = (id: string) => `session:${id}`;

/** The one place that sends live events and decides which connections get them. */
@Injectable()
export class LiveService {
  readonly presence = new Presence();
  private server: Server;

  start(server: Server) {
    this.server = server;
  }

  toViewers(room: string, event: string, data: object) {
    this.server.to(viewers(room)).emit(event, data);
  }

  /** Everyone who has the room open, apart from this person. */
  toOthers(room: string, username: string, event: string, data: object) {
    this.server.to(viewers(room)).except(user(username)).emit(event, data);
  }

  toMembers(room: string, event: string, data: object) {
    this.server.to(members(room)).emit(event, data);
  }

  toUser(username: string, event: string, data: object = {}) {
    this.server.to(user(username)).emit(event, data);
  }

  /** Each connection gets it once, even when it is in several of the rooms. */
  toUserAndRooms(
    username: string,
    rooms: string[],
    event: string,
    data: object,
  ) {
    this.server
      .to([user(username), ...rooms.map((room) => members(room))])
      .emit(event, data);
  }

  async connect(socket: ChatSocket) {
    const { username, sessionId } = socket.data;
    await socket.join([user(username), session(sessionId)]);
    this.presence.connect(username, socket.id);
  }

  disconnect(socket: ChatSocket) {
    const { username } = socket.data;
    for (const room of this.presence.disconnect(username, socket.id)) {
      this.announce(room, username, false);
    }
  }

  /** Gives every connection of a member the updates of a room. */
  subscribe(username: string, room: string) {
    this.server.in(user(username)).socketsJoin(members(room));
    if (this.presence.addTo(room, username)) {
      this.announce(room, username, true);
    }
  }

  async open(socket: ChatSocket, room: string) {
    await socket.join(viewers(room));
    if (socket.connected) socket.data.open.add(room);
  }

  async close(socket: ChatSocket, room: string) {
    socket.data.open.delete(room);
    await socket.leave(viewers(room));
  }

  /** Cuts a person off from a room on all their devices at once. */
  async drop(username: string, room: string, reason: RemovedReason) {
    await this.cut(user(username), room);
    if (this.presence.in(room).includes(username)) {
      this.presence.removeFrom(room, username);
      this.announce(room, username, false);
    }
    this.toUser(username, 'removed', { room, reason });
  }

  async closeRoom(room: string) {
    this.toMembers(room, 'removed', { room, reason: 'deleted' });
    this.presence.closeRoom(room);
    await this.cut(members(room), room);
  }

  endSession(id: string) {
    this.server.in(session(id)).disconnectSockets(true);
  }

  private async cut(channel: string, room: string) {
    for (const socket of await this.server.in(channel).fetchSockets()) {
      (socket.data as SocketData).open.delete(room);
      socket.leave(viewers(room));
      socket.leave(members(room));
    }
  }

  private announce(room: string, username: string, online: boolean) {
    this.toMembers(room, 'online', {
      room,
      username,
      online,
      count: this.presence.count(room),
    });
  }
}
