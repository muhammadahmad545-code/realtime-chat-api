import { getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Message } from '../src/chat/chat.schemas';
import { PushService } from '../src/push/push.service';
import { Account, collect, next, useChat } from './helpers';

const soon = (hours: number) =>
  new Date(Date.now() + hours * 60 * 60_000).toISOString();

describe('what is only for you', () => {
  const { chat, as, get, send, makeRoom, enter } = useChat();
  const messages = () =>
    chat.t.app.get<Model<Message>>(getModelToken(Message.name));
  const direct = async (from: Account, to: string) =>
    (await as(from, 'post', '/direct', { username: to }).expect(200)).body
      .name as string;
  const list = async (who: Account) => (await get('/rooms', who)).body;
  const texts = async (room: string, who: Account) =>
    (await get(`/chat/${room}`, who)).body.messages.map(
      (message: { content: string }) => message.content,
    );
  const say = async (room: string, content: string, who: Account, more = {}) =>
    (await send({ room, content, ...more }, who).expect(201)).body;
  const hide = (id: string, who: Account) =>
    as(who, 'post', `/chat/messages/${id}/hide`);

  describe('deleting one message for yourself', () => {
    it('takes away a message of someone else, only for you', async () => {
      await makeRoom('general', [chat.bob]);
      await say('general', 'first', chat.ann);
      const bad = await say('general', 'secret words', chat.ann);
      await as(chat.bob, 'put', `/saved/${bad._id}`).expect(204);
      await as(chat.bob, 'put', `/reminders/${bad._id}`, { at: soon(1) });
      const { socket } = await enter(chat.bob, 'general');
      const ann = await enter(chat.ann, 'general');
      const noticed = collect(ann.socket, 'messages:gone');
      const gone = next(socket, 'messages:gone');
      await hide(bad._id, chat.bob).expect(204);
      expect(await gone).toEqual({ room: 'general', ids: [bad._id] });

      expect(await texts('general', chat.bob)).toEqual(['first']);
      // The list shows the one before it, and does not count it.
      expect(await list(chat.bob)).toMatchObject([
        { unread: 1, lastMessage: { content: 'first' } },
      ]);
      for (const path of [
        '/search?q=secret',
        '/rooms/general/search?q=secret',
        '/saved',
        '/reminders',
      ]) {
        expect([path, (await get(path, chat.bob)).body]).toEqual([path, []]);
      }
      for (const [method, path] of [
        ['put', `/saved/${bad._id}`],
        ['post', `/chat/messages/${bad._id}/forward`],
      ] as const) {
        await as(chat.bob, method, path, { room: 'general' }).expect(404);
      }
      expect(await texts('general', chat.ann)).toHaveLength(2);
      expect(noticed).toEqual([]);
      expect(await list(chat.ann)).toMatchObject([
        { lastMessage: { content: 'secret words' } },
      ]);
    });

    it('is not for strangers, and an admin can still delete it for all', async () => {
      await makeRoom('general', [chat.bob]);
      const one = await say('general', 'hello', chat.bob);
      await hide(one._id, chat.cat).expect(404);
      await hide(one._id, chat.ann).expect(204);
      await as(chat.ann, 'delete', `/chat/messages/${one._id}`).expect(200);
      expect(await texts('general', chat.bob)).toEqual(['']);
      expect(await texts('general', chat.ann)).toEqual([]);
    });

    it('erases what both people of a conversation deleted', async () => {
      const room = await direct(chat.ann, 'bob');
      const one = await say(room, 'hello', chat.ann);
      await hide(one._id, chat.ann).expect(204);
      expect(await messages().countDocuments()).toBe(1);
      await hide(one._id, chat.bob).expect(204);
      expect(await messages().countDocuments()).toBe(0);
    });
  });

  describe('archived chats', () => {
    it('are marked for you, stay there, and only tell you when you are called', async () => {
      await makeRoom('general', [chat.bob]);
      const told = jest.spyOn(chat.t.app.get(PushService), 'tell');
      const change = (body: object) =>
        as(chat.bob, 'patch', '/rooms/general/me', body).expect(204);
      await change({ top: true });
      await change({ archived: true });
      expect(await list(chat.bob)).toMatchObject([
        { archived: true, top: false },
      ]);
      expect(await list(chat.ann)).toMatchObject([{ archived: false }]);

      await say('general', 'just talking', chat.ann);
      expect(told.mock.calls.at(-1)?.[0]).toEqual([]);
      await say('general', 'where are you @bob', chat.ann);
      expect(told.mock.calls.at(-1)?.[0]).toEqual(['bob']);
      expect(await list(chat.bob)).toMatchObject([
        { archived: true, unread: 2 },
      ]);

      // Whoever keeps it at the top wants it back.
      await change({ top: true });
      expect(await list(chat.bob)).toMatchObject([
        { archived: false, top: true },
      ]);
    });
  });

  describe('notes to yourself', () => {
    it('are a chat with only you in it', async () => {
      const room = await direct(chat.ann, 'ann');
      expect(await direct(chat.ann, 'ANN')).toBe(room);
      expect(await list(chat.ann)).toEqual([]);
      const note = await say(room, 'buy milk', chat.ann);
      expect(await list(chat.ann)).toMatchObject([
        {
          memberCount: 1,
          unread: 0,
          person: { username: 'ann', name: 'ann (you)' },
        },
      ]);
      expect((await get(`/rooms/${room}`)).body.members).toHaveLength(1);
      await get(`/chat/${room}`, chat.bob).expect(404);
      expect(await list(chat.bob)).toEqual([]);

      // Nobody else has it, so it is really gone.
      await hide(note._id, chat.ann).expect(204);
      expect(await messages().countDocuments()).toBe(0);
      await say(room, 'again', chat.ann);
      await as(chat.ann, 'post', `/rooms/${room}/clear`).expect(204);
      expect(await messages().countDocuments()).toBe(0);
    });

    it('go away with the account', async () => {
      const room = await direct(chat.ann, 'ann');
      await say(room, 'buy milk', chat.ann);
      await as(chat.ann, 'post', '/users/me/delete', {
        password: 'correct horse',
      }).expect(204);
      expect(await messages().countDocuments()).toBe(0);
    });
  });

  it('lists the people you know, the closest first, without the blocked', async () => {
    expect((await get('/users/me/known')).body).toEqual([]);
    await makeRoom('general', [chat.bob, chat.cat]);
    await makeRoom('second', [chat.bob]);
    const names = async () =>
      (await get('/users/me/known')).body.map(
        (user: { username: string }) => user.username,
      );
    expect(await names()).toEqual(['bob', 'cat']);
    const room = await direct(chat.cat, 'ann');
    // Cat has not written anything yet, so nobody hears of it.
    expect(await names()).toEqual(['bob', 'cat']);
    await send({ room, content: 'hi' }, chat.cat).expect(201);
    expect(await names()).toEqual(['cat', 'bob']);
    await as(chat.ann, 'put', '/users/me/blocked/bob').expect(204);
    expect(await names()).toEqual(['cat']);
  });
});

