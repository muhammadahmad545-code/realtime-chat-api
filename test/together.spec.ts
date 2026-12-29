import { boardAfter, isPossible, winningLine } from '../src/games/rules';
import { ClockService } from '../src/later/clock.service';
import { Account, ask, collect, next, PASSWORD, PNG, useChat } from './helpers';

const { chat, as, get, send, makeRoom, enter } = useChat();

const openWith = async (who: Account, other: string) => {
  const res = await as(who, 'post', '/direct', { username: other });
  return res.body.name as string;
};
const history = async (room: string, who = chat.ann) =>
  (await get(`/chat/${room}`, who)).body;
const move = (who: Account, id: string, place: number, turn: number) =>
  as(who, 'post', `/games/${id}/moves`, { place, turn });

describe('the rules', () => {
  it('finds a line in every direction and nothing around the edge', () => {
    const won = (kind: 'three' | 'four', moves: number[]) =>
      winningLine(kind, boardAfter(kind, moves));
    expect(won('three', [0, 3, 1, 4, 2])).toEqual([0, 1, 2]);
    expect(won('three', [0, 1, 3, 2, 6])).toEqual([0, 3, 6]);
    expect(won('three', [0, 1, 4, 2, 8])).toEqual([0, 4, 8]);
    expect(won('three', [2, 0, 4, 1, 6])).toEqual([2, 4, 6]);
    // 2 and 3 are next to each other in the list, but not on the board.
    expect(won('three', [1, 0, 2, 4, 3])).toEqual([]);
    expect(won('four', [0, 1, 0, 1, 0, 1, 0])).toHaveLength(4);
    expect(won('four', [0, 0, 1, 1, 2, 2, 3])).toEqual([35, 36, 37, 38]);
    expect(won('four', [0, 1, 1, 2, 2, 3, 2, 3, 3, 6, 3])).toHaveLength(4);
    expect(won('four', [6, 5, 5, 4, 4, 3, 4, 3, 3, 0, 3])).toHaveLength(4);
  });

  it('lets a column of four in a row fill up', () => {
    const full = [2, 2, 2, 2, 2, 2];
    expect(isPossible('four', full.slice(1), 2)).toBe(true);
    expect(isPossible('four', full, 2)).toBe(false);
    expect(isPossible('four', [], 7)).toBe(false);
  });
});

