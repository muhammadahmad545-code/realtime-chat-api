import { getModelToken } from '@nestjs/mongoose';
import { randomUUID } from 'crypto';
import { Model } from 'mongoose';
import { Image } from '../src/images/image.schema';
import { MAX_DOCUMENT_BYTES } from '../src/images/images.service';
import { ClockService } from '../src/later/clock.service';
import { Member, Room } from '../src/rooms/rooms.schemas';
import { bearer, collect, next, PNG, useChat } from './helpers';

const PDF = Buffer.from('%PDF-1.4\n%\xe2\xe3\n1 0 obj', 'latin1');
const EXE = Buffer.from('MZ\x90\x00\x03\x00\x00\x00', 'latin1');

describe('groups, documents, stickers and usernames', () => {
  const { chat, as, get, send, enter, makeRoom } = useChat();

  const model = <T>(name: string) =>
    chat.t.app.get<Model<T>>(getModelToken(name));
  const put = (
    path: string,
    field: string,
    data: Buffer,
    name: string,
    who = chat.ann,
    method: 'post' | 'put' = 'post',
  ) =>
    chat.t
      .http()
      [method](path)
      .set('Authorization', bearer(who))
      .attach(field, data, name);
  const upload = (name: string, data = PDF, who = chat.ann) =>
    put('/chat/files', 'file', data, name, who);
  const count = () => model<Image>(Image.name).countDocuments();

  describe('names', () => {
    const create = async (body: object, who = chat.ann) =>
      (await as(who, 'post', '/rooms', body).expect(201)).body;

    it('can be anything, and the address is made from them', async () => {
      const cafe = await create({ title: '  Café   & Tea!  ' });
      expect(cafe).toMatchObject({ title: 'Café & Tea!', name: 'cafe-tea' });
      const urdu = await create({ title: 'دوستوں کی محفل' });
      expect(urdu.title).toBe('دوستوں کی محفل');
      expect(urdu.name).toMatch(/^group-[a-z0-9]{6}$/);
      const long = await create({ title: 'a'.repeat(50) });
      expect(long.name.length).toBeLessThanOrEqual(30);
    });

    it('of a private group cannot be found out by trying', async () => {
      const hidden = await create({ title: 'Plan B', visibility: 'private' });
      expect(hidden.name).toMatch(/^plan-b-[a-z0-9]{6}$/);
      const other = await create({ title: 'Plan B' }, chat.bob);
      expect(other.name).toBe('plan-b');
    });

    it('can be changed by admins, live, and are in lists and notices', async () => {
      await makeRoom('general', [chat.bob]);
      const { socket } = await enter(chat.bob);
      const told = next(socket, 'room:update');
      await as(chat.bob, 'patch', '/rooms/general', { title: 'Mine' }).expect(
        403,
      );
      await as(chat.ann, 'patch', '/rooms/general', { title: '' }).expect(400);
      await as(chat.ann, 'patch', '/rooms/general', { title: 'Family' }).expect(
        200,
      );
      expect(await told).toMatchObject({ name: 'general', title: 'Family' });
      expect((await get('/rooms', chat.bob)).body[0].title).toBe('Family');
      expect((await get('/discover?q=fami', chat.cat)).body[0].title).toBe(
        'Family',
      );
      await as(chat.ann, 'post', '/rooms/general/invitations', {
        username: 'cat',
      }).expect(204);
      const { items } = (await get('/notifications', chat.cat)).body;
      expect(items[0]).toMatchObject({ room: 'general', title: 'Family' });
    });

    it('of old groups are their address', async () => {
      await makeRoom('general');
      await model<Room>(Room.name).updateMany({}, { $unset: { title: 1 } });
      expect((await get('/rooms')).body[0].title).toBe('general');
    });
  });

  it('a group can have a picture', async () => {
    await makeRoom('general', [chat.bob]);
    const path = '/rooms/general/picture';
    await put(path, 'image', PNG, 'a.png', chat.bob, 'put').expect(403);
    await put(path, 'image', PDF, 'a.png', chat.ann, 'put').expect(400);
    const first = await put(path, 'image', PNG, 'a.png', chat.ann, 'put');
    expect(first.status).toBe(200);
    await chat.t.http().get(`/images/${first.body.picture}`).expect(200);
    const second = await put(path, 'image', PNG, 'a.png', chat.ann, 'put');
    await chat.t.http().get(`/images/${first.body.picture}`).expect(404);
    expect((await get('/rooms', chat.bob)).body[0].picture).toBe(
      second.body.picture,
    );
    await as(chat.ann, 'delete', path).expect(200);
    expect(await count()).toBe(0);
    await put(path, 'image', PNG, 'a.png', chat.ann, 'put').expect(200);
    await as(chat.ann, 'delete', '/rooms/general').expect(204);
    expect(await count()).toBe(0);
  });

  it('favourites are only yours', async () => {
    await makeRoom('general', [chat.bob]);
    await as(chat.bob, 'patch', '/rooms/general/me', {
      favourite: true,
    }).expect(204);
    expect((await get('/rooms', chat.bob)).body[0].favourite).toBe(true);
    expect((await get('/rooms')).body[0].favourite).toBe(false);
    await as(chat.bob, 'patch', '/rooms/general/me', { favourite: false });
    expect((await get('/rooms', chat.bob)).body[0].favourite).toBe(false);
  });

  it('a mute can end by itself, back to what was chosen before', async () => {
    await makeRoom('general', [chat.bob]);
    const change = (body: object) =>
      as(chat.bob, 'patch', '/rooms/general/me', body);
    const mine = async () => (await get('/rooms', chat.bob)).body[0];
    await change({ notify: 'mentions', quietMinutes: 60 }).expect(400);
    await change({ quietMinutes: 60 }).expect(400);
    await change({ notify: 'mentions' }).expect(204);
    await change({ notify: 'off', quietMinutes: 60 }).expect(204);
    await change({ notify: 'off', quietMinutes: 480 }).expect(204);
    expect(await mine()).toMatchObject({
      notify: 'off',
      quietUntil: expect.any(String),
    });
    const { socket } = await enter(chat.bob);
    await model<Member>(Member.name).updateMany(
      { quietUntil: { $exists: true } },
      { $set: { quietUntil: new Date(Date.now() - 1000) } },
    );
    const told = next(socket, 'rooms');
    await chat.t.app.get(ClockService).tick();
    await told;
    expect(await mine()).toMatchObject({
      notify: 'mentions',
      quietUntil: null,
    });
    // Without an end it stays.
    await change({ notify: 'off' }).expect(204);
    expect(await mine()).toMatchObject({ notify: 'off', quietUntil: null });
    // Ending a mute oneself also brings back what counted before.
    await change({ unmute: false }).expect(400);
    await change({ notify: 'mentions' }).expect(204);
    for (const quietMinutes of [60, undefined]) {
      await change({ notify: 'off', quietMinutes }).expect(204);
      await change({ unmute: true }).expect(204);
      expect(await mine()).toMatchObject({
        notify: 'mentions',
        quietUntil: null,
      });
    }
  });

  it('a profile shows the groups you are both in, and no others', async () => {
    await makeRoom('general', [chat.bob]);
    await makeRoom('hidden', [], { visibility: 'private' });
    await as(chat.bob, 'post', '/direct', { username: 'ann' });
    const groups = async (name: string, who = chat.bob) =>
      (await get(`/users/${name}`, who)).body.groups.map((g: any) => g.name);
    expect(await groups('ann')).toEqual(['general']);
    expect(await groups('ann', chat.cat)).toEqual([]);
    expect(await groups('ann', chat.ann)).toEqual([]);
  });

  describe('documents', () => {
    beforeEach(() => makeRoom('general', [chat.bob]));
    const share = async (name = 'Plan.pdf', content?: string) => {
      const { body } = await upload(name).expect(201);
      const sent = await send({ room: 'general', fileId: body.id, content });
      expect(sent.status).toBe(201);
      return sent.body;
    };

    it('are sent with their real name and size, and can only be saved', async () => {
      const message = await share('منصوبہ 2026.PDF', 'My CV');
      expect(message.file).toEqual({
        id: expect.any(String),
        name: 'منصوبہ 2026.pdf',
        size: PDF.length,
      });
      const { headers, body } = await chat.t
        .http()
        .get(`/images/${message.file.id}`)
        .expect(200);
      expect(headers['content-type']).toBe('application/octet-stream');
      expect(headers['content-disposition']).toContain('attachment');
      expect(headers['content-disposition']).toContain(
        "filename*=UTF-8''%D9%85%D9%86%D8%B5%D9%88%D8%A8%DB%81%202026.pdf",
      );
      expect(headers['x-content-type-options']).toBe('nosniff');
      expect(headers['content-security-policy']).toContain('sandbox');
      expect(Buffer.compare(body, PDF)).toBe(0);
    });

    it.each([
      ['a program', 'setup.exe', EXE],
      ['a program called PDF', 'setup.pdf', EXE],
      ['a web page', 'page.html', Buffer.from('<script>1</script>')],
      ['a drawing with scripts', 'a.svg', Buffer.from('<svg/>')],
      ['a script', 'run.sh', Buffer.from('rm -rf')],
      ['no ending', 'readme', Buffer.from('x')],
      ['an ending every object has', 'a.constructor', Buffer.from('x')],
      ['a program called text', 'a.txt', EXE],
      ['an empty file', 'a.txt', Buffer.alloc(0)],
    ])('cannot be %s', async (_, name, data) => {
      await upload(name, data).expect(400);
      expect(await count()).toBe(0);
    });

    it('get a name that is safe to save', async () => {
      const name = async (sent: string, data = PDF) =>
        (await upload(sent, data).expect(201)).body.name;
      expect(await name('..pdf.pdf')).toBe('pdf.pdf');
      expect(await name('a<b>:c?.pdf')).toBe('a-b-c-.pdf');
      expect(await name('inv\u202Efdp.txt', Buffer.from('x'))).toBe(
        'invfdp.txt',
      );
      expect(await name(`${'x'.repeat(200)}.pdf`)).toHaveLength(104);
    });

    it('cannot be too big, taken, used twice, or sent as something else', async () => {
      await upload(
        'a.pdf',
        Buffer.alloc(MAX_DOCUMENT_BYTES + 1, '%PDF-'),
      ).expect(413);
      const { id } = (await upload('a.pdf').expect(201)).body;
      const say = (body: object, who = chat.ann) =>
        send({ room: 'general', ...body }, who);
      await say({ fileId: id }, chat.bob).expect(400);
      await say({ imageId: id }).expect(400);
      await say({ voiceId: id, voiceSeconds: 2 }).expect(400);
      await say({ fileId: id, sticker: 'love' }).expect(400);
      await say({ fileId: id }).expect(201);
      await say({ fileId: id }).expect(400);
      await say({ fileId: randomUUID() }).expect(400);
      const picture = await put('/chat/images', 'image', PNG, 'a.png');
      await say({ fileId: picture.body.id }).expect(400);
    });

    it('are found, listed, answered, edited, forwarded and deleted', async () => {
      await makeRoom('other');
      const message = await share('Budget.pdf');
      const found = await get('/search?q=budg', chat.bob);
      expect(found.body[0].message._id).toBe(message._id);
      const shared = await get('/rooms/general/shared?kind=files', chat.bob);
      expect(shared.body.messages ?? shared.body).toHaveLength(1);

      const reply = await send({
        room: 'general',
        content: 'Thanks',
        replyTo: message._id,
      });
      expect(reply.body.replyTo).toMatchObject({ file: 'Budget.pdf' });

      const path = `/chat/messages/${message._id}`;
      await as(chat.ann, 'patch', path, { content: 'Final' }).expect(200);
      await as(chat.ann, 'patch', path, { content: '' }).expect(200);

      const copy = await as(chat.ann, 'post', `${path}/forward`, {
        room: 'other',
        clientId: randomUUID(),
      });
      expect(copy.body.file.name).toBe('Budget.pdf');
      expect(copy.body.file.id).not.toBe(message.file.id);
      const gone = await as(chat.ann, 'delete', path).expect(200);
      expect(gone.body.file ?? null).toBeNull();
      await chat.t.http().get(`/images/${message.file.id}`).expect(404);
      await chat.t.http().get(`/images/${copy.body.file.id}`).expect(200);
    });
  });

  describe('stickers', () => {
    beforeEach(() => makeRoom('general', [chat.bob]));
    const make = async (who = chat.ann) =>
      (await put('/stickers', 'image', PNG, 'a.png', who).expect(201)).body
        .id as string;
    const say = (sticker: string, who = chat.ann, more = {}) =>
      send({ room: 'general', sticker, ...more }, who);

    it('from the pack can be sent by everyone', async () => {
      const { body } = await say('love', chat.bob).expect(201);
      expect(body).toMatchObject({ sticker: 'love', content: '' });
      await say('nothing-like-this').expect(400);
      await say('').expect(400);
      await say('love', chat.ann, { content: 'x' }).expect(400);
      await as(chat.bob, 'patch', `/chat/messages/${body._id}`, {
        content: 'x',
      }).expect(400);
    });

    it('can be made, kept by others, and live as long as someone needs them', async () => {
      const id = await make();
      expect((await get('/stickers')).body).toEqual([id]);
      await say(id, chat.bob).expect(400);
      const { body } = await say(id).expect(201);
      const keep = (who = chat.bob) =>
        as(who, 'post', `/stickers/from/${body._id}`);
      // Cat is not in the group.
      expect((await keep(chat.cat)).status).toBeGreaterThanOrEqual(403);
      await keep().expect(204);
      await keep().expect(204);
      expect((await get('/stickers', chat.bob)).body).toEqual([id]);
      await say(id, chat.bob).expect(201);

      const there = (status: number) =>
        chat.t.http().get(`/images/${id}`).expect(status);
      await as(chat.ann, 'delete', `/stickers/${id}`).expect(204);
      await as(chat.ann, 'delete', `/chat/messages/${body._id}`).expect(200);
      await there(200);
      await as(chat.bob, 'delete', `/stickers/${id}`).expect(204);
      await there(200);
      await as(chat.ann, 'delete', '/rooms/general').expect(204);
      await there(404);
    });

    it('are the only thing that can be removed as a sticker', async () => {
      const { body } = await put(
        '/users/me/avatar',
        'image',
        PNG,
        'a.png',
        chat.ann,
        'put',
      ).expect(200);
      const hers = await make();
      for (const id of [body.avatar as string, hers]) {
        await as(chat.bob, 'delete', `/stickers/${id}`).expect(204);
        await chat.t.http().get(`/images/${id}`).expect(200);
      }
      expect((await get('/stickers')).body).toEqual([hers]);
    });

    it('are limited, small and real', async () => {
      await put('/stickers', 'image', PDF, 'a.png').expect(400);
      await put(
        '/stickers',
        'image',
        Buffer.concat([PNG, Buffer.alloc(500_000)]),
        'a.png',
      ).expect(400);
      expect(await count()).toBe(0);
      await as(chat.ann, 'delete', '/stickers/love').expect(400);
    });

    it('go with the account, unless someone else has them', async () => {
      const [mine, shared] = [await make(chat.bob), await make(chat.bob)];
      const { body } = await say(shared, chat.bob).expect(201);
      await as(chat.ann, 'post', `/stickers/from/${body._id}`).expect(204);
      await as(chat.bob, 'post', '/users/me/delete', {
        password: 'correct horse',
      }).expect(204);
      await chat.t.http().get(`/images/${mine}`).expect(404);
      await chat.t.http().get(`/images/${shared}`).expect(200);
    });
  });

  describe('usernames', () => {
    const free = async (name: string) =>
      (await chat.t.http().get(`/auth/free/${encodeURIComponent(name)}`)).body;

    it('say whether they are free, whatever the capitals', async () => {
      expect(await free('dan')).toEqual({ free: true, ideas: [] });
      const taken = await free('ANN');
      expect(taken.free).toBe(false);
      expect(taken.ideas.length).toBeGreaterThan(0);
      for (const idea of taken.ideas) {
        expect(await free(idea)).toMatchObject({ free: true });
        await chat.t.register(idea);
      }
      // Nobody can pose as the people behind the app.
      for (const username of ['Everyone', 'ADMIN', 'support']) {
        expect(await free(username)).toEqual({ free: false, ideas: [] });
        await chat.t
          .http()
          .post('/auth/register')
          .send({ username, password: 'correct horse' })
          .expect(409);
      }
      await chat.t.http().get('/auth/free/a').expect(400);
      await chat.t.http().get('/auth/free/a%20b%20c').expect(400);
    });

    it('are given to one person when two ask at the same moment', async () => {
      const ask = (username: string) =>
        chat.t
          .http()
          .post('/auth/register')
          .send({ username, password: 'correct horse' });
      const all = await Promise.all(['Zed', 'zed', 'ZED'].map(ask));
      expect(all.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    });
  });

  it('a whole username finds that person first, among many like it', async () => {
    const names = Array.from({ length: 12 }, (_, i) => `aa-zoe-${i}`);
    await Promise.all([...names, 'zoe'].map((name) => chat.t.register(name)));
    const { body } = await get('/users?q=@ZOE');
    expect(body).toHaveLength(10);
    expect(body[0].username).toBe('zoe');
  });

  it('nothing of this reaches people outside the group', async () => {
    await makeRoom('general', [chat.bob]);
    const socket = await chat.t.connect(chat.cat.token);
    const got = ['message', 'room', 'room:update', 'stickers'].map((event) =>
      collect(socket, event),
    );
    const { body } = await upload('a.pdf').expect(201);
    await send({ room: 'general', fileId: body.id }).expect(201);
    await as(chat.ann, 'patch', '/rooms/general', { title: 'New' });
    await new Promise((done) => setTimeout(done, 200));
    expect(got.flat()).toEqual([]);
    await get('/rooms/general/shared?kind=files', chat.cat).expect(403);
  });
});
