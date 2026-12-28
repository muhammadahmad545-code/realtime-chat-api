/**
 * Who is online, and in which of their rooms that shows. People are counted by
 * connection, so closing one of two open tabs does not show them as gone.
 */
export class Presence {
  private readonly people = new Map<
    string,
    { sockets: Set<string>; rooms: Set<string>; hidden: boolean }
  >();
  private readonly rooms = new Map<string, Set<string>>();

  /** Someone hidden is never shown as online. What the newest connection says counts. */
  connect(username: string, socketId: string, hidden = false) {
    const person = this.people.get(username);
    if (person) {
      person.sockets.add(socketId);
      person.hidden = hidden;
    } else {
      this.people.set(username, {
        sockets: new Set([socketId]),
        rooms: new Set(),
        hidden,
      });
    }
  }

  connections(username: string): number {
    return this.people.get(username)?.sockets.size ?? 0;
  }

  /** The rooms where this person just went offline. Empty while another tab is open. */
  disconnect(username: string, socketId: string): string[] {
    const person = this.people.get(username);
    if (!person?.sockets.delete(socketId) || person.sockets.size) return [];
    const rooms = this.leaveAll(username);
    this.people.delete(username);
    return rooms;
  }

  /** They chose to be hidden or not. Gives the rooms where they no longer show. */
  choose(username: string, hidden: boolean): string[] {
    const person = this.people.get(username);
    if (person) person.hidden = hidden;
    return this.leaveAll(username);
  }

  private leaveAll(username: string): string[] {
    const rooms = [...(this.people.get(username)?.rooms ?? [])];
    rooms.forEach((room) => this.removeFrom(room, username));
    return rooms;
  }

  /** True when this person was not shown as online in the room yet. */
  addTo(room: string, username: string): boolean {
    const person = this.people.get(username);
    if (!person || person.hidden || person.rooms.has(room)) return false;
    person.rooms.add(room);
    const here = this.rooms.get(room);
    if (here) here.add(username);
    else this.rooms.set(room, new Set([username]));
    return true;
  }

  removeFrom(room: string, username: string) {
    this.people.get(username)?.rooms.delete(room);
    const here = this.rooms.get(room);
    here?.delete(username);
    if (!here?.size) this.rooms.delete(room);
  }

  closeRoom(room: string) {
    for (const username of this.in(room)) this.removeFrom(room, username);
  }

  in(room: string): string[] {
    return [...(this.rooms.get(room) ?? [])];
  }

  count(room: string): number {
    return this.rooms.get(room)?.size ?? 0;
  }
}
