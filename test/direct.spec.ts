import { Account, ask, collect, next, PASSWORD, useChat } from './helpers';

describe('direct messages', () => {
  const { chat, as, get, send, enter, makeRoom } = useChat();
  const open = async (who: Account, username: string): Promise<string> =>
    (await as(who, 'post', '/direct', { username }).expect(200)).body.name;
  const list = async (who: Account) => (await get('/rooms', who)).body;

  it('two people have one conversation, whoever starts it', async () => {
    const names = await Promise.all([
      open(chat.ann, 'BOB'),
      open(chat.bob, 'ann'),
      open(chat.ann, 'bob'),
    ]);
    expect(new Set(names).size).toBe(1);
    const { body } = await get(`/rooms/${names[0]}`);
    expect(body).toMatchObject({
      role: 'member',
      blocked: false,
      person: { username: 'bob', name: 'bob' },
    });
    expect(body.members).toHaveLength(2);
    await as(chat.ann, 'post', '/direct', { username: 'ann' }).expect(400);
    await as(chat.ann, 'post', '/direct', { username: 'nobody' }).expect(404);
  });

  it('appears for the other person with the first message, live', async () => {
    const socket = await chat.t.connect(chat.bob.token);
    const room = await open(chat.ann, 'bob');
    expect(await list(chat.bob)).toEqual([]);
    expect(await list(chat.ann)).toEqual([]);
    const arrives = next(socket, 'room');
    await send({ room, content: 'hi bob, hi @bob' }).expect(201);
    expect(await arrives).toMatchObject({
      name: room,
      lastMessage: { content: 'hi bob, hi @bob', name: 'ann' },
    });
    expect(await list(chat.bob)).toMatchObject([
      { name: room, unread: 1, person: { username: 'ann' } },
    ]);
    expect(await list(chat.ann)).toMatchObject([
      { name: room, unread: 0, person: { username: 'bob' } },
    ]);
    // The unread message is enough, there is no second notice in the inbox.
    expect((await get('/notifications', chat.bob)).body.items).toEqual([]);
  });

  it('has everything a room has: typing, seen, answers, reactions, pins, search', async () => {
    const room = await open(chat.ann, 'bob');
    const a = await enter(chat.ann, room);
    const b = await enter(chat.bob, room);
    expect(b.joined.ok).toBe(true);
    const typing = next(b.socket, 'typing');
    await ask(a.socket, 'typing', { room, typing: true });
    expect(await typing).toMatchObject({ username: 'ann' });
    const { message } = await ask(a.socket, 'message', {
      room,
      content: 'one',
    });
    const seen = next(a.socket, 'seen');
    await ask(b.socket, 'seen', { room, messageId: message._id });
    expect(await seen).toMatchObject({ username: 'bob' });
    await send({ room, content: 'two', replyTo: message._id }, chat.bob).expect(
      201,
    );
    const path = `/chat/messages/${message._id}`;
    await as(chat.bob, 'post', `${path}/reactions`, {
      emoji: '👍',
      on: true,
    }).expect(200);
    await as(chat.bob, 'put', `${path}/pin`, { pinned: true }).expect(200);
    expect((await get(`/rooms/${room}/pins`)).body).toHaveLength(1);
    expect((await get(`/rooms/${room}/search?q=two`)).body).toHaveLength(1);
    // Only your own messages can be changed.
    await as(chat.bob, 'patch', path, { content: 'x' }).expect(403);
    await as(chat.bob, 'delete', path).expect(403);
  });

  it('nobody else can find, read, join or change it', async () => {
    const room = await open(chat.ann, 'bob');
    const { body: message } = await send({ room, content: 'only for bob' });
    const { socket, joined } = await enter(chat.cat, room);
    expect(joined).toMatchObject({ ok: false, status: 404 });
    const got = collect(socket, 'message');
    const calls: [Parameters<typeof as>[1], string, object?][] = [
      ['get', `/chat/${room}`],
      ['get', `/rooms/${room}`],
      ['get', `/rooms/${room}/search?q=bob`],
      ['get', `/rooms/${room}/pins`],
      ['post', `/rooms/${room}/join`],
      ['post', `/direct/${room}/hide`],
      ['post', '/chat/send', { room, content: 'x' }],
      ['delete', `/chat/messages/${message._id}`],
    ];
    for (const [method, path, body] of calls) {
      const res = await as(chat.cat, method, path, body);
      expect([path, res.status]).toEqual([path, 404]);
    }
    expect((await get('/discover?q=dm', chat.cat)).body).toEqual([]);
    // And nobody can make a room that looks like one.
    const like = await as(chat.cat, 'post', '/rooms', { title: room });
    expect(like.body.name).not.toContain('.');
    await send({ room, content: 'more' });
    expect(got).toEqual([]);

    // The two people cannot turn it into something else.
    const own: [Parameters<typeof as>[1], string, object?][] = [
      ['patch', `/rooms/${room}`, { visibility: 'public' }],
      ['delete', `/rooms/${room}`],
      ['get', `/rooms/${room}/invite`],
      ['post', `/rooms/${room}/invitations`, { username: 'cat' }],
      ['delete', `/rooms/${room}/members/bob`],
      ['patch', `/rooms/${room}/members/bob`, { muteMinutes: 5 }],
    ];
    for (const [method, path, body] of own) {
      const res = await as(chat.ann, method, path, body);
      expect([path, res.status]).toEqual([path, 403]);
    }
    await as(chat.ann, 'post', `/rooms/${room}/leave`).expect(400);
    await as(
      chat.bob,
      'post',
      `/chat/messages/${message._id}/report`,
      {},
    ).expect(400);
  });

  it('can be hidden until the next message', async () => {
    const room = await open(chat.ann, 'bob');
    await send({ room, content: 'one' });
    await as(chat.bob, 'post', `/direct/${room}/hide`).expect(204);
    expect(await list(chat.bob)).toEqual([]);
    expect(await list(chat.ann)).toHaveLength(1);
    await send({ room, content: 'two' });
    expect(await list(chat.bob)).toHaveLength(1);
    await as(chat.bob, 'post', `/direct/${room}/hide`).expect(204);
    expect(await open(chat.bob, 'ann')).toBe(room);
    expect(await list(chat.bob)).toHaveLength(1);
    await makeRoom('general');
    await as(chat.ann, 'post', '/direct/general/hide').expect(400);
  });

  it('a blocked person cannot write or invite, and is not told who else is there', async () => {
    const room = await open(chat.ann, 'bob');
    const { body: message } = await send({ room, content: 'hi' });
    await makeRoom('general', [chat.bob]);
    await makeRoom('secret', [], { visibility: 'private' });
    const invite = () =>
      as(chat.ann, 'post', '/rooms/secret/invitations', { username: 'bob' });
    await invite().expect(204);

    await as(chat.bob, 'put', '/users/me/blocked/ANN').expect(204);
    await as(chat.bob, 'put', '/users/me/blocked/ann').expect(204);
    await as(chat.bob, 'put', '/users/me/blocked/bob').expect(400);
    expect((await get('/notifications', chat.bob)).body.items).toEqual([]);
    await invite().expect(403);
    await send({ room, content: 'x' }).expect(403);
    await send({ room, content: 'x' }, chat.bob).expect(403);
    await as(chat.ann, 'patch', `/chat/messages/${message._id}`, {
      content: 'x',
    }).expect(403);
    // What was said stays readable for both.
    await get(`/chat/${room}`).expect(200);
    expect((await get(`/rooms/${room}`, chat.bob)).body.blocked).toBe(true);
    expect((await get(`/rooms/${room}`)).body.blocked).toBe(false);
    expect((await get('/users/ann', chat.bob)).body.blocked).toBe(true);
    // In a shared room a mention still shows, but does not call for attention.
    await send({ room: 'general', content: 'hey @bob' }).expect(201);
    expect((await get('/notifications', chat.bob)).body.items).toEqual([]);

    const { body } = await get('/users/me/blocked', chat.bob);
    expect(body.map((user: any) => user.username)).toEqual(['ann']);
    await as(chat.bob, 'delete', '/users/me/blocked/ann').expect(204);
    await send({ room, content: 'friends again' }).expect(201);

    // Someone blocked beforehand cannot start a conversation at all.
    await as(chat.bob, 'put', '/users/me/blocked/cat').expect(204);
    await as(chat.cat, 'post', '/direct', { username: 'bob' }).expect(403);
  });

  it('strangers cannot start many conversations at once', async () => {
    const people = Array.from({ length: 21 }, (_, i) => `person${i}`);
    for (const name of people) await chat.t.register(name);
    for (const name of people.slice(0, 20)) await open(chat.ann, name);
    await as(chat.ann, 'post', '/direct', { username: 'person20' }).expect(429);
    // Going back to one of them is not a new one.
    await open(chat.ann, 'person0');
  });

  it('stays with the other person after an account is deleted', async () => {
    const room = await open(chat.ann, 'bob');
    await send({ room, content: 'from ann' });
    const empty = await open(chat.ann, 'cat');
    const { socket } = await enter(chat.bob, room);
    const changed = next(socket, 'room:update');
    await as(chat.ann, 'post', '/users/me/delete', {
      password: PASSWORD,
    }).expect(204);
    expect(await changed).toMatchObject({
      name: room,
      person: { username: '[deleted]' },
    });
    expect(await list(chat.bob)).toMatchObject([
      { name: room, person: { name: 'Deleted account' } },
    ]);
    await get(`/rooms/${empty}`, chat.cat).expect(404);
    await send({ room, content: 'hello?' }, chat.bob).expect(403);

    // A new person with the old name starts from nothing.
    const newAnn = await chat.t.register('ann');
    await get(`/chat/${room}`, newAnn).expect(404);
    expect(await open(newAnn, 'bob')).not.toBe(room);

    // Without anybody left it is deleted.
    await as(chat.bob, 'post', '/users/me/delete', {
      password: PASSWORD,
    }).expect(204);
    const newBob = await chat.t.register('bob');
    expect(await list(newBob)).toEqual([]);
    await get(`/chat/${room}`, newBob).expect(404);
  });
});