describe('games', () => {
  const start = async (room: string, game = 'three', who = chat.ann) =>
    (await send({ room, game }, who).expect(201)).body._id as string;

  it('is played by the one who asked and the first who answers', async () => {
    const { ann, bob, cat } = chat;
    await makeRoom('general', [bob, cat]);
    const { socket } = await enter(cat);
    const id = await start('general');
    await move(ann, id, 0, 0).expect(400);

    const seen = next(socket, 'message:update');
    const first = await move(bob, id, 4, 0).expect(200);
    expect(first.body.game).toMatchObject({ moves: 1, turn: 0, end: null });
    expect(first.body.game.players.map((p: any) => p.username)).toEqual([
      'ann',
      'bob',
    ]);
    expect(first.body.game.board[4]).toBe(1);
    expect((await seen).game.moves).toBe(1);

    await move(cat, id, 0, 1).expect(400);
    await move(bob, id, 0, 1).expect(400);
    await move(ann, id, 4, 1).expect(400);
    await move(ann, id, 0, 0).expect(409);
    await move(ann, id, 9, 1).expect(400);

    await move(ann, id, 0, 1).expect(200);
    await move(bob, id, 3, 2).expect(200);
    await move(ann, id, 1, 3).expect(200);
    const last = await move(bob, id, 5, 4).expect(200);
    expect(last.body.game).toMatchObject({
      end: 'won',
      winner: 'bob',
      line: [3, 4, 5],
      turn: null,
    });
    await move(ann, id, 2, 5).expect(400);
    await as(ann, 'post', `/games/${id}/give-up`).expect(400);
  });

  it('gives the game to one person when two answer at once', async () => {
    const { bob, cat } = chat;
    await makeRoom('general', [bob, cat]);
    const id = await start('general');
    const both = await Promise.all([move(bob, id, 0, 0), move(cat, id, 1, 0)]);
    expect(both.map((res) => res.status).sort()).not.toEqual([200, 200]);
    const [message] = (await history('general')).messages;
    expect(message.game.moves).toBe(1);
    expect(message.game.players).toHaveLength(2);
  });

  it('ends without a winner when the board is full', async () => {
    const { ann, bob } = chat;
    await makeRoom('general', [bob]);
    const id = await start('general');
    const moves = [0, 1, 2, 4, 3, 5, 7, 6, 8];
    let game: any;
    for (const [n, place] of moves.entries()) {
      const who = n % 2 ? ann : bob;
      game = (await move(who, id, place, n).expect(200)).body.game;
    }
    expect(game).toMatchObject({ end: 'draw', winner: null, line: [] });
  });

  it('tells the other player, unless they turned the chat off', async () => {
    const { ann, bob } = chat;
    await makeRoom('general', [bob]);
    const socket = await chat.t.connect(ann.token);
    await next(socket, 'ready');
    const id = await start('general', 'four');
    const news = next(socket, 'game');
    await move(bob, id, 3, 0).expect(200);
    expect(await news).toMatchObject({
      room: 'general',
      messageId: id,
      title: 'bob, four in a row',
      text: 'It is your turn',
    });
    await as(ann, 'patch', '/rooms/general/me', { notify: 'off' });
    const later = collect(socket, 'game');
    await move(ann, id, 3, 1).expect(200);
    await move(bob, id, 3, 2).expect(200);
    await get('/rooms').expect(200);
    expect(later).toEqual([]);
  });

  it('can be given up or taken back', async () => {
    const { ann, bob, cat } = chat;
    await makeRoom('general', [bob, cat]);
    const id = await start('general');
    await as(bob, 'post', `/games/${id}/give-up`).expect(400);
    await move(bob, id, 0, 0).expect(200);
    const over = await as(ann, 'post', `/games/${id}/give-up`).expect(200);
    expect(over.body.game).toMatchObject({ end: 'stopped', winner: 'bob' });

    // Also by someone who was muted, or the other one would wait for ever.
    const last = await start('general');
    await move(bob, last, 0, 0).expect(200);
    await as(ann, 'patch', '/rooms/general/members/bob', { muteMinutes: 60 });
    await move(bob, last, 1, 2).expect(403);
    await as(bob, 'post', `/games/${last}/give-up`).expect(200);
    await as(ann, 'patch', '/rooms/general/members/bob', { muteMinutes: 0 });

    const offer = await start('general');
    const back = await as(ann, 'post', `/games/${offer}/give-up`).expect(200);
    expect(back.body.game).toMatchObject({ end: 'stopped', winner: null });
    await move(bob, offer, 0, 0).expect(400);
  });

  it('keeps strangers, muted and blocked people out', async () => {
    const { ann, bob, cat } = chat;
    await makeRoom('general', [bob]);
    const id = await start('general');
    await move(cat, id, 0, 0).expect(404);
    await as(ann, 'patch', '/rooms/general/members/bob', {
      muteMinutes: 60,
    }).expect(200);
    await move(bob, id, 0, 0).expect(403);

    const room = await openWith(ann, 'cat');
    const other = await start(room);
    await move(cat, other, 0, 0).expect(200);
    await as(cat, 'put', '/users/me/blocked/ann').expect(204);
    await move(ann, other, 1, 1).expect(403);
  });

  it('is not for a chat with yourself, and is neither forwarded nor edited', async () => {
    const { ann, bob } = chat;
    const mine = await openWith(ann, 'ann');
    await send({ room: mine, game: 'three' }).expect(400);
    await makeRoom('general', [bob]);
    await send({ room: 'general', game: 'chess' }).expect(400);
    await send({ room: 'general', game: 'three', content: 'x' }).expect(400);
    const id = await start('general');
    await as(ann, 'post', `/chat/messages/${id}/forward`, {
      room: mine,
    }).expect(400);
    await as(ann, 'patch', `/chat/messages/${id}`, { content: 'x' }).expect(
      400,
    );
    const { body } = await get('/rooms', bob);
    expect(body[0].lastMessage.game.kind).toBe('three');
  });

  it('is over when a player leaves or is removed', async () => {
    const { ann, bob, cat } = chat;
    await makeRoom('general', [bob, cat]);
    const { socket } = await enter(ann);
    const running = await start('general');
    await move(bob, running, 0, 0).expect(200);
    const offer = (await send({ room: 'general', game: 'three' }, cat)).body;
    const stopped = next(socket, 'message:update');
    await as(bob, 'post', '/rooms/general/leave').expect(204);
    expect((await stopped).game).toMatchObject({
      end: 'stopped',
      winner: null,
    });
    await as(ann, 'delete', '/rooms/general/members/cat').expect(204);
    await move(ann, offer._id, 0, 0).expect(400);
  });

  it('brings no news from someone you blocked', async () => {
    const { ann, bob } = chat;
    await makeRoom('general', [bob]);
    const socket = await chat.t.connect(ann.token);
    await next(socket, 'ready');
    await as(ann, 'put', '/users/me/blocked/bob').expect(204);
    const news = collect(socket, 'game');
    await move(bob, await start('general'), 0, 0).expect(200);
    await get('/rooms').expect(200);
    expect(news).toEqual([]);
  });

  it('is over when a player deletes their account', async () => {
    const { ann, bob } = chat;
    await makeRoom('general', [bob]);
    const id = await start('general');
    await move(bob, id, 0, 0).expect(200);
    await as(bob, 'post', '/users/me/delete', { password: PASSWORD });
    const [message] = (await history('general')).messages;
    expect(message.game).toMatchObject({ end: 'stopped', winner: null });
    expect(JSON.stringify(message)).not.toContain('"bob"');
    await move(ann, id, 1, 1).expect(400);
  });
});

