import { getModelToken } from '@nestjs/mongoose';
import { randomBytes, randomUUID } from 'crypto';
import { connect as openSocket, Socket as Line } from 'net';
import { Model } from 'mongoose';
import { AuthService } from '../src/auth/auth.service';
import { SignIn } from '../src/auth/session.schema';
import { Message } from '../src/chat/chat.schemas';
import { Slots } from '../src/common/slots';
import { DirectService } from '../src/direct/direct.service';
import { ImagePart } from '../src/images/image-part.schema';
import { Image } from '../src/images/image.schema';
import {
  ImagesService,
  MAX_BYTES_FIRST_DAY,
} from '../src/images/images.service';
import { ClockService } from '../src/later/clock.service';
import { Later } from '../src/later/later.schema';
import { MAX_CONNECTIONS } from '../src/live/live.service';
import { Ban, Member, Room } from '../src/rooms/rooms.schemas';
import { RoomsService } from '../src/rooms/rooms.service';
import { pace } from '../src/slow-requests';
import { User } from '../src/users/user.schema';
import {
  Account,
  ask,
  bearer,
  collect,
  next,
  PASSWORD,
  PNG,
  startApp,
  useChat,
} from './helpers';

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Things that people, some of them unkind, could do before. */
describe('holes that were closed', () => {
  const { chat, as, get, send, makeRoom, enter } = useChat();
  beforeEach(() => makeRoom('general', [chat.bob, chat.cat]));

  const model = <T>(name: string) =>
    chat.t.app.get<Model<T>>(getModelToken(name));
  const say = async (content: string, who = chat.ann, room = 'general') =>
    (await send({ room, content }, who).expect(201)).body;
  const member = (name: string, body: object, who = chat.ann) =>
    as(who, 'patch', `/rooms/general/members/${name}`, body).expect(200);
  const direct = async (from: Account, to: Account) =>
    (await as(from, 'post', '/direct', { username: to.username })).body
      .name as string;

  it('conversations with strangers do not use up someone’s places in groups', async () => {
    const { username } = chat.cat;
    const inMany = (name: (n: number) => string) =>
      model<Member>(Member.name).insertMany(
        Array.from({ length: 200 }, (_, n) => ({
          room: name(n),
          username,
          role: 'member',
        })),
      );
    await makeRoom('second');
    await inMany((n) => `dm.${n.toString(16).padStart(24, '0')}`);
    await as(chat.cat, 'post', '/rooms/second/join').expect(204);
    await inMany((n) => `group-${n}`);
    await makeRoom('third');
    await as(chat.cat, 'post', '/rooms/third/join').expect(409);
  });

  it('ends requests that never send what they announced', async () => {
    const normal = { ...pace };
    Object.assign(pace, { lookEvery: 200, small: 300 });
    try {
      const { hostname, port } = new URL(chat.t.url);
      const closed = (path: string, type: string) =>
        new Promise<string>((resolve) => {
          let answer = '';
          const socket = openSocket(Number(port), hostname, () =>
            socket.write(
              `POST ${path} HTTP/1.1\r\nHost: x\r\nContent-Type: ${type}\r\nContent-Length: 90000\r\n\r\n{`,
            ),
          );
          socket.on('data', (data) => (answer += String(data)));
          socket.on('error', () => {});
          socket.on('close', () => resolve(answer));
        });
      const [text, file] = await Promise.all([
        closed('/auth/login', 'application/json'),
        closed('/chat/files', 'multipart/form-data; boundary=x'),
      ]);
      expect(text).toBe('');
      // Refused at once, and not kept open afterwards.
      expect(file).toContain(' 401 ');
    } finally {
      Object.assign(pace, normal);
    }
  });

  describe('files', () => {
    const lines: Line[] = [];
    afterEach(() => lines.splice(0).forEach((line) => line.destroy()));

    /** Begins to send a file and never finishes. */
    const begin = (who: Account, path = '/chat/images') => {
      const { hostname, port } = new URL(chat.t.url);
      const line = openSocket(Number(port), hostname);
      line.on('error', () => {});
      lines.push(line);
      line.write(
        `POST ${path} HTTP/1.1\r\nHost: x\r\nAuthorization: ${bearer(who)}\r\n` +
          'Content-Type: multipart/form-data; boundary=x\r\nContent-Length: 2700000\r\n\r\n--x\r\n',
      );
      return line;
    };
    const upload = (who = chat.ann) =>
      chat.t
        .http()
        .post('/chat/images')
        .set('Authorization', bearer(who))
        .attach('image', PNG, 'a.png');

    it('only a few can be on their way per person', async () => {
      const images = chat.t.app.get(ImagesService);
      images.patience = 0;
      const slow = [1, 2, 3].map(() => begin(chat.ann));
      await pause(300);
      await upload().expect(429);
      await upload(chat.bob).expect(201);
      // With some patience it goes through as soon as there is room.
      images.patience = 5000;
      const waiting = upload().expect(201);
      slow.forEach((line) => line.destroy());
      await waiting;
    });

    it('are kept in pieces, and nothing stays of the ones never used', async () => {
      const big = Buffer.concat([PNG, randomBytes(700_000)]);
      const { body } = await chat.t
        .http()
        .post('/chat/images')
        .set('Authorization', bearer(chat.ann))
        .attach('image', big, 'a.png')
        .expect(201);
      const parts = model<ImagePart>(ImagePart.name);
      expect(await parts.countDocuments()).toBe(3);
      const get = (range?: string) => {
        const ask = chat.t.http().get(`/images/${body.id}`);
        return (range ? ask.set('Range', range) : ask)
          .buffer()
          .responseType('blob');
      };
      const all = await get().expect(200);
      expect(big.equals(all.body as Buffer)).toBe(true);
      const some = await get('bytes=262000-530000').expect(206);
      expect(big.subarray(262_000, 530_001).equals(some.body as Buffer)).toBe(
        true,
      );
      const last = await get('bytes=-10').expect(206);
      expect(big.subarray(-10).equals(last.body as Buffer)).toBe(true);

      const images = chat.t.app.get(ImagesService);
      await images.clean();
      expect(await parts.countDocuments()).toBe(3);
      await parts.updateMany({}, { $set: { createdAt: new Date(0) } });
      await images.clean();
      expect(await parts.countDocuments()).toBe(3);
      // As the database does after an hour.
      await model<Image>(Image.name).deleteMany({});
      await images.clean();
      expect(await parts.countDocuments()).toBe(0);
    });

    it('cannot come with an endless number of other fields', async () => {
      for (const path of ['/auth/register', '/chat/images', '/chat/voice']) {
        const many = chat.t
          .http()
          .post(path)
          .set('Authorization', bearer(chat.ann));
        for (let i = 0; i < 20; i++) many.field(`f${i}`, 'x');
        await many.expect(400);
        await chat.t
          .http()
          .post(path)
          .set('Authorization', bearer(chat.ann))
          .field('username', 'x'.repeat(100_000))
          .expect(400);
      }
    });

    it('are not loaded again by a browser that has them', async () => {
      const { body } = await upload().expect(201);
      const path = `/images/${body.id}`;
      const { headers } = await chat.t.http().get(path).expect(200);
      const again = await chat.t
        .http()
        .get(path)
        .set('If-None-Match', headers.etag)
        .expect(304);
      expect(again.text).toBe('');
    });

    it('only so much is in memory at one moment', () => {
      const slots = new Slots(10, 6);
      const first = slots.take('ann', 5)!;
      expect(slots.take('ann', 2)).toBeNull();
      const second = slots.take('bob', 5)!;
      expect(slots.take('cat', 1)).toBeNull();
      first();
      first();
      expect(slots.take('cat', 5)).not.toBeNull();
      expect(slots.take('cat', 1)).toBeNull();
      second();
      expect(slots.take('bob', 5)).not.toBeNull();
    });

    it('a new account may send fewer', async () => {
      await upload().expect(201);
      await model<Image>(Image.name).updateMany(
        {},
        { $set: { size: MAX_BYTES_FIRST_DAY } },
      );
      await upload().expect(403);
      await model<User>(User.name).collection.updateMany(
        {},
        { $set: { createdAt: new Date(Date.now() - 2 * 24 * 3600_000) } },
      );
      await upload().expect(201);
    });
  });

  it('whoever is out of a group learns nothing about it from their own notes', async () => {
    const { _id } = await say('Keep this', chat.bob);
    await as(chat.bob, 'put', `/saved/${_id}`).expect(204);
    await as(chat.bob, 'post', '/later', {
      room: 'general',
      content: 'Tomorrow',
      sendAt: new Date(Date.now() + 3600_000).toISOString(),
    }).expect(201);
    await as(chat.ann, 'delete', '/rooms/general/members/bob?ban=true').expect(
      204,
    );
    await as(chat.ann, 'patch', '/rooms/general', { title: 'New secret' });
    const [later] = (await get('/later', chat.bob)).body;
    expect(later).toMatchObject({ content: 'Tomorrow' });
    expect(JSON.stringify(later)).not.toMatch(/secret/);
    expect((await get('/saved/ids', chat.bob)).body).toEqual([]);
  });

  it('a mute lasts after leaving and coming back, or being removed', async () => {
    await member('bob', { muteMinutes: 10 });
    await as(chat.bob, 'post', '/rooms/general/leave').expect(204);
    await as(chat.bob, 'post', '/rooms/general/join').expect(204);
    await send({ room: 'general', content: 'free?' }, chat.bob).expect(403);
    await as(chat.ann, 'delete', '/rooms/general/members/bob').expect(204);
    const { joined } = await enter(chat.bob);
    expect(joined.ok).toBe(true);
    await send({ room: 'general', content: 'free?' }, chat.bob).expect(403);

    await member('bob', { muteMinutes: 0 });
    await as(chat.bob, 'post', '/rooms/general/leave').expect(204);
    await as(chat.bob, 'post', '/rooms/general/join').expect(204);
    await say('free!', chat.bob);
  });

  it('a problem with the database does not end anyone’s sign-in', async () => {
    const signIns = model<SignIn>(SignIn.name);
    const broken = jest.spyOn(signIns, 'findOne').mockImplementation(() => {
      throw new Error('the database is away');
    });
    await get('/rooms').expect(500);
    await expect(chat.t.connect(chat.ann.token)).rejects.toThrow('unavailable');
    broken.mockRestore();
    await get('/rooms').expect(200);
    await expect(
      chat.t.app.get(AuthService).verify('nonsense'),
    ).rejects.toThrow('Please sign in again');
  });

  it('one person can only have so many connections', async () => {
    const sockets = await Promise.all(
      Array.from({ length: MAX_CONNECTIONS }, () =>
        chat.t.connect(chat.ann.token),
      ),
    );
    await expect(chat.t.connect(chat.ann.token)).rejects.toThrow('too many');
    await chat.t.connect(chat.bob.token);
    sockets[0].disconnect();
    await pause(100);
    await chat.t.connect(chat.ann.token);
  });

  it('nothing can be set to null', async () => {
    const no = [
      ['patch', '/rooms/general', { description: null }],
      ['patch', '/rooms/general', { icon: null }],
      ['post', '/rooms', { title: 'other', visibility: null }],
      ['post', '/rooms', { title: 'other', capacity: null }],
      ['patch', '/users/me', { name: null }],
      ['patch', '/rooms/general/me', { top: null }],
      ['post', '/chat/send', { room: 'general', content: 'x', clientId: null }],
    ] as const;
    for (const [method, path, body] of no) {
      await as(chat.ann, method, path, body).expect(400);
    }
  });

  it('strange characters in a search or a message are harmless', async () => {
    for (const path of [
      '/discover?q=%00',
      '/users?q=a%00',
      '/search?q=a%00b',
      '/rooms/general/search?q=a%00b',
    ]) {
      await get(path).expect(200);
    }
    for (const content of ['\u200b\u200b', '\u3164', '\u2800 \u2060']) {
      await send({ room: 'general', content }).expect(400);
    }
    await as(chat.ann, 'post', '/later', {
      room: 'general',
      content: '\u200b',
      sendAt: new Date(Date.now() + 60_000).toISOString(),
    }).expect(400);
    // An emoji made of several has one inside, and a flag has nothing else.
    expect((await say('👨‍👩‍👧 🏳️‍🌈')).content).toBe('👨‍👩‍👧 🏳️‍🌈');
  });

  describe('in a conversation', () => {
    const isBob = (event: { username: string; room: string }) =>
      event.username === 'bob' && event.room !== 'general';

    it('nobody can watch someone who does not know about it', async () => {
      const bob = await chat.t.connect(chat.bob.token);
      const room = await direct(chat.ann, chat.bob);
      const ann = await enter(chat.ann, room);
      expect(ann.joined.online).toEqual([]);
      const seen = collect(ann.socket, 'online');
      bob.disconnect();
      const back = await chat.t.connect(chat.bob.token);
      await pause(200);
      expect(seen.filter((event) => event.room === room)).toEqual([]);

      // From the first message on, both know about each other.
      const here = next(ann.socket, 'online', isBob);
      await say('hello', chat.ann, room);
      expect(await here).toMatchObject({ online: true });
      const gone = next(ann.socket, 'online', isBob);
      back.disconnect();
      expect(await gone).toMatchObject({ online: false });
    });

    it('a blocked person sees and does nothing more', async () => {
      const room = await direct(chat.ann, chat.bob);
      const message = await say('hello', chat.ann, room);
      const ann = await enter(chat.ann, room);
      const bob = await enter(chat.bob, room);
      expect(ann.joined.online).toHaveLength(1);
      expect(bob.joined.online.sort()).toEqual(['ann', 'bob']);

      const hidden = next(ann.socket, 'online', isBob);
      await as(chat.bob, 'put', '/users/me/blocked/ann').expect(204);
      expect(await hidden).toMatchObject({ online: false });
      const again = await enter(chat.ann, room);
      expect(again.joined.online).toEqual([]);

      const typing = collect(bob.socket, 'typing');
      const pin = `/chat/messages/${message._id}/pin`;
      expect(
        await ask(ann.socket, 'typing', { room, typing: true }),
      ).toMatchObject({ ok: false, status: 403 });
      await as(chat.ann, 'put', pin, { pinned: true }).expect(403);
      await pause(100);
      expect(typing).toEqual([]);

      const shown = next(ann.socket, 'online', isBob);
      await as(chat.bob, 'delete', '/users/me/blocked/ann').expect(204);
      expect(await shown).toMatchObject({ online: true });
      await as(chat.ann, 'put', pin, { pinned: true }).expect(200);
    });
  });

  it('a muted person is not shown as typing', async () => {
    const ann = await enter(chat.ann);
    const bob = await enter(chat.bob);
    await member('bob', { muteMinutes: 10 });
    const typing = collect(ann.socket, 'typing');
    await ask(bob.socket, 'typing', { room: 'general', typing: true });
    await pause(100);
    expect(typing).toEqual([]);
  });

  it('whoever opens a room on a slow server is online in it', async () => {
    const direct = chat.t.app.get(DirectService);
    const quietAmong = direct.quietAmong.bind(direct);
    const slow = jest
      .spyOn(direct, 'quietAmong')
      .mockImplementation(async (...args) => {
        await pause(300);
        return quietAmong(...args);
      });
    const bob = await enter(chat.bob);
    slow.mockRestore();
    expect(bob.joined.online).toEqual(['bob']);
  });

  it('a room can be opened without joining it', async () => {
    const dan = await chat.t.register('dan');
    const socket = await chat.t.connect(dan.token);
    const open = { room: 'general', join: false };
    expect(await ask(socket, 'join', open)).toEqual({
      ok: false,
      status: 403,
      error: 'Join the group first',
    });
    expect((await get('/rooms', dan)).body).toEqual([]);
    await as(dan, 'post', '/rooms/general/join').expect(204);
    expect(await ask(socket, 'join', open)).toMatchObject({ ok: true });
  });

  it('people with much to send later do not hold up the others', async () => {
    const later = model<Later>(Later.name);
    const crowd = await Promise.all(
      ['dan', 'eve', 'fay'].map((name) => chat.t.register(name)),
    );
    for (const { token, username } of crowd) {
      await as(
        { token, username, code: '' },
        'post',
        '/rooms/general/join',
      ).expect(204);
    }
    const past = (seconds: number) => new Date(Date.now() - seconds * 1000);
    await later.insertMany(
      crowd.flatMap(({ username }) =>
        Array.from({ length: 50 }, (_, i) => ({
          username,
          room: 'general',
          content: `${username} ${i}`,
          sendAt: past(60),
          clientId: randomUUID(),
        })),
      ),
    );
    await later.create({
      username: 'bob',
      room: 'general',
      content: 'only one',
      sendAt: past(1),
      clientId: randomUUID(),
    });
    const clock = chat.t.app.get(ClockService);
    await clock.tick();
    await clock.tick();
    const messages = model<Message>(Message.name);
    expect(await messages.countDocuments({ content: 'only one' })).toBe(1);
    expect(await messages.countDocuments({ sender: 'dan' })).toBe(10);
    expect(await later.countDocuments({ username: 'dan' })).toBe(40);
  });

  it('deleting a room is finished after a restart, and hides it until then', async () => {
    await say('secret');
    await model<Room>(Room.name).updateOne(
      { name: 'general' },
      { $set: { closing: true } },
    );
    await model<Member>(Member.name).deleteMany({ room: 'general' });
    await get('/chat/general').expect(404);
    await as(chat.bob, 'post', '/rooms/general/join').expect(404);
    const other = await as(chat.bob, 'post', '/rooms', { title: 'general' });
    expect(other.body.name).not.toBe('general');
    await as(chat.bob, 'delete', `/rooms/${other.body.name}`).expect(204);
    expect((await get('/discover')).body).toEqual([]);

    await chat.t.app.get(RoomsService).onApplicationBootstrap();
    await as(chat.bob, 'post', '/rooms', { title: 'general' }).expect(201);
    expect((await get('/chat/general', chat.bob)).body.messages).toEqual([]);
  });

  describe('invitations', () => {
    const invite = (who: Account, username: string, room = 'general') =>
      as(who, 'post', `/rooms/${room}/invitations`, { username }).expect(204);

    it('of someone who may not invite any more stop working', async () => {
      const [dan, eve] = await Promise.all(
        ['dan', 'eve'].map((name) => chat.t.register(name)),
      );
      await member('bob', { role: 'admin' });
      await invite(chat.cat, 'eve');
      await as(chat.ann, 'patch', '/rooms/general', {
        visibility: 'private',
      }).expect(200);
      // Members could invite while the room was public.
      await as(eve, 'post', '/rooms/general/join').expect(404);

      await invite(chat.bob, 'dan');
      const { code } = (await get('/rooms/general/invite', chat.bob)).body;
      await get(`/invites/${code}`, dan).expect(200);
      await as(chat.ann, 'delete', '/rooms/general/members/bob?ban=true');
      expect(await model<Ban>(Ban.name).countDocuments()).toBe(1);
      await as(dan, 'post', '/rooms/general/join').expect(404);
      await get(`/invites/${code}`, dan).expect(404);
      const renewed = (await get('/rooms/general/invite')).body.code;
      expect(renewed).not.toBe(code);
      await as(dan, 'post', `/invites/${renewed}`).expect(200);
    });

    it('of an ordinary admin keep working when someone else goes', async () => {
      const dan = await chat.t.register('dan');
      await invite(chat.ann, 'dan');
      const { code } = (await get('/rooms/general/invite')).body;
      await as(chat.ann, 'delete', '/rooms/general/members/cat').expect(204);
      await get(`/invites/${code}`, dan).expect(200);
      expect((await get('/notifications', dan)).body.items).toHaveLength(1);
    });
  });

  it('an edited message is not readable in its old form anywhere', async () => {
    const message = await say('@bob the code is 1234');
    await say('and @bob too');
    const edit = (content: string) =>
      as(chat.ann, 'patch', `/chat/messages/${message._id}`, {
        content,
      }).expect(200);
    const texts = async () =>
      (await get('/notifications', chat.bob)).body.items.map(
        (item: { text: string }) => item.text,
      );
    await edit('@bob never mind');
    expect(await texts()).toEqual(['and @bob too', '@bob never mind']);
    await edit('never mind');
    expect(await texts()).toEqual(['and @bob too']);
  });

  it('reports cannot be used to bury real ones', async () => {
    const ids: string[] = [];
    for (const who of [chat.ann, chat.cat]) {
      for (let i = 0; i < 6; i++) ids.push((await say(`${i}`, who))._id);
    }
    const answers: number[] = [];
    for (const id of ids) {
      const { status } = await as(
        chat.bob,
        'post',
        `/chat/messages/${id}/report`,
        {},
      );
      answers.push(status);
    }
    expect(answers.filter((status) => status === 204)).toHaveLength(10);
    expect(answers.at(-1)).toBe(429);
  });

  it('two hand-overs at the same moment leave one owner', async () => {
    await member('bob', { role: 'admin' });
    await member('cat', { role: 'admin' });
    const answers = await Promise.all(
      ['bob', 'cat'].map((username) =>
        as(chat.ann, 'post', '/rooms/general/owner', { username }),
      ),
    );
    expect(answers.filter(({ status }) => status === 204)).toHaveLength(1);
    const owners = await model<Member>(Member.name).countDocuments({
      room: 'general',
      role: 'owner',
    });
    expect(owners).toBe(1);
  });
});

describe('a nearly full database', () => {
  it('refuses files, and says so', async () => {
    const t = await startApp({ STORAGE_MB: '1' });
    try {
      const res = await t
        .http()
        .post('/auth/register')
        .send({ username: 'ann', password: PASSWORD });
      // Even an empty database with all its indexes needs most of one megabyte.
      const token = res.body.access_token as string;
      const answers = res.status === 507 ? [res] : [];
      for (let i = 0; token && i < 6; i++) {
        answers.push(
          await t
            .http()
            .post('/chat/images')
            .set('Authorization', `Bearer ${token}`)
            .attach(
              'image',
              Buffer.concat([PNG, Buffer.alloc(300_000)]),
              'a.png',
            ),
        );
      }
      const last = answers.at(-1)!;
      expect(last.status).toBe(507);
      expect(last.body.message).toMatch(/no space left|full/);
    } finally {
      await t.stop();
      delete process.env.STORAGE_MB;
    }
  });
});
