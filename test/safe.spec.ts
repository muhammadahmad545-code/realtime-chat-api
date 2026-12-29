import { getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { CallsService } from '../src/calls/calls.service';
import { networkOf } from '../src/common/address';
import { DAILY, UsageService } from '../src/common/usage.service';
import { LaterService } from '../src/later/later.service';
import { MembersService } from '../src/rooms/members.service';
import { Member } from '../src/rooms/rooms.schemas';
import { ask, next, PASSWORD, startApp, useChat } from './helpers';

/** Holes that a security check found before the app went online. */
describe('safe', () => {
  const { chat, as, get, send, makeRoom } = useChat();

  it('nobody keeps a connection to an account that is being deleted', async () => {
    const old = await chat.t.connect(chat.bob.token);
    const login = () =>
      chat.t
        .http()
        .post('/auth/login')
        .send({ username: 'bob', password: PASSWORD });
    const { token } = await chat.t.register('dan');
    const during: number[] = [];
    // In the middle of the deletion, they try to sign in again.
    jest
      .spyOn(chat.t.app.get(LaterService), 'forgetPerson')
      .mockImplementationOnce(async () => {
        during.push((await login()).status);
        await expect(chat.t.connect(chat.bob.token)).rejects.toThrow(
          'unauthorized',
        );
      });
    await as(chat.bob, 'post', '/users/me/delete', {
      password: PASSWORD,
    }).expect(204);
    expect(during).toEqual([401]);
    expect(old.connected).toBe(false);
    expect((await get('/auth/me', { ...chat.bob, token })).body.username).toBe(
      'dan',
    );
  });

  it('nobody gets the name of a deleted account', async () => {
    await as(chat.bob, 'post', '/users/me/delete', {
      password: PASSWORD,
    }).expect(204);
    const register = (username: string) =>
      chat.t
        .http()
        .post('/auth/register')
        .send({ username, password: PASSWORD });
    await register('Bob').expect(409);
    const free = await chat.t.http().get('/auth/free/bob').expect(200);
    expect(free.body.free).toBe(false);
    expect(free.body.ideas).toHaveLength(3);
    await register('bobby').expect(201);
  });

  it('a deletion that fails can be tried again', async () => {
    jest
      .spyOn(chat.t.app.get(LaterService), 'forgetPerson')
      .mockRejectedValueOnce(new Error('the database is away'));
    const remove = async (token: string) =>
      as({ ...chat.bob, token }, 'post', '/users/me/delete', {
        password: PASSWORD,
      });
    expect((await remove(chat.bob.token)).status).toBe(500);
    const { body } = await chat.t
      .http()
      .post('/auth/login')
      .send({ username: 'bob', password: PASSWORD })
      .expect(200);
    expect((await remove(body.access_token)).status).toBe(204);
  });

  it('a group keeps an owner who leaves at the moment they become one', async () => {
    await makeRoom('general', [chat.bob]);
    const members = chat.t.app.get<Model<Member>>(getModelToken(Member.name));
    const service = chat.t.app.get(MembersService);
    const need = service.need.bind(service);
    jest.spyOn(service, 'need').mockImplementationOnce(async (...args) => {
      const member = await need(...args);
      await as(chat.ann, 'post', '/rooms/general/owner', {
        username: 'bob',
      }).expect(204);
      return member;
    });
    await as(chat.bob, 'post', '/rooms/general/leave').expect(400);
    expect(
      await members.countDocuments({ room: 'general', role: 'owner' }),
    ).toBe(1);
  });

  it('a call does not give away someone who hides being online', async () => {
    const room = async (a: typeof chat.ann, username: string) =>
      (await as(a, 'post', '/direct', { username })).body.name as string;
    const first = await room(chat.ann, 'bob');
    const second = await room(chat.cat, 'bob');
    await as(chat.bob, 'patch', '/users/me/privacy', {
      showOnline: false,
    }).expect(200);
    const [ann, bob, cat] = await Promise.all(
      [chat.ann, chat.bob, chat.cat].map(({ token }) => chat.t.connect(token)),
    );
    const { id } = await ask(ann, 'call:start', { room: first, video: false });
    await ask(bob, 'call:answer', { id });
    chat.t.app.get(CallsService).ringMs = 200;
    const over = next(cat, 'call:ended');
    // It rings as if nobody were there.
    expect(
      await ask(cat, 'call:start', { room: second, video: false }),
    ).toMatchObject({ ok: true, online: null });
    expect(await over).toMatchObject({ result: 'missed' });
    // The real call goes on.
    expect(await ask(bob, 'call:resume', { id })).toMatchObject({ ok: true });
  });

  it('counts what someone adds in a day, also together with their network', async () => {
    const usage = chat.t.app.get(UsageService);
    const { person, network } = DAILY.text;
    expect(await usage.add('ann', 'text', person - 5000)).toBe(true);
    await makeRoom('general');
    await send({ room: 'general', content: 'x' }).expect(201);
    const { body } = await send({
      room: 'general',
      content: 'x'.repeat(1900),
    }).expect(403);
    expect(body.message).toMatch(/too many messages today/);
    // All three accounts were made in the same network.
    expect(await usage.add('bob', 'text', person)).toBe(true);
    expect(await usage.add('cat', 'text', person)).toBe(true);
    expect(network).toBe(3 * person);
    await chat.t.register('dan');
    expect(await usage.add('dan', 'text', 10_000)).toBe(false);
  });

  it('ends a page early when its messages are very long', async () => {
    await makeRoom('general');
    const list = Array.from({ length: 50 }, () => 'long '.repeat(23) + 'one');
    for (let i = 0; i < 10; i++) {
      await send({ room: 'general', content: `${i}`, listItems: list }).expect(
        201,
      );
    }
    const messages = chat.t.app.get<Model<unknown>>(getModelToken('Message'));
    const docs = await messages
      .find({ list: { $exists: true } })
      .lean<Record<string, unknown>[]>();
    await messages.insertMany(
      Array.from({ length: 40 }, () => {
        const { _id, ...rest } = docs[0];
        return _id ? rest : {};
      }),
    );
    const { body } = await get('/chat/general').expect(200);
    expect(body.hasMore).toBe(true);
    expect(body.messages.length).toBeLessThan(50);
    expect(JSON.stringify(body).length).toBeLessThan(900_000);
    // The rest is on the next page, without a gap.
    const before = body.messages[0]._id as string;
    const older = (await get(`/chat/general?before=${before}`)).body;
    expect(older.messages.length + body.messages.length).toBe(50);
  }, 30_000);
});

it('nobody can open endless connections without signing in', async () => {
  const t = await startApp({ TRUST_PROXY: '1' });
  try {
    const open = (address: string) =>
      t
        .http()
        .get('/socket.io/?EIO=4&transport=polling')
        .set('X-Forwarded-For', address)
        .then(({ status }) => status);
    const all: number[] = [];
    for (let i = 0; i < 31; i++) {
      const some = Array.from({ length: 20 }, () => open('203.0.113.7'));
      all.push(...(await Promise.all(some)));
    }
    expect(all.filter((status) => status === 200)).toHaveLength(600);
    expect(await open('203.0.113.8')).toBe(200);
  } finally {
    await t.stop();
  }
});

describe('new accounts', () => {
  it('are limited per network and day, and a taken name does not count', async () => {
    const t = await startApp({ AUTH_ATTEMPTS: '3', TRUST_PROXY: '1' });
    try {
      const register = (username: string, address: string) =>
        t
          .http()
          .post('/auth/register')
          .set('X-Forwarded-For', address)
          .send({ username, password: PASSWORD });
      await register('one', '2001:db8:1:1::1').expect(201);
      await register('one', '2001:db8:1:1::2').expect(409);
      await register('two', '2001:db8:1:1:5::3').expect(201);
      await register('three', '2001:db8:1:1::4').expect(429);
      await register('three', '2001:db8:1:2::4').expect(201);
    } finally {
      await t.stop();
    }
  });
});

it.each([
  ['203.0.113.7', '203.0.113.7'],
  ['::ffff:203.0.113.7', '203.0.113.7'],
  ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2'],
  ['2001:0db8:0001::9', '2001:db8:1:0'],
  ['::1', '0:0:0:0'],
  ['fe80::1%en0', 'fe80:0:0:0'],
])('%s belongs to %s', (ip, network) => {
  expect(networkOf({ ip })).toBe(network);
});