describe('bills', () => {
  const bill = (extra: object = {}) => ({
    room: 'general',
    content: 'Dinner',
    billAmount: 10_000,
    billCurrency: 'PKR',
    billPeople: ['ann', 'bob', 'cat'],
    ...extra,
  });
  /** By the place in the list of people, as in `bill` above. */
  const paid = (who: Account, id: string, share: number, yes = true) =>
    as(who, 'put', `/bills/${id}/paid`, { share, paid: yes });

  it('divides everything, and the payer has paid already', async () => {
    const { bob, cat } = chat;
    await makeRoom('general', [bob, cat]);
    const { body } = await send(bill()).expect(201);
    const { shares, amount, currency } = body.bill;
    expect({ amount, currency }).toEqual({ amount: 10_000, currency: 'PKR' });
    expect(shares.map((s: any) => s.amount)).toEqual([3334, 3333, 3333]);
    expect(shares.map((s: any) => s.paid)).toEqual([true, false, false]);
    const news = await get('/notifications', bob);
    expect(JSON.stringify(news.body)).toContain('Bill: Dinner');
    expect(news.body.items[0].type).toBe('bill');
  });

  it('is marked by the person or by the payer, and by nobody else', async () => {
    const { ann, bob, cat } = chat;
    await makeRoom('general', [bob, cat]);
    const { _id } = (await send(bill())).body;
    await paid(bob, _id, 2).expect(403);
    await paid(ann, _id, 0, false).expect(400);
    await paid(ann, _id, 3).expect(400);
    const { socket } = await enter(cat);
    const seen = next(socket, 'message:update');
    await paid(bob, _id, 1).expect(200);
    expect((await seen).bill.shares[1].paid).toBe(true);
    await paid(bob, _id, 1).expect(200);
    const res = await paid(ann, _id, 2).expect(200);
    expect(res.body.bill.shares.every((s: any) => s.paid)).toBe(true);
    const back = await paid(ann, _id, 2, false).expect(200);
    expect(back.body.bill.shares[2].paid).toBe(false);
  });

  it('can be paid by someone else', async () => {
    const { ann, bob, cat } = chat;
    await makeRoom('general', [bob, cat]);
    const people = ['ann', 'cat'];
    const res = await send(bill({ billPaidBy: 'bob', billPeople: people }));
    const { _id } = res.body;
    expect(res.body.bill.payer.username).toBe('bob');
    expect(res.body.bill.shares.map((s: any) => s.paid)).toEqual([
      false,
      false,
    ]);
    const news = await get('/notifications', bob);
    expect(JSON.stringify(news.body)).toContain('Bill: Dinner');
    expect(news.body.items[0].type).toBe('bill');
    const open = async (who: Account) => (await get('/bills', who)).body.length;
    expect([await open(ann), await open(bob), await open(cat)]).toEqual([
      1, 1, 1,
    ]);
    // Writing the bill down gives no say over the money of others.
    await paid(ann, _id, 1).expect(403);
    await paid(ann, _id, 0).expect(200);
    await paid(bob, _id, 1).expect(200);
    await paid(bob, _id, 2).expect(400);
    expect([await open(ann), await open(bob), await open(cat)]).toEqual([
      0, 0, 0,
    ]);
    // Nobody can pay someone back who is gone.
    await send(bill({ billPaidBy: 'bob', billPeople: people })).expect(201);
    await as(bob, 'post', '/users/me/delete', { password: PASSWORD });
    const { messages } = await history('general');
    expect(JSON.stringify(messages)).not.toContain('"bob"');
    expect([await open(ann), await open(cat)]).toEqual([0, 0]);
  });

  it('can be waiting to be paid by everyone', async () => {
    const { ann, bob, cat } = chat;
    await makeRoom('general', [bob, cat]);
    const res = await send(bill({ billPaidBy: '' })).expect(201);
    const { _id } = res.body;
    expect(res.body.bill.payer).toBeNull();
    expect(res.body.bill.shares.some((s: any) => s.paid)).toBe(false);
    const open = async (who: Account) => (await get('/bills', who)).body.length;
    expect([await open(ann), await open(bob)]).toEqual([1, 1]);
    await paid(bob, _id, 0).expect(403);
    await paid(ann, _id, 0).expect(200);
    await paid(bob, _id, 1).expect(200);
    expect([await open(ann), await open(bob), await open(cat)]).toEqual([
      0, 0, 1,
    ]);
    // Whoever made it can help the others.
    await paid(ann, _id, 2).expect(200);
    await paid(ann, _id, 0, false).expect(200);
  });

  it('refuses what makes no sense', async () => {
    const { ann, bob } = chat;
    await makeRoom('general', [bob]);
    for (const extra of [
      { billPaidBy: 'cat' },
      { billPaidBy: 'bob', billPeople: ['bob'] },
      { billPaidBy: '', billPeople: ['bob'] },
      { billPeople: ['ann', 'bob', 'cat'] },
      { billPeople: ['ann'] },
      { billPeople: ['bob', 'bob'] },
      { billPeople: [] },
      { billPeople: undefined },
      { billAmount: 0 },
      { billAmount: 1.5 },
      { billAmount: 1, billPeople: ['ann', 'bob'] },
      { billCurrency: 'rupees' },
      { billCurrency: undefined },
      { content: '' },
    ]) {
      const sent = { ...bill({ billPeople: ['ann', 'bob'] }), ...extra };
      await send(sent).expect(400);
    }
    const { _id } = (await send(bill({ billPeople: ['bob'] }))).body;
    await as(ann, 'patch', `/chat/messages/${_id}`, { content: 'x' }).expect(
      400,
    );
  });

  it('lists what is still open for both sides, until it is paid', async () => {
    const { ann, bob, cat } = chat;
    const room = await openWith(ann, 'bob');
    const people = ['ann', 'bob'];
    const { _id } = (await send(bill({ room, billPeople: people }))).body;
    const open = async (who: Account) => (await get('/bills', who)).body;
    expect((await open(ann))[0].message._id).toBe(_id);
    expect((await open(bob))[0].room.person.username).toBe('ann');
    expect(await open(cat)).toEqual([]);
    await paid(bob, _id, 1).expect(200);
    expect(await open(ann)).toEqual([]);
    expect(await open(bob)).toEqual([]);
  });

  it('can be settled after blocking, and after an account was deleted', async () => {
    const { ann, bob } = chat;
    const room = await openWith(ann, 'bob');
    const people = ['ann', 'bob'];
    const { _id } = (await send(bill({ room, billPeople: people }))).body;
    await as(ann, 'put', '/users/me/blocked/bob').expect(204);
    await paid(bob, _id, 1).expect(200);
    await paid(ann, _id, 1, false).expect(200);
    await as(bob, 'post', '/users/me/delete', { password: PASSWORD });
    await paid(ann, _id, 1).expect(200);
    expect((await get('/bills')).body).toEqual([]);
  });

  it('stays in a chat with disappearing messages until it is paid', async () => {
    const { ann, bob } = chat;
    const room = await openWith(ann, 'bob');
    await as(ann, 'put', `/rooms/${room}/timer`, { hours: 24 });
    expect((await send({ room, content: 'x' })).body.expiresAt).toBeTruthy();
    const people = ['ann', 'bob'];
    const { body } = await send(bill({ room, billPeople: people }));
    expect(body.expiresAt).toBeNull();
    const done = await paid(bob, body._id, 1).expect(200);
    expect(Date.parse(done.body.expiresAt)).toBeGreaterThan(Date.now());
    expect((await history(room)).messages[1].expiresAt).toBe(
      done.body.expiresAt,
    );
    const back = await paid(ann, body._id, 1, false).expect(200);
    expect(back.body.expiresAt).toBeNull();
  });

  it('stays when it is older than the disappearing messages', async () => {
    const { ann, bob } = chat;
    const room = await openWith(ann, 'bob');
    const people = ['ann', 'bob'];
    const { body } = await send(bill({ room, billPeople: people }));
    await as(ann, 'put', `/rooms/${room}/timer`, { hours: 24 });
    const done = await paid(bob, body._id, 1).expect(200);
    expect(done.body.expiresAt).toBeNull();
  });

  it('tells two deleted accounts apart', async () => {
    const { ann, bob, cat } = chat;
    await makeRoom('general', [bob, cat]);
    const { _id } = (await send(bill())).body;
    const { socket } = await enter(ann);
    const changed = next(socket, 'messages:changed');
    for (const who of [bob, cat]) {
      await as(who, 'post', '/users/me/delete', { password: PASSWORD });
    }
    expect(await changed).toEqual({ room: 'general' });
    const { body } = await paid(ann, _id, 2).expect(200);
    expect(body.bill.shares.map((s: any) => s.paid)).toEqual([
      true,
      false,
      true,
    ]);
  });

  it('keeps no name of a deleted account', async () => {
    const { ann, bob, cat } = chat;
    await makeRoom('general', [bob, cat]);
    await send(bill()).expect(201);
    await as(bob, 'post', '/users/me/delete', { password: PASSWORD });
    const [message] = (await history('general', ann)).messages;
    expect(JSON.stringify(message)).not.toContain('"bob"');
    expect(message.bill.shares).toHaveLength(3);
  });
});

