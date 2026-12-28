import { ask, collect, next, PASSWORD, useChat } from './helpers';

describe('running a room', () => {
  const { chat, as, get, send, enter, makeRoom } = useChat();
  const inRoom = '/rooms/general';
  const role = (username: string, to: string, who = chat.ann) =>
    as(who, 'patch', `${inRoom}/members/${username}`, { role: to });
  const say = async (who = chat.ann, content = 'hello') =>
    (await send({ room: 'general', content }, who).expect(201)).body;

  beforeEach(() => makeRoom('general', [chat.bob, chat.cat]));

  it('members cannot use any of the tools', async () => {
    const message = await say(chat.cat);
    const calls: [Parameters<typeof as>[1], string, object?][] = [
      ['patch', inRoom, { description: 'mine now' }],
      ['patch', inRoom, { visibility: 'private' }],
      ['delete', inRoom],
      ['patch', `${inRoom}/members/cat`, { muteMinutes: 5 }],
      ['patch', `${inRoom}/members/bob`, { role: 'admin' }],
      ['delete', `${inRoom}/members/cat`],
      ['post', `${inRoom}/owner`, { username: 'bob' }],
      ['get', `${inRoom}/bans`],
      ['delete', `${inRoom}/bans/cat`],
      ['get', `${inRoom}/invite`],
      ['post', `${inRoom}/invite`],
      ['get', `${inRoom}/reports`],
      ['delete', `/chat/messages/${message._id}`],
      ['patch', `/chat/messages/${message._id}`, { content: 'fake' }],
      ['put', `/chat/messages/${message._id}/pin`, { pinned: true }],
    ];
    for (const [method, path, body] of calls) {
      const res = await as(chat.bob, method, path, body);
      expect([path, res.status]).toEqual([path, 403]);
    }
  });

  it('admins cannot touch the owner, each other or the access rules', async () => {
    await role('bob', 'admin').expect(200);
    await role('cat', 'admin').expect(200);
    const message = await say();
    const calls: [Parameters<typeof as>[1], string, object?][] = [
      ['patch', `${inRoom}/members/ann`, { muteMinutes: 5 }],
      ['delete', `${inRoom}/members/ann`],
      ['delete', `${inRoom}/members/cat`],
      ['patch', `${inRoom}/members/cat`, { role: 'member' }],
      ['patch', `${inRoom}/members/bob`, { muteMinutes: 0 }],
      ['delete', `/chat/messages/${message._id}`],
      ['patch', inRoom, { visibility: 'private' }],
      ['patch', inRoom, { capacity: 5 }],
      ['delete', inRoom],
    ];
    for (const [method, path, body] of calls) {
      const res = await as(chat.bob, method, path, body);
      expect([path, res.status]).toEqual([path, 403]);
    }
    await as(chat.bob, 'patch', inRoom, { description: 'ok' }).expect(200);
    // Nobody can be made an owner through a role.
    await role('bob', 'owner').expect(400);
  });

  it('muted people can read but not write, react or edit', async () => {
    const message = await say(chat.bob);
    const { socket } = await enter(chat.bob);
    await as(chat.ann, 'patch', `${inRoom}/members/bob`, {
      muteMinutes: 10,
    }).expect(200);
    await get('/chat/general', chat.bob).expect(200);
    await send({ room: 'general', content: 'x' }, chat.bob).expect(403);
    expect(
      (await ask(socket, 'message', { room: 'general', content: 'x' })).ok,
    ).toBe(false);
    const path = `/chat/messages/${message._id}`;
    await as(chat.bob, 'patch', path, { content: 'x' }).expect(403);
    await as(chat.bob, 'post', `${path}/reactions`, {
      emoji: '👍',
      on: true,
    }).expect(403);
    expect((await get('/rooms', chat.bob)).body[0].mutedUntil).toEqual(
      expect.any(String),
    );
    await as(chat.ann, 'patch', `${inRoom}/members/bob`, { muteMinutes: 0 });
    await say(chat.bob);
  });

  it('removing someone cuts them off at once; a ban keeps them out', async () => {
    const { socket } = await enter(chat.bob);
    const { code } = (await get(`${inRoom}/invite`)).body;
    const got = collect(socket, 'message');
    let gone = next(socket, 'removed');
    await as(chat.ann, 'delete', `${inRoom}/members/bob`).expect(204);
    expect((await gone).reason).toBe('removed');
    await say();
    expect(got).toEqual([]);

    // Without a ban they may come back.
    expect((await ask(socket, 'join', { room: 'general' })).ok).toBe(true);
    gone = next(socket, 'removed');
    await as(chat.ann, 'delete', `${inRoom}/members/bob?ban=true`).expect(204);
    expect((await gone).reason).toBe('banned');
    await as(chat.bob, 'post', `${inRoom}/join`).expect(403);
    await as(chat.bob, 'post', `/invites/${code}`).expect(403);
    await as(chat.cat, 'post', `${inRoom}/invitations`, {
      username: 'bob',
    }).expect(409);

    const { body } = await get(`${inRoom}/bans`);
    expect(body.map((u: any) => u.username)).toEqual(['bob']);
    await as(chat.ann, 'delete', `${inRoom}/bans/bob`).expect(204);
    await as(chat.bob, 'post', `${inRoom}/join`).expect(204);
  });

  it('the owner can close the room to new people and set a limit', async () => {
    const { socket } = await enter(chat.bob);
    const arrives = next(socket, 'room:update');
    await as(chat.ann, 'patch', inRoom, {
      visibility: 'private',
      capacity: 3,
      icon: '🌙',
    }).expect(200);
    expect(await arrives).toMatchObject({ visibility: 'private', icon: '🌙' });
    const dan = await chat.t.register('dan');
    await as(dan, 'post', `${inRoom}/join`).expect(404);
    await get('/chat/general', chat.bob).expect(200);
    await as(chat.ann, 'patch', inRoom, { capacity: 2 }).expect(400);
    await as(chat.ann, 'patch', inRoom, { icon: '' }).expect(200);
  });

  it('deleting a room removes everything in it', async () => {
    await say(chat.ann, 'hey @bob');
    const { socket } = await enter(chat.bob);
    const gone = next(socket, 'removed');
    await as(chat.ann, 'delete', inRoom).expect(204);
    expect(await gone).toEqual({ room: 'general', reason: 'deleted' });
    await get('/chat/general', chat.bob).expect(404);
    await send({ room: 'general', content: 'x' }, chat.bob).expect(404);
    expect((await get('/rooms', chat.bob)).body).toEqual([]);
    expect((await get('/notifications', chat.bob)).body.items).toEqual([]);
    // A new room with the same name starts empty.
    await as(chat.bob, 'post', '/rooms', { title: 'general' }).expect(201);
    expect((await get('/chat/general', chat.bob)).body.messages).toEqual([]);
  });

  it('reports reach the admins with what the message said', async () => {
    const bad = await say(chat.bob, 'something rude');
    const path = `/chat/messages/${bad._id}`;
    await as(chat.bob, 'post', `${path}/report`, {}).expect(400);
    const report = () =>
      as(chat.cat, 'post', `${path}/report`, { reason: 'Rude' }).expect(204);
    await report();
    await report();
    await as(chat.bob, 'patch', path, { content: 'all nice' }).expect(200);
    const { items } = (await get('/notifications')).body;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      type: 'report',
      text: 'Rude: “something rude”',
    });
    const { body } = await get(`${inRoom}/reports`);
    expect(body).toHaveLength(1);
    expect(body[0]).toMatchObject({
      author: 'bob',
      from: 'cat',
      text: 'something rude',
    });
    await as(chat.ann, 'delete', `${inRoom}/reports/${body[0]._id}`);
    expect((await get(`${inRoom}/reports`)).body).toEqual([]);
  });

  it('a report about the only person in charge still reaches someone', async () => {
    const mine = await say(chat.ann, 'something rude');
    const socket = await chat.t.connect(chat.ann.token);
    const arrives = next(socket, 'notification');
    const report = (id: string, who = chat.bob) =>
      as(who, 'post', `/chat/messages/${id}/report`, {}).expect(204);
    await report(mine._id);
    expect(await arrives).toMatchObject({
      type: 'report',
      text: '“something rude”',
      messageId: mine._id,
    });
    expect((await get(`${inRoom}/reports`)).body).toHaveLength(1);

    // With an admin there, it goes to the admin and not to the one it is about.
    await role('cat', 'admin').expect(200);
    const quiet = collect(socket, 'notification');
    await report((await say(chat.ann, 'rude again'))._id);
    expect((await get('/notifications', chat.cat)).body.items).toMatchObject([
      { type: 'report', text: '“rude again”' },
    ]);
    expect(quiet).toEqual([]);
    expect((await get(`${inRoom}/reports`)).body).toEqual([]);
    const { body } = await get(`${inRoom}/reports`, chat.cat);
    expect(body).toHaveLength(2);
    await as(chat.ann, 'delete', `${inRoom}/reports/${body[0]._id}`);
    expect((await get(`${inRoom}/reports`, chat.cat)).body).toHaveLength(2);
    const closed = next(await chat.t.connect(chat.cat.token), 'reports');
    const told = collect(socket, 'reports');
    await as(chat.cat, 'delete', `${inRoom}/reports/${body[0]._id}`);
    expect(await closed).toEqual({ name: 'general' });
    // The one it is about does not even hear that there was something.
    expect(told).toEqual([]);
  });

  it('what is gone also leaves an open activity page', async () => {
    const socket = await chat.t.connect(chat.bob.token);
    const message = await say(chat.ann, 'hey @bob');
    let changed = next(socket, 'notifications');
    await as(chat.ann, 'delete', `/chat/messages/${message._id}`).expect(200);
    await changed;
    // Someone who was only invited is not a member yet.
    await makeRoom('secret', [], { visibility: 'private' });
    await as(chat.ann, 'post', '/rooms/secret/invitations', {
      username: 'bob',
    }).expect(204);
    changed = next(socket, 'notifications');
    await as(chat.ann, 'delete', '/rooms/secret').expect(204);
    await changed;
    expect((await get('/notifications', chat.bob)).body.items).toEqual([]);
  });

  describe('deleting an account', () => {
    it('hands rooms over and leaves nothing that points to the person', async () => {
      await makeRoom('alone');
      await role('cat', 'admin').expect(200);
      const message = await say(chat.ann, 'from ann');
      await say(chat.bob, 'hi @ann');
      await as(chat.ann, 'post', `/chat/messages/${message._id}/reactions`, {
        emoji: '👍',
        on: true,
      }).expect(200);
      const socket = await chat.t.connect(chat.ann.token);
      const cut = next(socket, 'disconnect');

      const remove = (password: string) =>
        as(chat.ann, 'post', '/users/me/delete', { password });
      await remove('wrong').expect(403);
      await remove(PASSWORD).expect(204);
      await cut;
      await get('/rooms').expect(401);

      const room = (await get(inRoom, chat.cat)).body;
      expect(
        room.members.map((m: any) => [m.user.username, m.role]).sort(),
      ).toEqual([
        ['bob', 'member'],
        ['cat', 'owner'],
      ]);
      expect(room.memberCount).toBe(2);
      await get('/rooms/alone', chat.bob).expect(404);

      // Someone who takes the name later gets none of the old messages.
      const newAnn = await chat.t.register('ann');
      const { messages } = (await get('/chat/general', chat.bob)).body;
      expect(messages[0]).toMatchObject({
        sender: '[deleted]',
        name: 'Deleted account',
        content: 'from ann',
        reactions: [],
      });
      expect(messages[1].mentions).toEqual([]);
      await as(newAnn, 'post', `${inRoom}/join`).expect(204);
      await as(newAnn, 'delete', `/chat/messages/${message._id}`).expect(403);
    });
  });
});
