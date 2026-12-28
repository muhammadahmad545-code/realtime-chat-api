import { ask, collect, next, useChat } from './helpers';

describe('message actions', () => {
  const { chat, as, get, send, enter, makeRoom } = useChat();
  const say = async (content: string, who = chat.ann, extra = {}) =>
    (await send({ room: 'general', content, ...extra }, who).expect(201)).body;
  const url = (message: { _id: string }, rest = '') =>
    `/chat/messages/${message._id}${rest}`;

  beforeEach(() => makeRoom('general', [chat.bob]));

  it('edits are shown live and marked', async () => {
    const message = await say('helo');
    const { socket } = await enter(chat.bob);
    const arrives = next(socket, 'message:update');
    await as(chat.ann, 'patch', url(message), { content: ' hello ' });
    expect(await arrives).toMatchObject({
      _id: message._id,
      content: 'hello',
      editedAt: expect.any(String),
    });
    await as(chat.ann, 'patch', url(message), { content: '  ' }).expect(400);
  });

  it('deleting removes the text everywhere, also from quotes and pins', async () => {
    const message = await say('secret @bob');
    const answer = await say('what?', chat.bob, { replyTo: message._id });
    expect(answer.replyTo).toMatchObject({
      sender: 'ann',
      content: 'secret @bob',
    });
    await as(chat.ann, 'put', url(message, '/pin'), { pinned: true });
    await as(chat.ann, 'delete', url(message)).expect(200);

    const all = await Promise.all(
      ['/chat/general', '/rooms/general/pins', '/rooms', '/notifications'].map(
        (path) => get(path, chat.bob),
      ),
    );
    expect(JSON.stringify(all.map((r) => r.body))).not.toContain('secret');
    const [first, second] = all[0].body.messages;
    expect(first).toMatchObject({ deleted: true, content: '', pinned: false });
    expect(second.replyTo).toMatchObject({ deleted: true, content: '' });
    await as(chat.ann, 'patch', url(message), { content: 'back' }).expect(404);
    // Someone was already writing an answer. It is sent without the quote.
    const late = await say('late', chat.ann, { replyTo: message._id });
    expect(late).toMatchObject({ content: 'late', replyTo: null });
  });

  it('admins can delete messages of members', async () => {
    const message = await say('spam', chat.bob);
    await as(chat.ann, 'delete', url(message)).expect(200);
  });

  it('nobody outside the room can see or change a message', async () => {
    const message = await say('hi');
    const outside = (
      method: 'patch' | 'delete' | 'post',
      rest = '',
      body?: object,
    ) => as(chat.cat, method, url(message, rest), body).expect(404);
    await outside('patch', '', { content: 'x' });
    await outside('delete');
    await outside('post', '/reactions', { emoji: '👍', on: true });
    await outside('post', '/report', {});
  });

  it('reactions count each person once and can be taken back', async () => {
    const message = await say('party?');
    const react = (who = chat.ann, emoji = '🎉', on = true) =>
      as(who, 'post', url(message, '/reactions'), { emoji, on });
    await Promise.all([react(), react(), react(chat.bob)]);
    const { body } = await react(chat.bob, '👨‍👩‍👧');
    expect(body.reactions.map((r: any) => [r.emoji, r.users.sort()])).toEqual([
      ['🎉', ['ann', 'bob']],
      ['👨‍👩‍👧', ['bob']],
    ]);
    const less = await react(chat.ann, '🎉', false);
    expect(less.body.reactions[0].users).toEqual(['bob']);
    await react(chat.ann, 'lol').expect(400);
    await react(chat.ann, '<b>').expect(400);
  });

  it('an answer never shows a message from another room', async () => {
    await makeRoom('other');
    const elsewhere = (await send({ room: 'other', content: 'x' })).body;
    const answer = await say('y', chat.ann, { replyTo: elsewhere._id });
    expect(answer.replyTo).toBeNull();
  });

  it('a name that is added later is told once', async () => {
    const message = await say('hi', chat.ann);
    const news = async () => (await get('/notifications', chat.bob)).body.items;
    expect(await news()).toHaveLength(0);
    for (const content of ['hi @bob', 'hi again @bob']) {
      await as(chat.ann, 'patch', url(message), { content }).expect(200);
    }
    expect(await news()).toMatchObject([
      { type: 'mention', text: 'hi again @bob' },
    ]);
  });

  it('search also finds poll answers and places', async () => {
    await say('Which film?', chat.ann, { pollOptions: ['Dune', 'Up'] });
    await say('Match', chat.ann, {
      eventAt: new Date(Date.now() + 3_600_000).toISOString(),
      eventPlace: 'Gaddafi Stadium',
    });
    for (const [q, content] of [
      ['dune', 'Which film?'],
      ['gaddafi', 'Match'],
    ]) {
      expect((await get(`/rooms/general/search?q=${q}`)).body).toMatchObject([
        { content },
      ]);
    }
  });

  it('pins are listed, the newest first, up to a limit', async () => {
    const [one, two] = [await say('one'), await say('two')];
    for (const message of [one, two]) {
      await as(chat.ann, 'put', url(message, '/pin'), { pinned: true });
    }
    const pins = async () =>
      (await get('/rooms/general/pins', chat.bob)).body.map(
        (m: any) => m.content,
      );
    expect(await pins()).toEqual(['two', 'one']);
    await as(chat.ann, 'put', url(two, '/pin'), { pinned: false });
    expect(await pins()).toEqual(['one']);
  });

  it('search finds text in this room only and treats it as plain text', async () => {
    await makeRoom('other');
    await say('Chai at 4pm (sharp)');
    await say('no tea');
    await send({ room: 'other', content: 'chai here' });
    const search = async (q: string) =>
      (await get(`/rooms/general/search?q=${encodeURIComponent(q)}`)).body.map(
        (m: any) => m.content,
      );
    expect(await search('CHAI')).toEqual(['Chai at 4pm (sharp)']);
    expect(await search('(sharp)')).toHaveLength(1);
    expect(await search('.*')).toEqual([]);
    await get('/rooms/general/search?q=a').expect(400);
    await get('/rooms/general/search?q=chai', chat.cat).expect(403);
  });

  describe('notifications', () => {
    it('come for mentions and answers, once each, never for yourself', async () => {
      const socket = await chat.t.connect(chat.bob.token);
      const arrives = next(socket, 'notification');
      const mine = await say('question', chat.bob);
      await say('hey @BOB, @ann, @cat and @nobody');
      expect(await arrives).toMatchObject({
        type: 'mention',
        room: 'general',
        from: { username: 'ann' },
      });
      await say('@bob answer', chat.ann, { replyTo: mine._id });
      await say('answer', chat.ann, { replyTo: mine._id });
      const { items, unread } = (await get('/notifications', chat.bob)).body;
      expect(items.map((n: any) => n.type)).toEqual([
        'reply',
        'mention',
        'mention',
      ]);
      expect(unread).toBe(3);
      expect((await get('/notifications')).body.items).toEqual([]);
      // Not in the room, so not told.
      expect((await get('/notifications', chat.cat)).body.items).toEqual([]);
    });

    it('are read together with the message, or all at once', async () => {
      const { socket } = await enter(chat.bob);
      const message = await say('@bob one');
      const cleared = next(socket, 'notifications');
      await ask(socket, 'seen', { room: 'general', messageId: message._id });
      await cleared;
      const unread = async () =>
        (await get('/notifications', chat.bob)).body.unread;
      expect(await unread()).toBe(0);
      await say('@bob two');
      expect(await unread()).toBe(1);
      await as(chat.bob, 'post', '/notifications/read').expect(204);
      expect(await unread()).toBe(0);
    });

    it('stay quiet for a room that is turned off', async () => {
      const { socket } = await enter(chat.bob);
      const got = collect(socket, 'notification');
      await as(chat.bob, 'patch', '/rooms/general/me', { notify: 'off' });
      await say('@bob hello?');
      expect((await get('/notifications', chat.bob)).body.items).toEqual([]);
      expect(got).toEqual([]);
      expect((await get('/rooms', chat.bob)).body[0].notify).toBe('off');
    });
  });
});
