import { codeFor, newSecret, stepNow, stepOf } from '../src/auth/totp';
import { Account, ask, collect, next, PASSWORD, useChat } from './helpers';

const { chat, as, get, send, makeRoom, enter } = useChat();

const openWith = async (who: Account, other: string) => {
  const res = await as(who, 'post', '/direct', { username: other });
  return res.body.name as string;
};
const setPrivacy = (who: Account, body: object) =>
  as(who, 'patch', '/users/me/privacy', body);
const soon = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));

describe('what others see of you', () => {
  const lastSeen = async (who: Account, room: string) =>
    (await get(`/rooms/${room}`, who)).body.lastSeen as string | null;

  it('shows when the other person was here last', async () => {
    const { ann, bob } = chat;
    const room = await openWith(ann, 'bob');
    const socket = await chat.t.connect(bob.token);
    await next(socket, 'ready');
    await soon();
    // Nothing was written yet, so bob does not even know about this chat.
    expect(await lastSeen(ann, room)).toBeNull();
    await send({ room, content: 'hi' });
    const before = Date.now();
    const a = await chat.t.connect(ann.token);
    const left = next(a, 'online', (e: any) => e.username === 'bob');
    await next(a, 'ready');
    socket.disconnect();
    expect(Date.parse((await left).at)).toBeGreaterThanOrEqual(before);
    await soon();
    const at = Date.parse((await lastSeen(ann, room))!);
    expect(at).toBeGreaterThanOrEqual(before);
    await makeRoom('general', [bob]);
    expect(await lastSeen(ann, 'general')).toBeNull();
    await as(bob, 'put', '/users/me/blocked/ann').expect(204);
    expect(await lastSeen(ann, room)).toBeNull();
  });

  it('hides it in both directions, at once and everywhere', async () => {
    const { ann, bob, cat } = chat;
    await makeRoom('general', [bob, cat]);
    const room = await openWith(ann, 'bob');
    await send({ room, content: 'hi' });
    const a = await enter(ann);
    const b = await enter(bob);
    expect(b.joined.online.sort()).toEqual(['ann', 'bob']);

    const gone = next(a.socket, 'online', (e: any) => e.room === room);
    const dropped = next(b.socket, 'disconnect');
    const set = await setPrivacy(bob, { showOnline: false }).expect(200);
    expect(set.body).toEqual({ showOnline: false, showReading: true });
    await dropped;
    // Not when they were here last: that is just what they hide.
    expect(await gone).toEqual({
      room,
      username: 'bob',
      online: false,
      count: 1,
    });

    const c = await enter(cat);
    expect(c.joined.online.sort()).toEqual(['ann', 'cat']);
    const news = collect(b.socket, 'online');
    await next(b.socket, 'ready');
    const again = await ask(b.socket, 'join', { room: 'general' });
    expect(again.online).toEqual([]);
    const { body } = await get('/discover', bob);
    expect(body.find((r: any) => r.name === 'general').online).toBe(0);
    // Typing would give it away.
    const typing = collect(a.socket, 'typing');
    await ask(b.socket, 'typing', { room: 'general', typing: true });
    await get('/rooms').expect(200);
    expect(typing).toEqual([]);
    // Also not with a change that has nothing to do with it.
    const changed = next(b.socket, 'member');
    await as(ann, 'patch', '/rooms/general/members/cat', { role: 'admin' });
    expect((await changed).member).toMatchObject({
      role: 'admin',
      online: false,
    });
    c.socket.disconnect();
    await next(a.socket, 'online', (e: any) => e.username === 'cat');
    expect(news).toEqual([]);

    b.socket.disconnect();
    await soon();
    expect(await lastSeen(ann, room)).toBeNull();
    expect(await lastSeen(bob, room)).toBeNull();
    const people = (await get('/rooms/general', bob)).body.members;
    expect(people.some((m: any) => m.online)).toBe(false);
    const rooms = (await get('/rooms', bob)).body;
    expect(rooms.every((r: any) => r.online === 0)).toBe(true);
    expect((await get('/users/me/privacy', bob)).body.showOnline).toBe(false);
  });

  it('hides what you have read in both directions', async () => {
    const { ann, bob, cat } = chat;
    await makeRoom('general', [bob, cat]);
    await setPrivacy(bob, { showReading: false }).expect(200);
    const a = await enter(ann);
    const b = await enter(bob);
    const c = await enter(cat);
    const atAnn = collect(a.socket, 'seen');
    const atBob = collect(b.socket, 'seen');
    const messageId = (await send({ room: 'general', content: 'hi' })).body._id;
    const seen = { room: 'general', messageId };
    const unread = next(b.socket, 'read');
    await ask(b.socket, 'seen', seen);
    // Their own unread count is still cleared.
    await unread;
    await ask(c.socket, 'seen', seen);
    await soon();
    expect(atAnn.map((e: any) => e.username)).toEqual(['cat']);
    expect(atBob).toEqual([]);
    const readers = async (socket: any) =>
      Object.keys((await ask(socket, 'join', { room: 'general' })).readers);
    expect(await readers(a.socket)).toEqual(['cat']);
    expect(await readers(b.socket)).toEqual(['bob']);
  });

  it('counts for a status too', async () => {
    const { ann, bob } = chat;
    const room = await openWith(ann, 'bob');
    await send({ room, content: 'hi' });
    await send({ room, content: 'hi' }, bob);
    await as(ann, 'post', '/statuses', { text: 'x', colour: 'green' });
    const status = async (who: Account) =>
      (await get('/statuses', who)).body[0].items[0];
    const { _id } = await status(bob);
    await as(bob, 'post', `/statuses/${_id}/seen`);
    expect((await status(ann)).seenBy).toHaveLength(1);
    await setPrivacy(bob, { showReading: false });
    expect((await status(ann)).seenBy).toHaveLength(0);
    await setPrivacy(bob, { showReading: true });
    await setPrivacy(ann, { showReading: false });
    expect((await status(ann)).seenBy).toHaveLength(0);
  });
});

