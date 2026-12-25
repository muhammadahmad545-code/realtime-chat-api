import { ask, collect, next, PNG, useChat } from './helpers';

describe('rooms', () => {
  const { chat, as, get, send, enter, makeRoom } = useChat();

  describe('making and finding', () => {
    it('makes you the owner, and every address is unique', async () => {
      const res = await as(chat.ann, 'post', '/rooms', {
        title: ' Cricket ',
        description: ' Every Sunday ',
        icon: '🏏',
        capacity: 11,
      }).expect(201);
      expect(res.body).toMatchObject({
        name: 'cricket',
        title: 'Cricket',
        description: 'Every Sunday',
        icon: '🏏',
        visibility: 'public',
        capacity: 11,
        memberCount: 1,
      });
      const second = await as(chat.cat, 'post', '/rooms', { title: 'Cricket' });
      expect(second.body.title).toBe('Cricket');
      expect(second.body.name).toMatch(/^cricket-[a-z0-9]{6}$/);
      const [mine] = (await get('/rooms')).body;
      expect(mine).toMatchObject({ name: 'cricket', role: 'owner', unread: 0 });
      expect((await get('/rooms', chat.bob)).body).toEqual([]);
    });

    it.each([
      ['no name', { icon: '🏏' }],
      ['an empty name', { title: ' \u200b ' }],
      ['a very long name', { title: 'x'.repeat(51) }],
      ['an address of your own', { title: 'x', name: 'mine' }],
      ['text as icon', { title: 'x', icon: 'ab' }],
      ['two emoji', { title: 'x', icon: '🏏🏏' }],
      ['a tiny room', { title: 'x', capacity: 1 }],
      ['a huge room', { title: 'x', capacity: 5000 }],
      ['a made-up owner', { title: 'x', owner: 'bob' }],
    ])('refuses %s', async (_, body) => {
      await as(chat.ann, 'post', '/rooms', body).expect(400);
    });

    it('are found by name and description; private ones never are', async () => {
      await makeRoom('books', [], { description: 'Novels and tea' });
      await makeRoom('secret-books', [], { visibility: 'private' });
      const find = async (q: string) =>
        (await get(`/discover?q=${q}`, chat.bob)).body.map((r: any) => r.name);
      expect(await find('')).toEqual(['books']);
      expect(await find('TEA')).toEqual(['books']);
      expect(await find('book')).toEqual(['books']);
      expect(await find('.*')).toEqual([]);
    });
  });

  describe('joining and leaving', () => {
    it('opening a public room joins it; closing it does not leave it', async () => {
      await makeRoom('general');
      const { socket, joined } = await enter(chat.bob);
      expect(joined).toEqual({ ok: true, online: ['bob'], readers: {} });
      await ask(socket, 'leave', { room: 'general' });
      expect((await get('/rooms', chat.bob)).body[0].name).toBe('general');
      const { members } = (await get('/rooms/general', chat.bob)).body;
      expect(members.map((m: any) => [m.user.username, m.role])).toEqual([
        ['ann', 'owner'],
        ['bob', 'member'],
      ]);
    });

    it('leaving stops all live updates on every tab', async () => {
      await makeRoom('general', [chat.bob]);
      const one = await enter(chat.bob);
      const two = await enter(chat.bob);
      const got = [one, two].flatMap(({ socket }) => [
        collect(socket, 'message'),
        collect(socket, 'room'),
      ]);
      const gone = next(two.socket, 'removed');
      await as(chat.bob, 'post', '/rooms/general/leave').expect(204);
      expect(await gone).toEqual({ room: 'general', reason: 'left' });
      await send({ room: 'general', content: 'still here?' }).expect(201);
      expect(got.flat()).toEqual([]);
      expect(
        await ask(one.socket, 'typing', { room: 'general', typing: true }),
      ).toMatchObject({ ok: false, status: 403 });
      await get('/chat/general', chat.bob).expect(403);
    });

    it('a full room says so, even when many join at the same moment', async () => {
      await makeRoom('small', [], { capacity: 3 });
      const people = await Promise.all(
        ['p-1', 'p-2', 'p-3', 'p-4', 'p-5'].map((n) => chat.t.register(n)),
      );
      const results = await Promise.all(
        people.map((p) => as(p, 'post', '/rooms/small/join')),
      );
      expect(results.map((r) => r.status).sort()).toEqual([
        204, 204, 409, 409, 409,
      ]);
      const room = (await get('/rooms/small')).body;
      expect([room.memberCount, room.members.length]).toEqual([3, 3]);
      const { joined } = await enter(chat.cat, 'small');
      expect(joined).toEqual({
        ok: false,
        error: 'This group is full',
        status: 409,
      });
    });

    it('joining twice at the same moment counts once', async () => {
      await makeRoom('general');
      await Promise.all(
        [1, 2, 3, 4].map(() => as(chat.bob, 'post', '/rooms/general/join')),
      );
      const room = (await get('/rooms/general')).body;
      expect([room.memberCount, room.members.length]).toEqual([2, 2]);
    });

    it('an owner has to hand the room over first', async () => {
      await makeRoom('general', [chat.bob]);
      await as(chat.ann, 'post', '/rooms/general/leave').expect(400);
      await as(chat.bob, 'post', '/rooms/general/owner', {
        username: 'bob',
      }).expect(403);
      await as(chat.ann, 'post', '/rooms/general/owner', {
        username: 'bob',
      }).expect(204);
      await as(chat.ann, 'post', '/rooms/general/leave').expect(204);
      expect((await get('/rooms', chat.bob)).body[0].role).toBe('owner');
    });
  });

  describe('private rooms', () => {
    beforeEach(() => makeRoom('secret', [], { visibility: 'private' }));

    it('look the same as rooms that do not exist', async () => {
      await send({ room: 'secret', content: 'hidden' }).expect(201);
      const { socket, joined } = await enter(chat.bob, 'secret');
      const missing = await ask(socket, 'join', { room: 'nothing-here' });
      expect(joined).toEqual(missing);
      expect(joined).toMatchObject({ ok: false, status: 404 });
      const calls: [Parameters<typeof as>[1], string, object?][] = [
        ['get', '/rooms/ROOM'],
        ['get', '/chat/ROOM'],
        ['get', '/rooms/ROOM/pins'],
        ['get', '/rooms/ROOM/search?q=hidden'],
        ['get', '/rooms/ROOM/invite'],
        ['get', '/rooms/ROOM/bans'],
        ['get', '/rooms/ROOM/reports'],
        ['post', '/rooms/ROOM/join'],
        ['post', '/rooms/ROOM/leave'],
        ['post', '/rooms/ROOM/invitations', { username: 'cat' }],
        ['delete', '/rooms/ROOM'],
        ['patch', '/rooms/ROOM', { description: 'x' }],
        ['delete', '/rooms/ROOM/members/ann'],
      ];
      for (const [method, path, body] of calls) {
        const ask = (room: string) =>
          as(chat.bob, method, path.replace('ROOM', room), body);
        const [hidden, none] = [await ask('secret'), await ask('nothing')];
        expect([path, hidden.status]).toEqual([path, 404]);
        expect(hidden.body).toEqual(none.body);
      }
    });

    it('send nothing to people outside', async () => {
      const { socket } = await enter(chat.bob, 'secret');
      const got = ['message', 'room', 'online', 'member'].map((event) =>
        collect(socket, event),
      );
      const a = await enter(chat.ann, 'secret');
      await ask(a.socket, 'message', { room: 'secret', content: 'psst' });
      await as(chat.ann, 'patch', '/rooms/secret', { description: 'x' });
      await ask(socket, 'join', { room: 'secret' });
      expect(got.flat()).toEqual([]);
    });

    it('open with the link, until it is replaced', async () => {
      await as(chat.ann, 'get', '/rooms/secret').expect(200);
      const { code } = (await get('/rooms/secret/invite')).body;
      expect((await get('/rooms/secret/invite')).body.code).toBe(code);
      const preview = (await get(`/invites/${code}`, chat.bob)).body;
      expect(preview).toMatchObject({ name: 'secret', joined: false });
      expect(preview.inviteCode).toBeUndefined();
      await as(chat.bob, 'post', `/invites/${code}`).expect(200);
      await get('/chat/secret', chat.bob).expect(200);
      // Members cannot see or renew the link.
      await get('/rooms/secret/invite', chat.bob).expect(403);

      const renewed = (await as(chat.ann, 'post', '/rooms/secret/invite')).body
        .code;
      expect(renewed).not.toBe(code);
      await as(chat.cat, 'post', `/invites/${code}`).expect(404);
      await as(chat.cat, 'post', `/invites/${renewed}`).expect(200);
    });

    it('open with a personal invitation, once', async () => {
      const socket = await chat.t.connect(chat.bob.token);
      const arrives = next(socket, 'notification');
      const invite = () =>
        as(chat.ann, 'post', '/rooms/secret/invitations', { username: 'BOB' });
      await invite().expect(204);
      await invite().expect(204);
      expect(await arrives).toMatchObject({
        type: 'invite',
        room: 'secret',
        from: { username: 'ann' },
      });
      expect((await get('/notifications', chat.bob)).body.items).toHaveLength(
        1,
      );
      expect((await ask(socket, 'join', { room: 'secret' })).ok).toBe(true);
      expect((await get('/notifications', chat.bob)).body.items).toEqual([]);
      await as(chat.bob, 'post', '/rooms/secret/leave').expect(204);
      await as(chat.bob, 'post', '/rooms/secret/join').expect(404);
    });

    it('stay closed after an invitation is turned down', async () => {
      await as(chat.ann, 'post', '/rooms/secret/invitations', {
        username: 'bob',
      });
      await as(chat.bob, 'delete', '/rooms/secret/invitations/me').expect(204);
      await as(chat.bob, 'post', '/rooms/secret/join').expect(404);
    });
  });

  describe('who is here', () => {
    beforeEach(() => makeRoom('general', [chat.bob]));

    it('updates when people connect and disconnect', async () => {
      const a = await enter(chat.ann);
      const change = () =>
        next(a.socket, 'online', (e: any) => e.username === 'bob');
      let arrives = change();
      const b = await enter(chat.bob);
      expect(await arrives).toEqual({
        room: 'general',
        username: 'bob',
        online: true,
        count: 2,
      });
      expect(b.joined.online.sort()).toEqual(['ann', 'bob']);

      // A second tab changes nothing.
      const changes = collect(a.socket, 'online');
      const tab = await enter(chat.bob);
      tab.socket.disconnect();
      await ask(a.socket, 'join', { room: 'general' });
      expect(changes).toEqual([]);

      arrives = change();
      b.socket.disconnect();
      expect(await arrives).toMatchObject({ online: false, count: 1 });
    });

    it('shows new members to people in the room', async () => {
      const { socket } = await enter(chat.ann);
      const arrives = next(socket, 'member');
      await enter(chat.cat);
      expect((await arrives).member).toMatchObject({
        user: { username: 'cat' },
        role: 'member',
        online: true,
      });
    });

    it('shows typing to the others only', async () => {
      const a = await enter(chat.ann);
      const b = await enter(chat.bob);
      const own = collect(a.socket, 'typing');
      const arrives = next(b.socket, 'typing');
      await ask(a.socket, 'typing', { room: 'general', typing: true });
      expect(await arrives).toEqual({
        room: 'general',
        username: 'ann',
        typing: true,
      });
      expect(own).toEqual([]);
    });

    it('shows a changed profile straight away, to people who share a room', async () => {
      const bob = await enter(chat.bob);
      const cat = await chat.t.connect(chat.cat.token);
      const strangers = collect(cat, 'profile');
      await send({ room: 'general', content: 'old message' });

      let arrives = next(bob.socket, 'profile');
      const picture = await as(chat.ann, 'put', '/users/me/avatar').attach(
        'image',
        PNG,
        'a.png',
      );
      expect(await arrives).toEqual(picture.body);

      arrives = next(bob.socket, 'profile');
      await as(chat.ann, 'patch', '/users/me', {
        name: '  Ann\u202E   Lee ',
        status: 'In a meeting',
        bio: 'I like tea',
      }).expect(200);
      expect(await arrives).toMatchObject({
        username: 'ann',
        name: 'Ann Lee',
        status: 'In a meeting',
      });
      const { messages } = (await get('/chat/general')).body;
      expect(messages[0]).toMatchObject({
        sender: 'ann',
        name: 'Ann Lee',
        avatar: picture.body.avatar,
      });
      expect(strangers).toEqual([]);
      const found = (await get('/users?q=lee', chat.cat)).body;
      expect(found.map((u: any) => u.username)).toEqual(['ann']);
      expect((await get('/users/ANN', chat.cat)).body.bio).toBe('I like tea');
    });
  });

  describe('seen', () => {
    beforeEach(async () => {
      await makeRoom('general', [chat.bob]);
      await makeRoom('other', [chat.bob]);
    });

    it('is shown live, saved, and never goes back', async () => {
      const a = await enter(chat.ann);
      const b = await enter(chat.bob);
      const say = async (content: string) =>
        (await ask(a.socket, 'message', { room: 'general', content })).message
          ._id as string;
      const [first, second] = [await say('1'), await say('2')];

      const arrives = next(a.socket, 'seen');
      await ask(b.socket, 'seen', { room: 'general', messageId: second });
      expect(await arrives).toEqual({
        room: 'general',
        username: 'bob',
        messageId: second,
      });
      await ask(b.socket, 'seen', { room: 'general', messageId: first });

      const again = await enter(chat.ann);
      expect(again.joined.readers).toEqual({ bob: second });
    });

    it('ignores messages from another room', async () => {
      const { body } = await send({ room: 'other', content: 'x' });
      const { socket } = await enter(chat.bob);
      await ask(socket, 'seen', { room: 'general', messageId: body._id });
      const again = await enter(chat.bob);
      expect(again.joined.readers).toEqual({});
    });
  });

  describe('room list', () => {
    it('shows the last message, people online, unread and mentions', async () => {
      await makeRoom('general', [chat.bob]);
      await makeRoom('other', [chat.bob]);
      await makeRoom('not-mine');
      const b = await enter(chat.bob);
      const { body: first } = await send({ room: 'general', content: 'one' });
      await ask(b.socket, 'seen', { room: 'general', messageId: first._id });
      await send({ room: 'general', content: 'hey @bob' });
      await send({ room: 'general', content: 'three' });
      await send({ room: 'general', content: 'mine' }, chat.bob);
      await send({ room: 'other', content: 'newest' });

      const { body } = await get('/rooms', chat.bob);
      expect(
        body.map((r: any) => [
          r.name,
          r.lastMessage.content,
          r.online,
          r.unread,
          r.mentions,
        ]),
      ).toEqual([
        ['other', 'newest', 1, 1, 0],
        ['general', 'mine', 1, 2, 1],
      ]);
    });

    it('does not count what was written before you joined', async () => {
      await makeRoom('general');
      await send({ room: 'general', content: 'old' });
      await as(chat.bob, 'post', '/rooms/general/join').expect(204);
      expect((await get('/rooms', chat.bob)).body[0].unread).toBe(0);
    });

    it('updates live for members in other rooms, and nobody else', async () => {
      await makeRoom('general', [chat.bob]);
      await makeRoom('other', [chat.bob]);
      const { socket } = await enter(chat.bob, 'other');
      const outsider = await chat.t.connect(chat.cat.token);
      const leaked = collect(outsider, 'room');
      const arrives = next(socket, 'room');
      await send({ room: 'general', content: 'news' });
      expect(await arrives).toMatchObject({
        name: 'general',
        lastMessage: { content: 'news' },
      });
      await ask(outsider, 'leave', { room: 'general' });
      expect(leaked).toEqual([]);
    });
  });
});
