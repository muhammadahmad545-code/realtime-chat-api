import { getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Message } from '../src/chat/chat.schemas';
import { Image } from '../src/images/image.schema';
import { Account, bearer, next, PNG, useChat } from './helpers';

const soon = (hours: number) =>
  new Date(Date.now() + hours * 60 * 60_000).toISOString();

describe('deleting a chat for yourself', () => {
  const { chat, as, get, send, makeRoom, enter } = useChat();
  const model = <T>(name: string) =>
    chat.t.app.get<Model<T>>(getModelToken(name));
  const clear = (room: string, who: Account) =>
    as(who, 'post', `/rooms/${room}/clear`);
  const direct = async (from: Account, to: string) =>
    (await as(from, 'post', '/direct', { username: to })).body.name as string;
  const list = async (who: Account, off = false) =>
    (await get(`/rooms${off ? '?off=true' : ''}`, who)).body;
  const texts = async (room: string, who: Account) =>
    (await get(`/chat/${room}`, who)).body.messages.map(
      (message: { content: string }) => message.content,
    );
  const say = async (room: string, content: string, who: Account, more = {}) =>
    (await send({ room, content, ...more }, who).expect(201)).body;
  const picture = async (who: Account) =>
    (
      await chat.t
        .http()
        .post('/chat/images')
        .set('Authorization', bearer(who))
        .attach('image', PNG, 'a.png')
    ).body.id as string;

  it('empties a direct chat for one person only, until the next message', async () => {
    const room = await direct(chat.ann, 'bob');
    await say(room, 'old one', chat.ann);
    await say(room, 'old two', chat.bob);
    const { socket } = await enter(chat.bob, room);
    const gone = next(socket, 'messages:gone');
    await clear(room, chat.bob).expect(204);
    expect(await gone).toMatchObject({ room, ids: [] });

    expect(await list(chat.bob)).toEqual([]);
    expect(await texts(room, chat.bob)).toEqual([]);
    expect(await list(chat.ann)).toHaveLength(1);
    expect(await texts(room, chat.ann)).toEqual(['old one', 'old two']);

    await say(room, 'new', chat.ann);
    const [back] = await list(chat.bob);
    expect(back).toMatchObject({ unread: 1, lastMessage: { content: 'new' } });
    expect(await texts(room, chat.bob)).toEqual(['new']);
    // Opening it again does not bring the old ones back either.
    await clear(room, chat.bob).expect(204);
    expect(await direct(chat.bob, 'ann')).toBe(room);
    expect(await list(chat.bob)).toMatchObject([
      { unread: 0, lastMessage: null },
    ]);
    expect(await texts(room, chat.bob)).toEqual([]);
  });

  it('can be found again, but an empty chat someone only opened cannot', async () => {
    const room = await direct(chat.ann, 'bob');
    expect(await list(chat.bob, true)).toEqual([]);
    await say(room, 'hi', chat.ann);
    await clear(room, chat.bob).expect(204);
    expect(await list(chat.bob, true)).toMatchObject([
      { name: room, person: { username: 'ann' }, lastMessage: null, unread: 0 },
    ]);
  });

  it('really deletes what both people have deleted, with its files', async () => {
    const room = await direct(chat.ann, 'bob');
    await say(room, 'pic', chat.ann, { imageId: await picture(chat.ann) });
    await clear(room, chat.ann).expect(204);
    const messages = model<Message>(Message.name);
    expect(await messages.countDocuments({ room })).toBe(1);
    await say(room, 'later', chat.bob);
    await clear(room, chat.bob).expect(204);
    // Ann still has the second one.
    expect(await texts(room, chat.ann)).toEqual(['later']);
    expect(await messages.countDocuments({ room })).toBe(1);
    expect(await model<Image>(Image.name).countDocuments()).toBe(0);
  });

  it('keeps someone in a group, which can still be found', async () => {
    await makeRoom('general', [chat.bob, chat.cat]);
    await say('general', 'hello', chat.bob);
    await as(chat.ann, 'patch', '/rooms/general/me', {
      favourite: true,
      top: true,
    });
    // Also the owner: nothing changes for the others.
    await clear('general', chat.ann).expect(204);
    expect(await list(chat.ann)).toEqual([]);
    expect(await list(chat.ann, true)).toMatchObject([
      { name: 'general', role: 'owner', lastMessage: null, favourite: false },
    ]);
    expect(await list(chat.bob, true)).toEqual([]);
    expect(await texts('general', chat.bob)).toEqual(['hello']);
    const { body } = await get('/rooms/general', chat.bob);
    expect(body.members).toHaveLength(3);

    await say('general', 'again', chat.cat);
    expect(await list(chat.ann)).toMatchObject([
      { unread: 1, lastMessage: { content: 'again' } },
    ]);
    expect(await list(chat.ann, true)).toEqual([]);
  });

  it('works for a group without messages, and a favourite comes back', async () => {
    await makeRoom('general');
    await clear('general', chat.ann).expect(204);
    expect(await list(chat.ann)).toEqual([]);
    await as(chat.ann, 'patch', '/rooms/general/me', { favourite: true });
    expect(await list(chat.ann)).toHaveLength(1);
  });

  it('leaves no way to the old messages', async () => {
    await makeRoom('general', [chat.bob]);
    const old = await say('general', 'secret plan https://a.example', chat.ann);
    const event = await say('general', 'secret dinner', chat.ann, {
      eventAt: soon(5),
    });
    const called = await say('general', '@bob secret', chat.ann);
    await as(chat.ann, 'put', `/chat/messages/${old._id}/pin`, {
      pinned: true,
    });
    await as(chat.bob, 'put', `/saved/${old._id}`).expect(204);
    await as(chat.bob, 'put', `/reminders/${old._id}`, { at: soon(1) });
    const bob = chat.bob;
    const seen = async () => ({
      search: (await get('/rooms/general/search?q=secret', bob)).body.length,
      everywhere: (await get('/search?q=secret', bob)).body.length,
      links: (await get('/rooms/general/shared?kind=links', bob)).body.messages
        .length,
      pins: (await get('/rooms/general/pins', bob)).body.length,
      events: (await get('/events', bob)).body.length,
      roomEvents: (await get('/rooms/general/events', bob)).body.length,
      saved: (await get('/saved', bob)).body.length,
      reminders: (await get('/reminders', bob)).body.length,
      notices: (await get('/notifications', bob)).body.items.length,
      around: (await get(`/chat/general?around=${old._id}`, bob)).body.messages
        .length,
      before: (await get(`/chat/general?before=${called._id}`, bob)).body
        .messages.length,
    });
    expect(Object.entries(await seen()).filter(([, n]) => !n)).toEqual([]);
    await clear('general', bob).expect(204);
    expect(Object.entries(await seen()).filter(([, n]) => n)).toEqual([]);

    // With a new message in the chat, and by address.
    await say('general', 'fresh', chat.ann);
    expect(await texts('general', bob)).toEqual(['fresh']);
    for (const [method, path, body] of [
      ['put', `/saved/${old._id}`],
      ['put', `/reminders/${old._id}`, { at: soon(1) }],
      ['post', `/chat/messages/${old._id}/forward`, { room: 'general' }],
      [
        'post',
        `/chat/messages/${old._id}/reactions`,
        { emoji: '👍', on: true },
      ],
      ['put', `/events/${event._id}/answer`, { answer: 'going' }],
      ['delete', `/chat/messages/${old._id}`],
    ] as const) {
      const { status } = await as(bob, method, path, body);
      expect([path, status >= 400 && status < 500]).toEqual([path, true]);
    }
    // Ann still has everything.
    expect(await texts('general', chat.ann)).toHaveLength(4);
  });

  it('does not keep an admin from deleting what was reported', async () => {
    await makeRoom('general', [chat.bob, chat.cat]);
    const bad = await say('general', 'rude', chat.bob);
    await clear('general', chat.ann).expect(204);
    await as(chat.cat, 'post', `/chat/messages/${bad._id}/report`, {
      reason: 'x',
    });
    await as(chat.ann, 'delete', `/chat/messages/${bad._id}`).expect(200);
    expect(await texts('general', chat.cat)).toEqual(['']);
  });

  it('is only for people who are in the chat', async () => {
    await makeRoom('secret', [chat.bob], { visibility: 'private' });
    const room = await direct(chat.ann, 'bob');
    await clear('secret', chat.cat).expect(404);
    await clear(room, chat.cat).expect(404);
    await clear('nowhere', chat.cat).expect(404);
    await get('/rooms?off=maybe').expect(400);
  });
});
