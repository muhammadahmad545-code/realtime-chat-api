import { PublicUser } from '../users/users.service';

interface Visitor {
  avatar: string | null;
  sockets: Set<string>;
}

/**
 * Who is in which room right now. People are counted by connection, so closing one
 * of two open tabs does not show them as gone.
 */
export class Presence {
  private readonly rooms = new Map<string, Map<string, Visitor>>();

  /** True when this person was not in the room yet. */
  join(room: string, socketId: string, user: PublicUser): boolean {
    let visitors = this.rooms.get(room);
    if (!visitors)
      this.rooms.set(room, (visitors = new Map<string, Visitor>()));

    const visitor = visitors.get(user.username);
    if (visitor) {
      visitor.sockets.add(socketId);
      return false;
    }
    visitors.set(user.username, {
      avatar: user.avatar,
      sockets: new Set([socketId]),
    });
    return true;
  }

  /** True when this was the person's last connection to the room. */
  leave(room: string, socketId: string, username: string): boolean {
    const visitors = this.rooms.get(room);
    const visitor = visitors?.get(username);
    if (!visitors || !visitor?.sockets.delete(socketId)) return false;
    if (visitor.sockets.size > 0) return false;

    visitors.delete(username);
    if (visitors.size === 0) this.rooms.delete(room);
    return true;
  }

  usersIn(room: string): PublicUser[] {
    return [...(this.rooms.get(room) ?? [])]
      .map(([username, { avatar }]) => ({ username, avatar }))
      .sort((a, b) => a.username.localeCompare(b.username));
  }

  count(room: string): number {
    return this.rooms.get(room)?.size ?? 0;
  }

  setAvatar({ username, avatar }: PublicUser) {
    for (const visitors of this.rooms.values()) {
      const visitor = visitors.get(username);
      if (visitor) visitor.avatar = avatar;
    }
  }
}
