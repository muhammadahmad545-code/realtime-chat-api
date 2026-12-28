import { randomUUID } from 'crypto';
import { ask, collect, next, useChat } from './helpers';

describe('messages', () => {
  const { chat, get, send, enter, makeRoom } = useChat();
  beforeEach(() => makeRoom('general', [chat.bob]));

  describe('messages', () => {
    it('reach everyone in the room and are saved', async () => {
      const a = await enter(chat.ann);
      const b = await enter(chat.bob);
      const arrives = next(b.socket, 'message');
      const reply = await ask(a.socket, 'message', {
        room: 'general',
        content: '  Hello <b>Bob</b>  ',
      });
      expect(reply.ok).toBe(true);
      expect(await arrives).toEqual(reply.message);
      expect(reply.message).toMatchObject({
        sender: 'ann',
        content: 'Hello <b>Bob</b>',
        image: null,
      });
      const history = await get('/chat/general', chat.bob);
      expect(history.body).toEqual({
        messages: [reply.message],
        hasMore: false,
        hasNewer: false,
      });
    });

    it('sent over REST arrive live too', async () => {
      const { socket } = await enter(chat.bob);
      const arrives = next(socket, 'message');
      const res = await send({ room: 'general', content: 'via REST' });
      expect(res.status).toBe(201);
      expect(await arrives).toEqual(res.body);
    });

    it('stay out of other rooms', async () => {
      await makeRoom('one');
      await makeRoom('two', [chat.bob]);
      const a = await enter(chat.ann, 'one');
      const b = await enter(chat.bob, 'two');
      const got = collect(b.socket, 'message');
      await ask(a.socket, 'message', { room: 'one', content: 'hi' });
      await ask(b.socket, 'typing', { room: 'two', typing: false });
      expect(got).toEqual([]);
    });

    it('need the sender to be in the room', async () => {
      const socket = await chat.t.connect(chat.cat.token);
      expect(
        await ask(socket, 'message', { room: 'general', content: 'hi' }),
      ).toEqual({ ok: false, error: 'Join the group first', status: 403 });
      await send({ room: 'general', content: 'hi' }, chat.cat).expect(403);
      await get('/chat/general', chat.cat).expect(403);
      expect((await get('/chat/general')).body.messages).toEqual([]);
    });

    it('are not doubled when the app sends one again', async () => {
      const { socket } = await enter(chat.ann);
      const got = collect(socket, 'message');
      const body = { room: 'general', content: 'once', clientId: randomUUID() };
      const replies = await Promise.all([
        ask(socket, 'message', body),
        ask(socket, 'message', body),
      ]);
      const again = await ask(socket, 'message', body);
      const ids = [...replies, again].map((r) => r.message._id);
      expect(new Set(ids).size).toBe(1);
      expect(got).toHaveLength(1);
      expect((await get('/chat/general')).body.messages).toHaveLength(1);
    });

    it('come 50 at a time, going back to the first one', async () => {
      // Six people, because one person may only send 10 messages in 10 seconds.
      const people = await Promise.all(
        Array.from({ length: 6 }, (_, i) => chat.t.register(`user${i}`)),
      );
      await makeRoom('long', people);
      for (let i = 0; i < 60; i++) {
        await send({ room: 'long', content: `${i}` }, people[i % 6]).expect(
          201,
        );
      }
      const last = (await get('/chat/long')).body;
      expect(last.hasMore).toBe(true);
      expect(last.messages.map((m: any) => +m.content)).toEqual(
        Array.from({ length: 50 }, (_, i) => i + 10),
      );
      const first = (await get(`/chat/long?before=${last.messages[0]._id}`))
        .body;
      expect(first.hasMore).toBe(false);
      expect(first.messages.map((m: any) => +m.content)).toEqual(
        Array.from({ length: 10 }, (_, i) => i),
      );

      const all = (await get('/chat/long?limit=200')).body;
      expect(all.messages).toHaveLength(60);
      expect(all.hasMore).toBe(false);
      await get('/chat/long?limit=201').expect(400);

      // Around one message, and on to the newest again.
      const target = first.messages[5]._id as string;
      const around = (await get(`/chat/long?around=${target}`)).body;
      expect([around.hasMore, around.hasNewer]).toEqual([false, true]);
      expect(around.messages.map((m: any) => +m.content)).toEqual(
        Array.from({ length: 30 }, (_, i) => i),
      );
      const rest = (await get(`/chat/long?after=${around.messages.at(-1)._id}`))
        .body;
      expect(rest.hasNewer).toBe(false);
      expect(rest.messages.map((m: any) => +m.content)).toEqual(
        Array.from({ length: 30 }, (_, i) => i + 30),
      );
    });

    it('are limited to 10 in 10 seconds', async () => {
      const { socket } = await enter(chat.ann);
      const replies = [];
      for (let i = 0; i < 11; i++) {
        replies.push(
          await ask(socket, 'message', { room: 'general', content: `${i}` }),
        );
      }
      expect(replies.filter((r) => r.ok)).toHaveLength(10);
      expect(replies[10].error).toMatch(/too quickly/);
      await send({ room: 'general', content: 'x' }).expect(429);
    });

    it.each([
      ['no text', { room: 'general', content: '   ' }],
      ['very long text', { room: 'general', content: 'x'.repeat(2001) }],
      ['a bad room name', { room: 'No Spaces', content: 'x' }],
      ['an operator as text', { room: { $ne: '' }, content: 'x' }],
      ['a made-up sender', { room: 'general', content: 'x', sender: 'bob' }],
    ])('refuse %s, live and over REST', async (_, body) => {
      const { socket } = await enter(chat.ann);
      expect((await ask(socket, 'message', body)).ok).toBe(false);
      await send(body).expect(400);
    });

    it('survive nonsense from a live connection', async () => {
      const { socket } = await enter(chat.ann);
      for (const body of [undefined, null, 'text', 5, [], [[]]]) {
        expect((await ask(socket, 'message', body)).ok).toBe(false);
      }
      socket.emit('message', { room: 'general', content: 'no answer wanted' });
      await next(socket, 'message');
    });

    it('need a sign-in', async () => {
      await chat.t.http().get('/chat/general').expect(401);
      await chat.t.http().get('/rooms').expect(401);
      await chat.t.http().post('/chat/send').expect(401);
      await chat.t.http().post('/chat/images').expect(401);
    });
  });
});
