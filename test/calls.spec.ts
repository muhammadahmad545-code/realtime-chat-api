import { CallsService } from '../src/calls/calls.service';
import { loadConfig } from '../src/config';
import { PushService } from '../src/push/push.service';
import { Account, ask, collect, next, useChat } from './helpers';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('calls', () => {
  const { chat, as, get, makeRoom } = useChat();
  const direct = async (from: Account, to: string) =>
    (await as(from, 'post', '/direct', { username: to })).body.name as string;
  const last = async (room: string, who: Account) =>
    (await get(`/chat/${room}`, who)).body.messages.at(-1);
  /** Ann and Bob, both with the website open. */
  const ready = async () => {
    const room = await direct(chat.ann, 'bob');
    const [ann, bob] = await Promise.all([
      chat.t.connect(chat.ann.token),
      chat.t.connect(chat.bob.token),
    ]);
    await Promise.all([
      ask(ann, 'browse', { on: false }),
      ask(bob, 'browse', { on: false }),
    ]);
    return { room, ann, bob };
  };

  it('rings, connects two browsers and writes down how long it took', async () => {
    const { room, ann, bob } = await ready();
    const rings = next(bob, 'call:incoming');
    const call = await ask(ann, 'call:start', { room, video: true });
    expect(call).toMatchObject({ ok: true, online: true });
    expect(call.servers[0].urls[0]).toMatch(/^stun:/);
    expect(await rings).toMatchObject({
      id: call.id,
      room,
      video: true,
      from: { username: 'ann', name: 'ann' },
    });
    // Nothing goes across before it is answered.
    const early = await ask(ann, 'call:signal', { id: call.id, data: {} });
    expect(early).toMatchObject({ ok: false, status: 404 });

    const answered = next(ann, 'call:answered');
    expect(await ask(bob, 'call:answer', { id: call.id })).toMatchObject({
      ok: true,
    });
    await answered;
    const offer = next(bob, 'call:signal');
    const data = { description: { type: 'offer', sdp: 'v=0' } };
    expect(await ask(ann, 'call:signal', { id: call.id, data })).toEqual({
      ok: true,
    });
    expect(await offer).toEqual({ id: call.id, data });
    expect(await ask(ann, 'call:connected', { id: call.id })).toEqual({
      ok: true,
    });

    const over = next(ann, 'call:ended');
    await ask(bob, 'call:end', { id: call.id });
    expect(await over).toEqual({ id: call.id, result: 'answered' });
    await wait(100);
    expect(await last(room, chat.bob)).toMatchObject({
      sender: 'ann',
      content: '',
      call: { video: true, result: 'answered' },
    });
    // Whoever took part has nothing left to read.
    const [mine] = (await get('/rooms', chat.bob)).body;
    expect(mine).toMatchObject({ name: room, unread: 0 });
  });

  it('tells a missed call from one that was not taken', async () => {
    const { room, ann, bob } = await ready();
    const first = await ask(ann, 'call:start', { room, video: false });
    const stops = next(bob, 'call:ended');
    await ask(ann, 'call:end', { id: first.id });
    expect(await stops).toMatchObject({ result: 'missed' });
    await wait(100);
    expect((await get('/rooms', chat.bob)).body[0]).toMatchObject({
      unread: 1,
    });

    const second = await ask(ann, 'call:start', { room, video: false });
    await ask(bob, 'call:end', { id: second.id });
    await wait(100);
    expect(await last(room, chat.ann)).toMatchObject({
      call: { result: 'declined', seconds: 0 },
    });
    expect((await get('/rooms', chat.bob)).body[0]).toMatchObject({
      unread: 1,
    });

    // Taken, but the two never reached each other.
    const third = await ask(ann, 'call:start', { room, video: false });
    expect(await ask(ann, 'call:connected', { id: third.id })).toMatchObject({
      ok: false,
    });
    await ask(bob, 'call:answer', { id: third.id });
    await ask(ann, 'call:end', { id: third.id });
    await wait(100);
    expect(await last(room, chat.ann)).toMatchObject({
      call: { result: 'failed', seconds: 0 },
    });

    chat.t.app.get(CallsService).ringMs = 100;
    const nobody = next(ann, 'call:ended');
    await ask(ann, 'call:start', { room, video: false });
    expect(await nobody).toMatchObject({ result: 'missed' });
  });

  it('rings on a page that is opened later, and stops everywhere once taken', async () => {
    const { room, ann, bob } = await ready();
    const call = await ask(ann, 'call:start', { room, video: false });
    const phone = await chat.t.connect(chat.bob.token);
    expect(await next(phone, 'call:incoming')).toMatchObject({ id: call.id });
    const quiet = next(bob, 'call:answered');
    await ask(phone, 'call:answer', { id: call.id });
    expect(await quiet).toEqual({ id: call.id });
    // Too late, and the other page may not listen in or put words into it.
    expect(await ask(bob, 'call:answer', { id: call.id })).toMatchObject({
      status: 404,
    });
    expect(
      await ask(bob, 'call:signal', { id: call.id, data: {} }),
    ).toMatchObject({ status: 404 });
    // Nor may it hang up what goes on elsewhere.
    expect(await ask(bob, 'call:end', { id: call.id })).toMatchObject({
      status: 404,
    });
    expect(
      await ask(ann, 'call:signal', { id: call.id, data: {} }),
    ).toMatchObject({ ok: true });
    expect(await ask(phone, 'call:end', { id: call.id })).toMatchObject({
      ok: true,
    });
  });

  it('takes the notification back on devices where the website is closed', async () => {
    const tell = jest.spyOn(chat.t.app.get(PushService), 'tell');
    const { room, ann, bob } = await ready();
    const { id } = await ask(ann, 'call:start', { room, video: false });
    await ask(bob, 'call:end', { id });
    await wait(100);
    const notes = tell.mock.calls.map(([people, note]) => [people, note]);
    const same = { tag: `chat:${room}`, keep: 45 };
    expect(notes).toMatchObject([
      [['bob'], { body: 'Incoming voice call', ...same }],
      [['bob'], { title: 'ann', body: 'You declined this call', ...same }],
    ]);
    tell.mockRestore();
  });

  it('refuses groups, strangers, notes, blocked people and a second call', async () => {
    const { room, ann, bob } = await ready();
    await makeRoom('general', [chat.bob]);
    const start = (name: string, socket = ann) =>
      ask(socket, 'call:start', { room: name, video: false });
    expect(await start('general')).toMatchObject({ status: 400 });
    expect(await start(await direct(chat.ann, 'ann'))).toMatchObject({
      error: 'You cannot call yourself',
    });
    const cat = await chat.t.connect(chat.cat.token);
    await ask(cat, 'browse', { on: false });
    expect(await start(room, cat)).toMatchObject({ status: 404 });

    const { id } = await start(room);
    expect(await start(room, bob)).toMatchObject({
      status: 409,
      error: 'This person is calling you right now',
    });
    expect(await start(room)).toMatchObject({ status: 409 });
    for (const event of ['call:answer', 'call:end', 'call:resume']) {
      expect(await ask(cat, event, { id })).toMatchObject({ status: 404 });
    }
    // Cat cannot reach someone who is on the phone, but they see that she tried.
    const theirs = await direct(chat.cat, 'bob');
    expect(await start(theirs, cat)).toMatchObject({
      status: 409,
      error: 'bob is in another call',
    });
    expect(await last(theirs, chat.bob)).toMatchObject({
      call: { result: 'missed' },
    });

    const ended = next(ann, 'call:ended');
    await as(chat.bob, 'put', '/users/me/blocked/ann').expect(204);
    await ended;
    expect(await start(room)).toMatchObject({ status: 403 });
  });

  it('survives a lost connection for a while, and ends when nobody comes back', async () => {
    const { room, ann, bob } = await ready();
    const calls = chat.t.app.get(CallsService);
    calls.awayMs = 300;
    const { id } = await ask(ann, 'call:start', { room, video: false });
    await ask(bob, 'call:answer', { id });
    const ends = collect(bob, 'call:ended');
    ann.disconnect();
    const again = await chat.t.connect(chat.ann.token);
    expect(await ask(again, 'call:resume', { id })).toEqual({
      ok: true,
      answered: true,
    });
    await wait(400);
    expect(ends).toHaveLength(0);
    const heard = next(again, 'call:signal');
    await ask(bob, 'call:signal', { id, data: { camera: false } });
    expect(await heard).toMatchObject({ data: { camera: false } });

    again.disconnect();
    await wait(500);
    expect(ends).toEqual([{ id, result: 'failed' }]);
  });

  it('cannot be edited, forwarded or answered with a made-up call', async () => {
    const { room, ann } = await ready();
    const { id } = await ask(ann, 'call:start', { room, video: false });
    await ask(ann, 'call:end', { id });
    await wait(100);
    const { _id } = await last(room, chat.ann);
    await as(chat.ann, 'patch', `/chat/messages/${_id}`, {
      content: 'x',
    }).expect(400);
    await as(chat.ann, 'post', `/chat/messages/${_id}/forward`, {
      room,
    }).expect(400);
    await as(chat.ann, 'post', '/chat/send', {
      room,
      call: { video: true, seconds: 5, result: 'answered' },
    }).expect(400);
  });

  it('ends when one of them deletes the account', async () => {
    const { room, ann, bob } = await ready();
    const { id } = await ask(ann, 'call:start', { room, video: false });
    await ask(bob, 'call:answer', { id });
    const ended = next(ann, 'call:ended');
    await as(chat.bob, 'post', '/users/me/delete', {
      password: 'correct horse',
    }).expect(204);
    await ended;
  });
});

describe('servers for calls', () => {
  const env = { NODE_ENV: 'test' };
  it('come from the settings', () => {
    expect(loadConfig({ ...env, STUN_URLS: '' }).callServers).toEqual([]);
    const turn = {
      TURN_URLS: 'turn:turn.example.com:3478',
      TURN_USERNAME: 'a',
      TURN_PASSWORD: 'b',
    };
    expect(loadConfig({ ...env, ...turn }).callServers[1]).toEqual({
      urls: ['turn:turn.example.com:3478'],
      username: 'a',
      credential: 'b',
    });
    expect(() => loadConfig({ ...env, TURN_URLS: 'turn:x' })).toThrow(
      'TURN_USERNAME',
    );
  });
});
