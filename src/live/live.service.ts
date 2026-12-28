import { Injectable } from '@nestjs/common';
import { Server, Socket } from 'socket.io';
import { Presence } from './presence';

export interface SocketData {
  username: string;
  sessionId: string;
  expiresAt: number;
  /** Rooms open on screen. */
  open: Set<string>;
  /** The page is hidden, such as on a locked phone, and shows nothing itself. */
  away?: boolean;
  expiry?: NodeJS.Timeout;
  /** False when the connection was refused after all. */
  ready?: Promise<boolean>;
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
/** People looking at the list of public rooms. */
const BROWSING = 'browsing';
const BROWSING_EVERY_MS = 3000;
/** Tabs and devices of one person. */
export const MAX_CONNECTIONS = 20;

/** The one place that sends live events and decides which connections get them. */
@Injectable()
export class LiveService {
  readonly presence = new Presence();
  private server: Server;
  private browsingTimer?: NodeJS.Timeout;
  private browsingSentAt = 0;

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

  toConnection(id: string, event: string, data: object) {
    this.server.to(id).emit(event, data);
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

  /** False when this person has too many connections already. */
  async connect(socket: ChatSocket): Promise<boolean> {
    const { username, sessionId } = socket.data;
    if (this.isFull(username)) return false;
    this.presence.connect(username, socket.id);
    await socket.join([user(username), session(sessionId)]);
    return true;
  }

  isFull(username: string) {
    return this.presence.connections(username) >= MAX_CONNECTIONS;
  }

  /** Gives a new connection the updates of its person's rooms. */
  async follow(socket: ChatSocket, rooms: string[], quiet: Set<string>) {
    if (!socket.connected) return;
    await socket.join(rooms.map(members));
    for (const room of rooms) {
      if (!quiet.has(room)) this.showOnline(room, socket.data.username);
    }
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
  }

  /** Lets the members see that someone is here, if they are. */
  showOnline(room: string, username: string) {
    if (this.presence.addTo(room, username)) {
      this.announce(room, username, true);
    }
  }

  hideOnline(room: string, username: string) {
    if (!this.presence.in(room).includes(username)) return;
    this.presence.removeFrom(room, username);
    this.announce(room, username, false);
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
    this.hideOnline(room, username);
    this.toUser(username, 'removed', { room, reason });
  }

  async closeRoom(room: string) {
    this.toMembers(room, 'removed', { room, reason: 'deleted' });
    this.presence.closeRoom(room);
    await this.cut(members(room), room);
  }

  async browse(socket: ChatSocket, on: boolean) {
    if (on) await socket.join(BROWSING);
    else await socket.leave(BROWSING);
  }

  /** Public rooms changed. Many changes in a short time are told as one. */
  publicRoomsChanged() {
    if (this.browsingTimer) return;
    const wait = this.browsingSentAt + BROWSING_EVERY_MS - Date.now();
    this.browsingTimer = setTimeout(
      () => {
        this.browsingTimer = undefined;
        this.browsingSentAt = Date.now();
        this.server.to(BROWSING).emit('discover');
      },
      Math.max(wait, 50),
    ).unref();
  }

  /** Is there a page with this sign-in that shows notifications by itself? */
  isOpen(sessionId: string): boolean {
    const { adapter, sockets } = this.server.sockets;
    const ids = adapter.rooms.get(session(sessionId)) ?? [];
    return [...ids].some((id) => {
      const socket = sockets.get(id) as ChatSocket | undefined;
      return !!socket && !socket.data.away;
    });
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