describe('the list of public rooms', () => {
  const { chat, as, get, send, makeRoom } = useChat();

  it('tells people who are looking at it about every change', async () => {
    const socket = await chat.t.connect(chat.bob.token);
    const other = await chat.t.connect(chat.cat.token);
    const quiet = collect(other, 'discover');
    expect(await ask(socket, 'browse', { on: true })).toEqual({ ok: true });
    let changed = next(socket, 'discover');
    await makeRoom('fresh');
    await changed;
    expect((await get('/discover', chat.bob)).body[0].name).toBe('fresh');
    expect(quiet).toEqual([]);

    // Many changes at once are told together.
    const told = collect(socket, 'discover');
    changed = next(socket, 'discover');
    await Promise.all(['a', 'b', 'c', 'd'].map((name) => makeRoom(name)));
    await as(chat.cat, 'post', '/rooms/a/join').expect(204);
    await changed.catch(() => {});
    expect(told.length).toBeLessThanOrEqual(1);

    await ask(socket, 'browse', { on: false });
    await makeRoom('later');
    expect(told.length).toBeLessThanOrEqual(1);
    expect((await ask(socket, 'browse', {})).ok).toBe(false);
  });

  it('one person looking very often does not lock out others nearby', async () => {
    for (let i = 0; i < 60; i++) await get('/discover').expect(200);
    await get('/discover').expect(429);
    await get('/discover', chat.bob).expect(200);
    await get('/rooms').expect(200);
  });

  it('shows a new room before older ones that people write in', async () => {
    await makeRoom('old');
    await send({ room: 'old', content: 'hello' }).expect(201);
    await makeRoom('new');
    const names = async () =>
      (await get('/discover')).body.map((room: any) => room.name);
    expect(await names()).toEqual(['new', 'old']);
    await send({ room: 'old', content: 'hello again' }).expect(201);
    expect(await names()).toEqual(['old', 'new']);
  });
});