describe('groups where only admins write', () => {
  const { chat, as, get, send, makeRoom, enter } = useChat();

  it('let everyone else read, react and vote', async () => {
    await makeRoom('news', [chat.bob, chat.cat]);
    const own = (
      await send({ room: 'news', content: 'mine' }, chat.bob).expect(201)
    ).body;
    const { socket } = await enter(chat.bob, 'news');
    const told = next(socket, 'room:update');
    await as(chat.bob, 'patch', '/rooms/news', { adminsOnly: true }).expect(
      403,
    );
    await as(chat.ann, 'patch', '/rooms/news', { adminsOnly: true }).expect(
      200,
    );
    expect(await told).toMatchObject({ adminsOnly: true });

    const body = { room: 'news', content: 'hello' };
    await send(body, chat.bob).expect(403);
    await as(chat.bob, 'post', `/chat/messages/${own._id}/forward`, {
      room: 'news',
    }).expect(403);
    await as(chat.bob, 'patch', `/chat/messages/${own._id}`, {
      content: 'changed',
    }).expect(403);
    const poll = (
      await send({ ...body, pollOptions: ['a', 'b'] }, chat.ann).expect(201)
    ).body;
    await as(chat.bob, 'put', `/chat/messages/${poll._id}/vote`, {
      options: [0],
    }).expect(200);
    await as(chat.bob, 'post', `/chat/messages/${poll._id}/reactions`, {
      emoji: '👍',
      on: true,
    }).expect(200);

    await as(chat.ann, 'patch', '/rooms/news/members/cat', { role: 'admin' });
    await send(body, chat.cat).expect(201);
    await as(chat.ann, 'patch', '/rooms/news', { adminsOnly: false });
    await send(body, chat.bob).expect(201);
    expect((await get('/rooms', chat.bob)).body[0].adminsOnly).toBe(false);
  });
});

describe('the length of an event', () => {
  const { chat, as, get, send, makeRoom } = useChat();

  it('says when it ends, and it is over then', async () => {
    await makeRoom('general');
    const eventAt = soon(2);
    const plan = (more: object) =>
      send({ room: 'general', content: 'Dinner', eventAt, ...more });
    const { body } = await plan({ eventMinutes: 90 }).expect(201);
    expect(Date.parse(body.event.endsAt) - Date.parse(eventAt)).toBe(
      90 * 60_000,
    );
    const open = (await plan({}).expect(201)).body;
    expect(open.event.endsAt).toBeNull();
    await plan({ eventMinutes: 0 }).expect(400);
    await send({
      room: 'general',
      content: 'Dinner',
      eventMinutes: 60,
    }).expect(400);

    // Both began two hours ago; one of them took 90 minutes.
    const model = chat.t.app.get<Model<Message>>(getModelToken(Message.name));
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
    await model.updateMany({}, { $set: { 'event.startsAt': ago(120) } });
    await model.updateOne(
      { _id: body._id },
      { $set: { 'event.endsAt': ago(30) } },
    );
    const coming = (await get('/events')).body;
    expect(coming).toHaveLength(1);
    expect(coming[0].message._id).toBe(open._id);
    const answer = (id: string) =>
      as(chat.ann, 'put', `/events/${id}/answer`, { answer: 'maybe' });
    await answer(body._id).expect(400);
    await answer(open._id).expect(200);
  });
});
