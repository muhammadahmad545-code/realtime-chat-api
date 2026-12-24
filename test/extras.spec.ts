import { randomUUID } from 'crypto';
import {
  Account,
  ask,
  bearer,
  collect,
  next,
  PASSWORD,
  PNG,
  useChat,
} from './helpers';

/** Starts like a real WebM recording; the server only looks at the beginning. */
const SOUND = Buffer.concat([
  Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
  Buffer.from('0123456789 not really sound'),
]);

describe('voice, polls, forwarding, saved messages and chats on top', () => {
  const { chat, as, get, send, makeRoom, enter } = useChat();
  beforeEach(() => makeRoom('general', [chat.bob]));

  const upload = (
    file: Buffer,
    who = chat.ann,
    kind: 'voice' | 'images' = 'voice',
  ) =>
    chat.t
      .http()
      .post(`/chat/${kind}`)
      .set('Authorization', bearer(who))
      .attach(kind === 'voice' ? 'voice' : 'image', file, 'file');
  const say = async (body: object, who = chat.ann) =>
    (await send({ room: 'general', ...body }, who).expect(201)).body;
  const sayVoice = async (who = chat.ann) =>
    say({ voiceId: (await upload(SOUND, who)).body.id, voiceSeconds: 7 }, who);
  const url = (message: { _id: string }, rest = '') =>
    `/chat/messages/${message._id}${rest}`;

  describe('voice messages', () => {
    it('are sent live, played in parts, and gone when deleted', async () => {
      const { socket } = await enter(chat.bob);
      const arrives = next(socket, 'message');
      const message = await sayVoice();
      expect(message.voice).toEqual({
        id: expect.any(String),
        seconds: 7,
      });
      expect((await arrives).voice).toEqual(message.voice);

      const file = `/images/${message.voice.id}`;
      const all = await chat.t.http().get(file).expect(200);
      expect(all.headers['content-type']).toBe('audio/webm');
      expect(all.headers['accept-ranges']).toBe('bytes');
      const part = await chat.t
        .http()
        .get(file)
        .set('Range', 'bytes=4-7')
        .expect(206);
      expect(part.body.toString()).toBe('0123');
      expect(part.headers['content-range']).toBe(`bytes 4-7/${SOUND.length}`);

      await as(chat.ann, 'patch', url(message), { content: 'x' }).expect(400);
      await as(chat.ann, 'delete', url(message)).expect(200);
      await chat.t.http().get(file).expect(404);
    });

    it('must be sound, your own, used once and on their own', async () => {
      await upload(Buffer.from('<script>alert(1)</script>')).expect(400);
      await upload(PNG).expect(400);
      // Nor can sound pass as a picture, or the other way round.
      await upload(SOUND, chat.ann, 'images').expect(400);
      const { id } = (await upload(SOUND)).body;
      const picture = (await upload(PNG, chat.ann, 'images')).body.id;
      const bad = (body: object, who = chat.ann) =>
        send({ room: 'general', ...body }, who).expect(400);
      await bad({ imageId: id });
      await bad({ voiceId: picture, voiceSeconds: 1 });
      await bad({ voiceId: id });
      await bad({ voiceId: id, voiceSeconds: 301 });
      await bad({ voiceId: id, voiceSeconds: 5, content: 'and text' });
      await bad({ voiceId: id, voiceSeconds: 5 }, chat.bob);
      await say({ voiceId: id, voiceSeconds: 5 });
      await bad({ voiceId: id, voiceSeconds: 5 });
    });

    it('go away with the room', async () => {
      const { voice } = await sayVoice();
      await as(chat.ann, 'delete', '/rooms/general').expect(204);
      await get(`/images/${voice.id}`).expect(404);
    });

    it('are named in notifications and reports', async () => {
      const question = await say({ content: 'when?' }, chat.bob);
      const { id } = (await upload(SOUND)).body;
      await say({ voiceId: id, voiceSeconds: 2, replyTo: question._id });
      expect((await get('/notifications', chat.bob)).body.items[0].text).toBe(
        'Sent a voice message',
      );
      const mine = await sayVoice();
      await as(chat.bob, 'post', url(mine, '/report'), {}).expect(204);
      // Ann runs the room alone, so she sees it although it is about her.
      const reports = (await get('/rooms/general/reports')).body;
      expect(reports[0].text).toBe('A voice message');
    });
  });

  describe('polls', () => {
    const makePoll = (extra = {}, who = chat.ann) =>
      say(
        { content: 'Where?', pollOptions: ['Park', ' Beach '], ...extra },
        who,
      );
    const vote = (who: Account, poll: any, options: number[]) =>
      as(who, 'put', url(poll, '/vote'), { options });
    const users = (poll: any) => poll.options.map((o: any) => o.users);

    it('count one vote per person, which can change, live', async () => {
      const { socket } = await enter(chat.bob);
      const message = await makePoll();
      expect(message.poll).toEqual({
        options: [
          { text: 'Park', users: [] },
          { text: 'Beach', users: [] },
        ],
        multiple: false,
        closed: false,
      });
      const update = next(socket, 'message:update');
      await vote(chat.ann, message, [0]).expect(200);
      expect(users((await update).poll)).toEqual([['ann'], []]);

      // Many clicks at once still leave one vote.
      await Promise.all(
        [0, 1, 0, 1, 0].map((n) => vote(chat.bob, message, [n])),
      );
      const last = (await vote(chat.bob, message, [1])).body;
      expect(users(last.poll)).toEqual([['ann'], ['bob']]);
      expect(users((await vote(chat.bob, message, [])).body.poll)).toEqual([
        ['ann'],
        [],
      ]);
      await vote(chat.bob, message, [0, 1]).expect(400);
      await vote(chat.bob, message, [2]).expect(400);
      await vote(chat.bob, message, [-1]).expect(400);
      await vote(chat.cat, message, [0]).expect(404);
    });

    it('can allow several answers', async () => {
      const message = await makePoll({ pollMultiple: true });
      const { body } = await vote(chat.bob, message, [1, 0]).expect(200);
      expect(users(body.poll)).toEqual([['bob'], ['bob']]);
      await vote(chat.bob, message, [1, 1]).expect(400);
    });

    it('need a question and two to ten different answers', async () => {
      const bad = (body: object) =>
        send({
          room: 'general',
          content: 'Q',
          pollOptions: ['a', 'b'],
          ...body,
        }).expect(400);
      await bad({ content: ' ' });
      await bad({ pollOptions: ['a'] });
      await bad({ pollOptions: ['a', ' A '] });
      await bad({ pollOptions: ['a', ' '] });
      await bad({ pollOptions: ['a', 'b'.repeat(81)] });
      await bad({ pollOptions: ['a', 5] });
      await bad({ pollOptions: 'ab' });
      await bad({ pollOptions: Array.from({ length: 11 }, (_, i) => `${i}`) });
    });

    it('end when their maker or an admin says so', async () => {
      const mine = await makePoll({}, chat.bob);
      const hers = await makePoll();
      await vote(chat.ann, mine, [0]);
      await as(chat.bob, 'post', url(hers, '/close')).expect(403);
      const { body } = await as(chat.ann, 'post', url(mine, '/close'));
      expect(body.poll.closed).toBe(true);
      expect(users(body.poll)).toEqual([['ann'], []]);
      await vote(chat.bob, mine, [0]).expect(400);
      await as(chat.bob, 'post', url(mine, '/close')).expect(200);
      const text = await say({ content: 'no poll' });
      await vote(chat.bob, text, [0]).expect(400);
      await as(chat.ann, 'post', url(text, '/close')).expect(400);
    });

    it('cannot be edited, or voted in while muted', async () => {
      const message = await makePoll();
      await as(chat.ann, 'patch', url(message), { content: 'Q2' }).expect(400);
      await as(chat.ann, 'patch', '/rooms/general/members/bob', {
        muteMinutes: 5,
      }).expect(200);
      await vote(chat.bob, message, [0]).expect(403);
    });

    it('forget people who delete their account', async () => {
      const message = await makePoll();
      await vote(chat.bob, message, [0]);
      await as(chat.bob, 'post', '/users/me/delete', {
        password: PASSWORD,
      }).expect(204);
      const { messages } = (await get('/chat/general')).body;
      expect(users(messages[0].poll)).toEqual([[], []]);
    });
  });

  describe('forwarding', () => {
    beforeEach(() => makeRoom('other', [chat.bob]));
    const forward = (who: Account, message: any, body: object) =>
      as(who, 'post', url(message, '/forward'), body);

    it('sends a copy that says nothing about where it is from', async () => {
      const original = await say({ content: 'hi @ann' }, chat.bob);
      await as(chat.ann, 'post', '/notifications/read');
      const { body } = await forward(chat.bob, original, {
        room: 'other',
      }).expect(201);
      expect(body).toMatchObject({
        room: 'other',
        sender: 'bob',
        content: 'hi @ann',
        forwarded: true,
        mentions: [],
      });
      expect(JSON.stringify(body)).not.toContain('general');
      expect((await get('/notifications')).body.unread).toBe(0);
      await as(chat.bob, 'patch', url(body), { content: 'x' }).expect(400);
    });

    it('copies pictures and recordings, so deleting one leaves the other', async () => {
      const imageId = (await upload(PNG, chat.ann, 'images')).body.id;
      const picture = await say({ imageId, imageWidth: 3, imageHeight: 2 });
      for (const [original, kind] of [
        [picture, 'image'],
        [await sayVoice(), 'voice'],
      ] as const) {
        const copy = (await forward(chat.bob, original, { room: 'other' }))
          .body;
        expect(copy[kind]).toEqual({
          ...original[kind],
          id: expect.any(String),
        });
        expect(copy[kind].id).not.toBe(original[kind].id);
        await as(chat.ann, 'delete', url(original)).expect(200);
        await get(`/images/${original[kind].id}`).expect(404);
        await get(`/images/${copy[kind].id}`).expect(200);
      }
    });

    it('is only possible between chats you are in, once per try', async () => {
      const message = await say({ content: 'x' });
      await makeRoom('hers');
      await forward(chat.bob, message, { room: 'hers' }).expect(403);
      await forward(chat.bob, message, { room: 'nowhere' }).expect(404);
      await forward(chat.cat, message, { room: 'other' }).expect(404);
      const again = { room: 'other', clientId: randomUUID() };
      const ids = [
        (await forward(chat.bob, message, again)).body._id,
        (await forward(chat.bob, message, again)).body._id,
      ];
      expect(ids[0]).toBe(ids[1]);
      const poll = await say({ content: 'Q', pollOptions: ['a', 'b'] });
      await forward(chat.bob, poll, { room: 'other' }).expect(400);
    });
  });

  describe('saved messages', () => {
    const save = (who: Account, message: any) =>
      as(who, 'put', `/saved/${message._id}`);
    const saved = async (who: Account) =>
      (await get('/saved', who)).body.map((s: any) => s.message.content);

    it('are a private list, the last one first', async () => {
      const { socket } = await enter(chat.bob);
      const told = next(socket, 'saved');
      const [one, two] = [
        await say({ content: 'one' }),
        await say({ content: 'two' }),
      ];
      await save(chat.bob, two).expect(204);
      expect(await told).toEqual({ id: two._id, saved: true });
      await save(chat.bob, one).expect(204);
      await save(chat.bob, one).expect(204);
      expect(await saved(chat.bob)).toEqual(['one', 'two']);
      expect(await saved(chat.ann)).toEqual([]);
      expect((await get('/saved/ids', chat.bob)).body.sort()).toEqual(
        [one._id, two._id].sort(),
      );
      await as(chat.bob, 'delete', `/saved/${one._id}`).expect(204);
      expect(await saved(chat.bob)).toEqual(['two']);
    });

    it('show who a direct message is from', async () => {
      const { name } = (
        await as(chat.ann, 'post', '/direct', { username: 'bob' })
      ).body;
      const message = await say({ room: name, content: 'psst' });
      await save(chat.bob, message).expect(204);
      const [item] = (await get('/saved', chat.bob)).body;
      expect(item.room).toMatchObject({ name, person: { username: 'ann' } });
    });

    it('stay closed to people outside, also after leaving', async () => {
      const message = await say({ content: 'x' });
      await save(chat.cat, message).expect(404);
      await save(chat.bob, message);
      await as(chat.bob, 'post', '/rooms/general/leave').expect(204);
      expect(await saved(chat.bob)).toEqual([]);
      await as(chat.bob, 'post', '/rooms/general/join').expect(204);
      expect(await saved(chat.bob)).toEqual(['x']);
    });

    it('go away with the message', async () => {
      const message = await say({ content: 'x' });
      await save(chat.bob, message);
      await as(chat.ann, 'delete', url(message)).expect(200);
      expect(await saved(chat.bob)).toEqual([]);
      expect((await get('/saved/ids', chat.bob)).body).toEqual([]);
    });
  });

  it('chats kept on top come first, only for you', async () => {
    await makeRoom('other', [chat.bob]);
    await say({ room: 'other', content: 'newer' });
    const socket = await chat.t.connect(chat.bob.token);
    const other = await chat.t.connect(chat.ann.token);
    const annHears = collect(other, 'rooms');
    const names = async (who: Account) =>
      (await get('/rooms', who)).body.map((r: any) => [r.name, r.top]);
    expect(await names(chat.bob)).toEqual([
      ['other', false],
      ['general', false],
    ]);
    const told = next(socket, 'rooms');
    await as(chat.bob, 'patch', '/rooms/general/me', { top: true }).expect(204);
    await told;
    expect(await names(chat.bob)).toEqual([
      ['general', true],
      ['other', false],
    ]);
    expect((await names(chat.ann))[0]).toEqual(['other', false]);
    const room = (await get('/rooms/general', chat.bob)).body;
    expect(room).toMatchObject({ top: true, notify: 'all' });
    // The other setting stays as it is.
    await as(chat.bob, 'patch', '/rooms/general/me', { notify: 'off' });
    expect((await names(chat.bob))[0]).toEqual(['general', true]);
    await as(chat.bob, 'patch', '/rooms/general/me', { top: false });
    expect((await names(chat.bob))[0]).toEqual(['other', false]);
    await ask(other, 'browse', { on: false });
    expect(annHears).toEqual([]);
  });
});