describe('pictures to look at once', () => {
  const picture = async () =>
    (
      await as(chat.ann, 'post', '/chat/images')
        .attach('image', PNG, 'a.png')
        .expect(201)
    ).body.id as string;
  const sendOnce = async (room: string) => {
    const imageId = await picture();
    const { body } = await send({ room, imageId, once: true }).expect(201);
    return { imageId, id: body._id as string, body };
  };
  const open = (who: Account, id: string) =>
    as(who, 'post', `/chat/messages/${id}/open`);

  it('is shown to the other person and then deleted for good', async () => {
    const { ann, bob, cat, t } = chat;
    const room = await openWith(ann, 'bob');
    const { imageId, id, body } = await sendOnce(room);
    expect(body).toMatchObject({ image: null, once: { opened: false } });
    for (const path of [
      `/chat/${room}`,
      '/rooms',
      `/rooms/${room}/shared?kind=pictures`,
    ]) {
      const res = await get(path, bob);
      expect(JSON.stringify(res.body)).not.toContain(imageId);
    }
    await open(cat, id).expect(404);
    await open(ann, id).expect(400);

    const { socket } = await enter(ann, room);
    const seen = next(socket, 'message:update');
    const res = await open(bob, id).expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(Buffer.compare(res.body, PNG)).toBe(0);
    expect(res.headers.etag).toBeUndefined();
    expect((await seen).once).toEqual({
      opened: true,
      openUntil: expect.any(String),
    });

    // Once more in case it did not arrive, and never after that minute.
    await open(bob, id).expect(200);
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 61_000);
    try {
      await t.app.get(ClockService).tick();
    } finally {
      clock.mockRestore();
    }
    await open(bob, id).expect(400);
    await t.http().get(`/images/${imageId}`).expect(404);
    expect((await history(room)).messages[0].once).toEqual({
      opened: true,
      openUntil: null,
    });
  });

  it('is only for a chat with one other person', async () => {
    const { ann, bob } = chat;
    await makeRoom('general', [bob]);
    const imageId = await picture();
    await send({ room: 'general', imageId, once: true }).expect(400);
    const mine = await openWith(ann, 'ann');
    await send({ room: mine, imageId, once: true }).expect(400);
    const room = await openWith(ann, 'bob');
    await send({ room, content: 'x', once: true }).expect(400);
    // None of these used the picture up.
    const { body } = await send({ room, imageId, once: true }).expect(201);
    for (const who of [ann, bob]) {
      await as(who, 'post', `/chat/messages/${body._id}/forward`, {
        room: mine,
      }).expect(400);
    }
    const quote = await send({ room, content: 'x', replyTo: body._id }, bob);
    expect(JSON.stringify(quote.body)).not.toContain(imageId);
    expect(quote.body.replyTo).toMatchObject({ once: true, hasImage: false });
  });

  it('goes when its message is deleted unopened', async () => {
    const { ann, bob, t } = chat;
    const room = await openWith(ann, 'bob');
    const { imageId, id } = await sendOnce(room);
    await as(ann, 'delete', `/chat/messages/${id}`).expect(200);
    await open(bob, id).expect(404);
    await t.http().get(`/images/${imageId}`).expect(404);
  });
});

it('answers over the live connection as well', async () => {
  const { bob } = chat;
  await makeRoom('general', [bob]);
  const { socket } = await enter(bob);
  const reply = await ask(socket, 'message', { room: 'general', game: 'four' });
  expect(reply.message.game).toMatchObject({ kind: 'four', moves: 0, turn: 1 });
});
