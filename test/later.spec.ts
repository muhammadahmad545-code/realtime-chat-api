import { getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Message } from '../src/chat/chat.schemas';
import { ClockService } from '../src/later/clock.service';
import { Later } from '../src/later/later.schema';
import { ask, bearer, collect, next, PASSWORD, PNG, useChat } from './helpers';

const inMinutes = (minutes: number) =>
  new Date(Date.now() + minutes * 60_000).toISOString();

describe('send later, disappearing messages, search, shared, unread, @everyone', () => {
  const { chat, as, get, send, makeRoom, enter } = useChat();
  beforeEach(() => makeRoom('general', [chat.bob]));

  const say = async (content: string, who = chat.ann, room = 'general') =>
    (await send({ room, content }, who).expect(201)).body;
  const history = async (who = chat.ann, room = 'general') =>
    (await get(`/chat/${room}`, who).expect(200)).body.messages;
  const model = <T>(name: string) =>
    chat.t.app.get<Model<T>>(getModelToken(name));
  /** Twice, because one that already runs may have looked before the change. */
  const tick = async () => {
    const clock = chat.t.app.get(ClockService);
    await clock.tick();
    await clock.tick();
  };
  const direct = async () =>
    (await as(chat.ann, 'post', '/direct', { username: 'bob' })).body.name;

  describe('send later', () => {
    const plan = (body: object = {}, who = chat.ann) =>
      as(who, 'post', '/later', {
        room: 'general',
        content: 'Good morning',
        sendAt: inMinutes(60),
        ...body,
      });
    const isDue = () =>
      model<Later>(Later.name).updateMany({}, { sendAt: new Date() });

    it('waits, unseen by others, and is sent once at its time', async () => {
      const { socket } = await enter(chat.bob);
      const seen = collect(socket, 'message');
      const { body } = await plan().expect(201);
      expect(body).toMatchObject({
        room: { name: 'general', person: null },
        content: 'Good morning',
        problem: null,
      });
      await tick();
      expect(await history()).toHaveLength(0);
      expect((await get('/later', chat.bob)).body).toEqual([]);

      await isDue();
      await tick();
      const messages = await history(chat.bob);
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatchObject({
        sender: 'ann',
        content: 'Good morning',
      });
      expect((await get('/later')).body).toEqual([]);
      await ask(socket, 'join', { room: 'general' });
      expect(seen).toHaveLength(1);
    });

    it('can be changed, sent at once or deleted, only by its writer', async () => {
      const { _id } = (await plan().expect(201)).body;
      const url = `/later/${_id}`;
      await as(chat.bob, 'patch', url, { content: 'x' }).expect(404);
      await as(chat.bob, 'post', `${url}/send`).expect(404);
      await as(chat.bob, 'delete', url).expect(404);
      const sendAt = inMinutes(120);
      const changed = await as(chat.ann, 'patch', url, {
        content: 'Good evening',
        sendAt,
      }).expect(200);
      expect(changed.body).toMatchObject({ content: 'Good evening', sendAt });
      await as(chat.ann, 'post', `${url}/send`).expect(200);
      await as(chat.ann, 'post', `${url}/send`).expect(404);
      expect((await history())[0].content).toBe('Good evening');

      const second = (await plan().expect(201)).body;
      await as(chat.ann, 'delete', `/later/${second._id}`).expect(204);
      expect((await get('/later')).body).toEqual([]);
    });

    it('needs a time ahead, a text and a chat you can write in', async () => {
      await plan({ sendAt: inMinutes(-1) }).expect(400);
      await plan({ sendAt: inMinutes(60 * 24 * 400) }).expect(400);
      await plan({ sendAt: 'tomorrow' }).expect(400);
      await plan({ content: '  ' }).expect(400);
      await plan({}, chat.cat).expect(403);
      await plan({ room: 'nowhere' }).expect(404);
    });

    it('says why it was not sent, and tries again with a new time', async () => {
      const { _id } = (await plan({}, chat.bob).expect(201)).body;
      await as(chat.ann, 'delete', '/rooms/general/members/bob').expect(204);
      const socket = await chat.t.connect(chat.bob.token);
      const told = next(socket, 'later', (event) => event.problem);
      await isDue();
      await tick();
      expect((await told).problem).toBe('Join the group first');
      expect((await get('/later', chat.bob)).body).toMatchObject([
        { problem: 'Join the group first' },
      ]);
      expect(await history()).toHaveLength(0);

      await as(chat.bob, 'post', '/rooms/general/join').expect(204);
      const changed = await as(chat.bob, 'patch', `/later/${_id}`, {
        sendAt: inMinutes(1),
      }).expect(200);
      expect(changed.body.problem).toBeNull();
      await isDue();
      await tick();
      expect(await history()).toHaveLength(1);
    });

    it('goes away with the room and the account', async () => {
      await plan().expect(201);
      await plan({}, chat.bob).expect(201);
      await as(chat.bob, 'post', '/users/me/delete', {
        password: PASSWORD,
      }).expect(204);
      expect(await model(Later.name).countDocuments()).toBe(1);
      await as(chat.ann, 'delete', '/rooms/general').expect(204);
      expect(await model(Later.name).countDocuments()).toBe(0);
    });
  });

  describe('disappearing messages', () => {
    const setTimer = (hours: number, who = chat.ann, room = 'general') =>
      as(who, 'put', `/rooms/${room}/timer`, { hours });
    const timeIsOver = () =>
      model<Message>(Message.name).updateMany(
        { expiresAt: { $exists: true } },
        { expiresAt: new Date() },
      );

    it('take everything with them, but not what was written before', async () => {
      const first = await say('This stays');
      const { socket } = await enter(chat.bob);
      const told = next(socket, 'room:update');
      await setTimer(24).expect(204);
      expect(await told).toEqual({ name: 'general', keepHours: 24 });

      const picture = (
        await chat.t
          .http()
          .post('/chat/images')
          .set('Authorization', bearer(chat.ann))
          .attach('image', PNG, 'a.png')
      ).body.id;
      const { body } = await send({
        room: 'general',
        content: 'Only for @bob',
        imageId: picture,
      }).expect(201);
      const left = Date.parse(body.expiresAt) - Date.now();
      expect(Math.round(left / 3_600_000)).toBe(24);
      await as(chat.bob, 'put', `/saved/${body._id}`).expect(204);
      expect((await get('/notifications', chat.bob)).body.items).toHaveLength(
        1,
      );
      await tick();
      expect(await history()).toHaveLength(2);

      const gone = next(socket, 'messages:gone');
      await timeIsOver();
      await tick();
      expect(await gone).toEqual({ room: 'general', ids: [body._id] });
      expect(await history()).toMatchObject([{ _id: first._id }]);
      await get(`/images/${picture}`).expect(404);
      expect((await get('/saved', chat.bob)).body).toEqual([]);
      expect((await get('/notifications', chat.bob)).body.items).toEqual([]);
      expect((await get('/rooms', chat.bob)).body[0]).toMatchObject({
        keepHours: 24,
        lastMessage: { _id: first._id },
        unread: 1,
      });

      await setTimer(0).expect(204);
      expect((await say('For good')).expiresAt).toBeNull();
    });

    it('are for admins to set, and for both in a conversation', async () => {
      await setTimer(24, chat.bob).expect(403);
      await setTimer(5).expect(400);
      const room = await direct();
      await setTimer(168, chat.cat, room).expect(404);
      await setTimer(168, chat.bob, room).expect(204);
      await say('Hi', chat.ann, room);
      await timeIsOver();
      await tick();
      // The conversation itself stays on the list.
      const { body } = await get('/rooms', chat.bob);
      expect(body.find((r: { name: string }) => r.name === room)).toMatchObject(
        {
          lastMessage: null,
          unread: 0,
          person: { username: 'ann' },
        },
      );
    });
  });

  it('searches all your chats and no others', async () => {
    await as(chat.cat, 'post', '/rooms', { title: 'secret' }).expect(201);
    await say('The key is with cat', chat.cat, 'secret');
    const room = await direct();
    await say('Where is the KEY?');
    await say('My key is gone', chat.bob, room);
    const { body } = await get('/search?q=key').expect(200);
    expect(
      body.map((hit: any) => [
        hit.message.content,
        hit.room.name,
        hit.room.person?.username ?? null,
      ]),
    ).toEqual([
      ['My key is gone', room, 'bob'],
      ['Where is the KEY?', 'general', null],
    ]);
    await get('/search?q=k').expect(400);
    expect((await get('/search?q=.*')).body).toEqual([]);
  });

  it('lists shared pictures and links page by page, for members', async () => {
    const link = await say('Look: https://example.com/a');
    await say('No link here');
    const url = (kind: string, rest = '') =>
      `/rooms/general/shared?kind=${kind}${rest}`;
    const { body } = await get(url('links')).expect(200);
    expect(body).toMatchObject({
      messages: [{ _id: link._id }],
      hasMore: false,
    });
    expect((await get(url('pictures'))).body.messages).toEqual([]);
    expect(
      (await get(url('links', `&before=${link._id}`))).body.messages,
    ).toEqual([]);
    await get(url('secrets')).expect(400);
    await get(url('links'), chat.cat).expect(403);
  });

  it('marks a chat as read or unread', async () => {
    await say('Hi @bob');
    const mine = async () => (await get('/rooms', chat.bob)).body[0];
    expect(await mine()).toMatchObject({ unread: 1, marked: false });
    const { socket } = await enter(chat.ann);
    const seen = next(socket, 'seen');
    await as(chat.bob, 'post', '/rooms/general/read').expect(204);
    expect(await seen).toMatchObject({ username: 'bob' });
    expect(await mine()).toMatchObject({ unread: 0, mentions: 0 });
    expect((await get('/notifications', chat.bob)).body.unread).toBe(0);

    await as(chat.bob, 'post', '/rooms/general/unread').expect(204);
    expect(await mine()).toMatchObject({ unread: 0, marked: true });
    expect((await get('/rooms')).body[0].marked).toBe(false);
    await as(chat.bob, 'post', '/rooms/general/read').expect(204);
    expect((await mine()).marked).toBe(false);
    await as(chat.cat, 'post', '/rooms/general/unread').expect(403);
  });

  it('@everyone reaches the whole room, from the people who run it', async () => {
    await as(chat.cat, 'post', '/rooms/general/join').expect(204);
    await as(chat.cat, 'patch', '/rooms/general/me', { notify: 'off' });
    const message = await say('@everyone we start at six');
    expect(message.everyone).toBe(true);
    const inbox = async (who = chat.bob) =>
      (await get('/notifications', who)).body.items;
    expect(await inbox()).toMatchObject([
      { type: 'mention', from: { username: 'ann' } },
    ]);
    expect(await inbox(chat.cat)).toEqual([]);
    expect(await inbox(chat.ann)).toEqual([]);
    expect((await get('/rooms', chat.bob)).body[0].mentions).toBe(1);

    expect((await say('@everyone hello', chat.bob)).everyone).toBe(false);
    expect(await inbox(chat.ann)).toEqual([]);
    for (const name of ['everyone', 'Everyone']) {
      await chat.t
        .http()
        .post('/auth/register')
        .send({ username: name, password: PASSWORD })
        .expect(409);
    }
    for (let i = 0; i < 4; i++) await say('@everyone again');
    await send({ room: 'general', content: '@everyone again' }).expect(429);
  });
});
