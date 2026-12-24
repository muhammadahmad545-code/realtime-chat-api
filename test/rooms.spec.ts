import { ask, bearer, collect, next, PNG, useChat } from './helpers';

describe('rooms', () => {
  const { chat, get, send, enter } = useChat();

  describe('who is here', () => {
    it('updates when people join, leave and disconnect', async () => {
      const a = await enter(chat.ann);
      expect(a.joined.users).toEqual([{ username: 'ann', avatar: null }]);

      const names = (n: number) =>
        next(a.socket, 'users', (e: any) => e.users.length === n);
      let change = names(2);
      const b = await enter(chat.bob);
      expect((await change).users.map((u: any) => u.username)).toEqual([
        'ann',
        'bob',
      ]);

      change = names(1);
      await ask(b.socket, 'leave', { room: 'general' });
      await change;
      const got = collect(b.socket, 'message');
      await ask(a.socket, 'message', { room: 'general', content: 'gone?' });
      await ask(b.socket, 'join', { room: 'other' });
      expect(got).toEqual([]);

      await ask(b.socket, 'join', { room: 'general' });
      change = names(1);
      b.socket.disconnect();
      await change;
    });

    it('shows typing to the others only', async () => {
      const a = await enter(chat.ann);
      const b = await enter(chat.bob);
      const own = collect(a.socket, 'typing');
      const arrives = next(b.socket, 'typing');
      await ask(a.socket, 'typing', { room: 'general', typing: true });
      expect(await arrives).toEqual({
        room: 'general',
        username: 'ann',
        typing: true,
      });
      expect(own).toEqual([]);
    });

    it('shows a new profile picture straight away', async () => {
      const { socket } = await enter(chat.bob);
      await send({ room: 'general', content: 'old message' });
      const arrives = next(socket, 'profile');
      const res = await chat.t
        .http()
        .put('/users/me/avatar')
        .set('Authorization', bearer(chat.ann))
        .attach('image', PNG, 'a.png');
      expect(await arrives).toEqual(res.body);
      const { messages } = (await get('/chat/general')).body;
      expect(messages[0].avatar).toBe(res.body.avatar);
    });
  });

  describe('seen', () => {
    it('is shown live, saved, and never goes back', async () => {
      const a = await enter(chat.ann);
      const b = await enter(chat.bob);
      const say = async (content: string) =>
        (await ask(a.socket, 'message', { room: 'general', content })).message
          ._id as string;
      const [first, second] = [await say('1'), await say('2')];

      const arrives = next(a.socket, 'seen');
      await ask(b.socket, 'seen', { room: 'general', messageId: second });
      expect(await arrives).toEqual({
        room: 'general',
        username: 'bob',
        messageId: second,
      });
      await ask(b.socket, 'seen', { room: 'general', messageId: first });

      const again = await enter(chat.ann);
      expect(again.joined.readers).toEqual({ bob: second });
    });

    it('ignores messages from another room', async () => {
      const { body } = await send({ room: 'other', content: 'x' });
      const { socket } = await enter(chat.bob);
      await ask(socket, 'seen', { room: 'general', messageId: body._id });
      const again = await enter(chat.bob);
      expect(again.joined.readers).toEqual({});
    });
  });

  describe('room list', () => {
    it('shows the last message, people online and unread count', async () => {
      const b = await enter(chat.bob);
      const { body: first } = await send({ room: 'general', content: 'one' });
      await ask(b.socket, 'seen', { room: 'general', messageId: first._id });
      await send({ room: 'general', content: 'two' });
      await send({ room: 'general', content: 'mine' }, chat.bob);
      await send({ room: 'other', content: 'newest' });

      const { body } = await get('/rooms', chat.bob);
      expect(
        body.map((r: any) => [
          r.name,
          r.lastMessage.content,
          r.online,
          r.opened,
          r.unread,
        ]),
      ).toEqual([
        ['other', 'newest', 0, false, 0],
        ['general', 'mine', 1, true, 1],
      ]);
    });

    it('updates live for people in other rooms', async () => {
      const { socket } = await enter(chat.bob, 'other');
      const arrives = next(socket, 'room');
      await send({ room: 'general', content: 'news' });
      expect(await arrives).toMatchObject({
        name: 'general',
        online: 0,
        lastMessage: { content: 'news' },
      });
    });
  });
});