describe('codes from an authenticator app', () => {
  it('are the ones every app makes', () => {
    // From RFC 6238, for the secret "12345678901234567890".
    const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
    const at = (seconds: number) => codeFor(secret, Math.floor(seconds / 30));
    expect(at(59)).toBe('287082');
    expect(at(1111111109)).toBe('081804');
    expect(at(1234567890)).toBe('005924');
    expect(at(20000000000)).toBe('353130');
  });

  it('are taken a little early or late, and not later', () => {
    const secret = newSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    const now = stepNow();
    expect(stepOf(secret, codeFor(secret, now - 1))).toBe(now - 1);
    expect(stepOf(secret, codeFor(secret, now + 3))).toBeNull();
    expect(stepOf(secret, 'é')).toBeNull();
    expect(stepOf(secret, '')).toBeNull();
  });

  const login = (code?: string, password = PASSWORD) =>
    chat.t.http().post('/auth/login').send({ username: 'ann', password, code });
  const turnOn = async () => {
    const { ann } = chat;
    const { body } = await as(ann, 'post', '/auth/two-step', {
      password: PASSWORD,
    }).expect(200);
    const code = codeFor(body.secret, stepNow() - 1);
    await as(ann, 'post', '/auth/two-step/confirm', { code }).expect(204);
    return body.secret as string;
  };

  it('are asked for once it is on, and work one time', async () => {
    const { ann } = chat;
    await as(ann, 'post', '/auth/two-step', { password: 'wrong' }).expect(403);
    const { body } = await as(ann, 'post', '/auth/two-step', {
      password: PASSWORD,
    });
    expect(body.address).toContain(`secret=${body.secret}`);
    await as(ann, 'post', '/auth/two-step/confirm', { code: '1' }).expect(400);
    // Not on before the first right code.
    expect((await login()).body.access_token).toBeTruthy();

    const secret = await turnOn();
    expect((await get('/auth/two-step')).body).toEqual({ on: true });
    const asked = await login();
    expect(asked.body).toEqual({ needsCode: true });
    expect((await login(undefined, 'wrong')).status).toBe(401);
    expect((await login('000000')).status).toBe(401);
    const code = codeFor(secret, stepNow());
    const spaced = `${code.slice(0, 3)} ${code.slice(3)}`;
    expect((await login(spaced)).body.access_token).toBeTruthy();
    expect((await login(code)).status).toBe(401);
    await as(ann, 'post', '/auth/two-step', { password: PASSWORD }).expect(409);
  });

  it('let only one in when the same code is used twice at once', async () => {
    const secret = await turnOn();
    const code = codeFor(secret, stepNow());
    const both = await Promise.all([login(code), login(code)]);
    const tokens = both.filter((res) => res.body.access_token);
    expect(tokens).toHaveLength(1);
  });

  it('are not needed any more after turning it off or using the recovery code', async () => {
    const { ann, t } = chat;
    await turnOn();
    await as(ann, 'post', '/auth/two-step/off', { password: 'no' }).expect(403);
    await as(ann, 'post', '/auth/two-step/off', { password: PASSWORD }).expect(
      204,
    );
    expect((await login()).body.access_token).toBeTruthy();
    await turnOn();
    const password = 'another good one';
    const { body } = await t
      .http()
      .post('/auth/recover')
      .send({ username: 'ann', code: ann.code, password });
    expect(body.access_token).toBeTruthy();
    expect((await login(undefined, password)).body.access_token).toBeTruthy();
  });

  it('never leave the server', async () => {
    const secret = await turnOn();
    for (const path of ['/auth/me', '/auth/two-step', '/users/ann']) {
      const { body } = await get(path).expect(200);
      expect(JSON.stringify(body)).not.toContain(secret);
    }
  });
});
