import { getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Image } from '../src/images/image.schema';
import { ClockService } from '../src/later/clock.service';
import { Member } from '../src/rooms/rooms.schemas';
import { Status } from '../src/statuses/status.schema';
import { Account, ask, bearer, collect, next, PNG, useChat } from './helpers';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('lists, places, contacts and status', () => {
  const { chat, as, get, send, makeRoom, enter } = useChat();
  const model = <T>(name: string) =>
    chat.t.app.get<Model<T>>(getModelToken(name));
  const direct = async (from: Account, to: string) =>
    (await as(from, 'post', '/direct', { username: to })).body.name as string;
  const picture = async (who: Account) =>
    (
      await chat.t
        .http()
        .post('/chat/images')
        .set('Authorization', bearer(who))
        .attach('image', PNG, 'a.png')
    ).body.id as string;
  const statuses = async (who: Account) => (await get('/statuses', who)).body;

  describe('a list', () => {
    const items = ['Milk', '  Bread \n rolls '];
    const make = async () =>
      (
        await send({
          room: 'general',
          content: 'Shopping',
          listItems: items,
        }).expect(201)
      ).body;
    beforeEach(() => makeRoom('general', [chat.bob, chat.cat]));

    it('is ticked off by everyone together, live', async () => {
      const list = await make();
      expect(list.list.items.map((i: any) => i.text)).toEqual([
        'Milk',
        'Bread rolls',
      ]);
      const [milk] = list.list.items;
      const { socket } = await enter(chat.ann);
      const live = next(socket, 'message:update');
      const path = `/lists/${list._id}/items/${milk.id}`;
      await as(chat.bob, 'put', path, { done: true }).expect(200);
      expect((await live).list.items[0]).toMatchObject({
        by: 'ann',
        done: { username: 'bob', name: 'bob' },
      });
      // The first one stays the one who did it.
      const second = await as(chat.cat, 'put', path, { done: true });
      expect(second.body.list.items[0].done.username).toBe('bob');
      const back = await as(chat.cat, 'put', path, { done: false });
      expect(back.body.list.items[0].done).toBeNull();
    });

    it('ends with everything that several people ticked at once', async () => {
      const { _id, list } = await make();
      const { socket } = await enter(chat.ann);
      const shown = collect(socket, 'message:update');
      const [one, two] = list.items.map(
        (item: any) => `/lists/${_id}/items/${item.id}`,
      );
      await Promise.all([
        as(chat.bob, 'put', one, { done: true }),
        as(chat.cat, 'put', two, { done: true }),
        as(chat.ann, 'post', `/lists/${_id}/items`, { text: 'Eggs' }),
      ]);
      await wait(100);
      const { items } = shown.at(-1).list;
      expect(items.map((item: any) => !!item.done)).toEqual([
        true,
        true,
        false,
      ]);
    });

    it('is found by what is on it', async () => {
      const { _id } = await make();
      const { body } = await get('/rooms/general/search?q=bread');
      expect(JSON.stringify(body)).toContain(_id);
    });

    it('grows, and only shrinks by the right people', async () => {
      const { _id, list } = await make();
      const added = await as(chat.bob, 'post', `/lists/${_id}/items`, {
        text: ' Eggs ',
      }).expect(201);
      const eggs = added.body.list.items[2];
      expect(eggs).toMatchObject({ text: 'Eggs', by: 'bob', done: null });
      const drop = (who: Account, item: string) =>
        as(who, 'delete', `/lists/${_id}/items/${item}`);
      await drop(chat.cat, eggs.id).expect(403);
      await drop(chat.bob, list.items[0].id).expect(403);
      await drop(chat.bob, eggs.id).expect(200);
      await drop(chat.ann, list.items[0].id).expect(200);
      await drop(chat.ann, list.items[0].id).expect(400);
      await as(chat.bob, 'post', `/lists/${_id}/items`, { text: ' ' }).expect(
        400,
      );
    });

    it('is never longer than allowed, also when many add at once', async () => {
      const many = Array.from({ length: 48 }, (_, n) => `Thing ${n}`);
      const { _id } = (
        await send({ room: 'general', content: 'Long', listItems: many })
      ).body;
      const answers = await Promise.all(
        [1, 2, 3, 4, 5].map((n) =>
          as(chat.bob, 'post', `/lists/${_id}/items`, { text: `More ${n}` }),
        ),
      );
      expect(answers.filter(({ status }) => status === 201)).toHaveLength(2);
    });

    it('needs a name and something on it, and stands alone', async () => {
      const refuse = async (body: object, error: string) => {
        const res = await send({ room: 'general', ...body }).expect(400);
        expect(String(res.body.message)).toContain(error);
      };
      await refuse({ listItems: items }, 'A checklist needs a name');
      await refuse({ content: 'x', listItems: [] }, 'something on it');
      await refuse({ content: 'x', listItems: ['a', ' '] }, '1 to 120');
      await refuse(
        { content: 'x', listItems: ['a'], pollOptions: ['a', 'b'] },
        'is sent on its own',
      );
      const { _id } = await make();
      await as(chat.ann, 'patch', `/chat/messages/${_id}`, {
        content: 'New',
      }).expect(400);
      const res = await as(chat.ann, 'post', `/chat/messages/${_id}/forward`, {
        room: 'general',
      }).expect(400);
      expect(res.body.message).toBe('A checklist cannot be forwarded');
    });

    it('is closed to strangers, muted people and after deleting it', async () => {
      const { _id, list } = await make();
      const path = `/lists/${_id}/items/${list.items[0].id}`;
      const dan = await chat.t.register('dan');
      await as(dan, 'put', path, { done: true }).expect(404);
      await as(chat.ann, 'patch', '/rooms/general/members/cat', {
        muteMinutes: 5,
      }).expect(200);
      await as(chat.cat, 'put', path, { done: true }).expect(403);
      await as(chat.ann, 'delete', `/chat/messages/${_id}`).expect(200);
      await as(chat.bob, 'put', path, { done: true }).expect(404);
      const poll = await send({ room: 'general', content: 'Just a text' });
      await as(chat.bob, 'post', `/lists/${poll.body._id}/items`, {
        text: 'x',
      }).expect(400);
    });

    it('forgets the names of people who are gone', async () => {
      const { _id, list } = await make();
      await as(chat.bob, 'put', `/lists/${_id}/items/${list.items[0].id}`, {
        done: true,
      });
      await as(chat.bob, 'post', `/lists/${_id}/items`, { text: 'Eggs' });
      await as(chat.bob, 'post', '/users/me/delete', {
        password: 'correct horse',
      }).expect(204);
      const { body } = await get('/chat/general');
      expect(body.messages.at(-1).list.items).toMatchObject([
        { done: { username: '[deleted]', name: 'Deleted account' } },
        { done: null },
        { by: '[deleted]' },
      ]);
    });
  });

  it('sends a location about as exact as a metre, and passes it on', async () => {
    await makeRoom('general', [chat.bob]);
    const at = { lat: 31.520412345, lng: 74.358749999 };
    const { body } = await send({ room: 'general', ...at }).expect(201);
    expect(body.location).toEqual({ lat: 31.52041, lng: 74.35875 });
    const copy = await as(
      chat.bob,
      'post',
      `/chat/messages/${body._id}/forward`,
      { room: await direct(chat.bob, 'ann') },
    ).expect(201);
    expect(copy.body).toMatchObject({
      forwarded: true,
      location: body.location,
    });
    for (const wrong of [
      { lat: 91, lng: 0 },
      { lat: 1 },
      { lat: '1', lng: '2' },
      { ...at, content: 'Here' },
    ]) {
      await send({ room: 'general', ...wrong }).expect(400);
    }
    // Zero is a place too.
    await send({ room: 'general', lat: 0, lng: 0 }).expect(201);
  });

  it('sends a contact that stays up to date', async () => {
    await makeRoom('general', [chat.bob]);
    const { body } = await send({ room: 'general', contact: 'CAT' }).expect(
      201,
    );
    expect(body.contact).toMatchObject({ username: 'cat', name: 'cat' });
    await send({ room: 'general', contact: 'nobody-here' }).expect(404);
    await as(chat.cat, 'patch', '/users/me', { name: 'Cat K.' });
    const shown = async () =>
      (await get('/chat/general')).body.messages.at(-1).contact;
    expect(await shown()).toMatchObject({ name: 'Cat K.' });
    await as(chat.cat, 'post', '/users/me/delete', {
      password: 'correct horse',
    }).expect(204);
    // Someone else who takes the name later is not the one who was meant.
    await chat.t.register('cat');
    expect(await shown()).toMatchObject({ name: 'Deleted account' });
  });

  describe('a status', () => {
    const add = (body: object, who = chat.ann) =>
      as(who, 'post', '/statuses', body);

    it('is only for people its owner has written to', async () => {
      const room = await direct(chat.bob, 'ann');
      await send({ room, content: 'Hi, I am a stranger' }, chat.bob);
      await add({ text: 'On holiday', colour: 'violet' }).expect(201);
      expect(await statuses(chat.ann)).toMatchObject([
        { mine: true, items: [{ text: 'On holiday', seenBy: [] }] },
      ]);
      expect(await statuses(chat.bob)).toEqual([]);

      const { socket } = await enter(chat.bob, room);
      const news = next(socket, 'statuses');
      await send({ room, content: 'Hello' });
      await news;
      const [theirs] = await statuses(chat.bob);
      expect(theirs).toMatchObject({
        mine: false,
        user: { username: 'ann' },
        items: [
          { text: 'On holiday', colour: 'violet', seen: false, seenBy: null },
        ],
      });
      expect(await statuses(chat.cat)).toEqual([]);
      const { _id } = theirs.items[0];
      await as(chat.cat, 'post', `/statuses/${_id}/seen`).expect(404);
      await as(chat.bob, 'delete', `/statuses/${_id}`).expect(404);

      await as(chat.bob, 'post', `/statuses/${_id}/seen`).expect(204);
      await as(chat.bob, 'post', `/statuses/${_id}/seen`).expect(204);
      const [mine] = await statuses(chat.ann);
      expect(mine.items[0].seenBy).toHaveLength(1);
      expect(mine.items[0].seenBy[0].user.username).toBe('bob');
      expect((await statuses(chat.bob))[0].items[0].seen).toBe(true);

      await as(chat.ann, 'put', '/users/me/blocked/bob').expect(204);
      expect(await statuses(chat.bob)).toEqual([]);
      await as(chat.bob, 'post', `/statuses/${_id}/seen`).expect(404);
    });

    it('is not shown to someone who was only called', async () => {
      const room = await direct(chat.ann, 'bob');
      await add({ text: 'For friends' });
      const { socket } = await enter(chat.ann, room);
      const { id } = await ask(socket, 'call:start', { room, video: false });
      await ask(socket, 'call:end', { id });
      await wait(100);
      expect(await statuses(chat.bob)).toEqual([]);
      await model<Member>(Member.name).updateMany({}, { $unset: { wrote: 1 } });
      expect(await statuses(chat.bob)).toEqual([]);
    });

    it('knows who wrote in conversations from before there was a status', async () => {
      const room = await direct(chat.ann, 'bob');
      await send({ room, content: 'Old' });
      await model<Member>(Member.name).updateMany({}, { $unset: { wrote: 1 } });
      await add({ text: 'New here' }).expect(201);
      expect(await statuses(chat.bob)).toHaveLength(1);
      await add({ text: 'Me too' }, chat.bob).expect(201);
      expect(await statuses(chat.ann)).toHaveLength(1);
    });

    it('is answered in the conversation with its owner', async () => {
      const room = await direct(chat.ann, 'bob');
      await send({ room, content: 'Hi' });
      await makeRoom('general', [chat.bob]);
      await add({ text: 'New job!' });
      const statusId = (await statuses(chat.bob))[0].items[0]._id;
      const answer = { content: 'Congratulations', statusId };
      const { body } = await send({ room, ...answer }, chat.bob).expect(201);
      expect(body.about).toEqual({ text: 'New job!', hasImage: false });
      await send({ room: 'general', ...answer }, chat.bob).expect(400);
      await send({ room, ...answer }).expect(400);
      await send(
        { room: await direct(chat.cat, 'bob'), ...answer },
        chat.cat,
      ).expect(404);
    });

    it('goes after a day, with its picture', async () => {
      const room = await direct(chat.ann, 'bob');
      await send({ room, content: 'Hi' });
      const imageId = await picture(chat.ann);
      await add({ imageId, imageWidth: 1, imageHeight: 1 }).expect(201);
      await add({ imageId }).expect(400);
      const stolen = await picture(chat.bob);
      await add({ imageId: stolen }).expect(400);
      expect((await statuses(chat.bob))[0].items[0].image.id).toBe(imageId);

      const { socket } = await enter(chat.bob, room);
      await model<Status>(Status.name).updateMany(
        {},
        { expiresAt: new Date(Date.now() - 1000) },
      );
      expect(await statuses(chat.bob)).toEqual([]);
      const news = next(socket, 'statuses');
      await chat.t.app.get(ClockService).tick();
      await news;
      expect(await model<Status>(Status.name).countDocuments()).toBe(0);
      expect(
        await model<Image>(Image.name).countDocuments({ _id: imageId }),
      ).toBe(0);
    });

    it('goes with the account, and so does having looked at it', async () => {
      const room = await direct(chat.ann, 'bob');
      await send({ room, content: 'Hi' });
      await send({ room, content: 'Hi' }, chat.bob);
      await add({ text: 'Mine' });
      await add({ text: 'Bob’s' }, chat.bob);
      const { _id } = (await statuses(chat.bob))[1].items[0];
      await as(chat.bob, 'post', `/statuses/${_id}/seen`).expect(204);
      const { socket } = await enter(chat.ann, room);
      const news = next(socket, 'statuses');
      await as(chat.bob, 'post', '/users/me/delete', {
        password: 'correct horse',
      }).expect(204);
      await news;
      expect(await statuses(chat.ann)).toMatchObject([
        { mine: true, items: [{ seenBy: [] }] },
      ]);
      expect(await model<Status>(Status.name).countDocuments()).toBe(1);
    });

    it('refuses empty and endless ones', async () => {
      await add({ text: '   ' }).expect(400);
      await add({ text: 'x'.repeat(301) }).expect(400);
      await add({ text: 'x', colour: '"><b>' }).expect(400);
      for (let n = 0; n < 10; n++) await add({ text: `${n}` });
      await add({ text: 'one more' }).expect(429);
    });
  });

  describe('your own lists and looks of a chat', () => {
    const mine = (body: object, who = chat.ann, room = 'general') =>
      as(who, 'patch', `/rooms/${room}/me`, body);
    beforeEach(() => makeRoom('general', [chat.bob]));

    it('are yours alone, and one name is one list', async () => {
      const { socket } = await enter(chat.bob);
      const others = collect(socket, 'rooms');
      await mine({
        lists: [' Work ', 'Family'],
        colour: 'violet',
        sound: 'bell',
      });
      const [room] = (await get('/rooms')).body;
      expect(room).toMatchObject({
        lists: ['Work', 'Family'],
        colour: 'violet',
        backdrop: '',
        sound: 'bell',
      });
      expect((await get('/rooms', chat.bob)).body[0]).toMatchObject({
        lists: [],
        colour: '',
        sound: '',
      });
      await wait(100);
      expect(others).toHaveLength(0);

      await makeRoom('second');
      await mine({ lists: ['WORK'] }, chat.ann, 'second');
      expect((await get('/rooms/second')).body.lists).toEqual(['Work']);
      await mine({ sound: '../bell' }).expect(400);
      await mine({ lists: [], colour: '', backdrop: 'dots', sound: '' });
      expect((await get('/rooms/general')).body).toMatchObject({
        lists: [],
        colour: '',
        backdrop: 'dots',
        sound: '',
      });
    });

    const list = (body: object) => as(chat.ann, 'put', '/users/me/lists', body);
    const listsOf = async (room: string) =>
      (await get(`/rooms/${room}`)).body.lists as string[];

    it('can be made, renamed and deleted in one go', async () => {
      await makeRoom('second');
      const rooms = ['general', 'second', 'not-mine'];
      await list({ name: 'work', rooms }).expect(204);
      expect(await listsOf('second')).toEqual(['work']);
      // Also when only the size of a letter changes.
      await list({ name: 'Work', before: 'work', rooms: ['second'] });
      expect(await listsOf('second')).toEqual(['Work']);
      expect(await listsOf('general')).toEqual([]);
      await list({ name: 'WORK', rooms: ['general'] }).expect(409);
      await list({ name: ' ', rooms: ['general'] }).expect(400);
      await list({ name: 'Job', before: 'Work', rooms: ['general', 'second'] });
      expect(await listsOf('general')).toEqual(['Job']);
      expect((await get('/rooms', chat.bob)).body[0].lists).toEqual([]);
      await list({ name: 'Job', before: 'Job', rooms: [] }).expect(204);
      expect(await listsOf('general')).toEqual([]);
    });

    it('do not come back with a chat that was deleted', async () => {
      await list({ name: 'Work', rooms: ['general'] });
      await as(chat.ann, 'post', '/rooms/general/clear');
      expect(await listsOf('general')).toEqual([]);
    });

    it('have limits', async () => {
      await mine({ lists: ['a', 'A'] }).expect(400);
      await mine({ lists: ['  '] }).expect(400);
      await mine({ lists: ['x'.repeat(25)] }).expect(400);
      await mine({ lists: ['1', '2', '3', '4', '5', '6'] }).expect(400);
      await mine({ colour: 'red;background:url(x)' }).expect(400);
      const { username } = chat.ann;
      await model<Member>(Member.name).updateOne(
        { room: 'general', username },
        { lists: Array.from({ length: 20 }, (_, n) => `List ${n}`) },
      );
      await makeRoom('second');
      await mine({ lists: ['One more'] }, chat.ann, 'second').expect(400);
      await mine({ lists: ['list 3'] }, chat.ann, 'second');
      expect((await get('/rooms/second')).body.lists).toEqual(['List 3']);
      // With all of them in use, one can still get another name.
      await list({ name: 'One more', rooms: ['second'] }).expect(400);
      await list({ name: 'Other', before: 'List 3', rooms: ['second'] });
      expect(await listsOf('second')).toEqual(['Other']);
      await makeRoom('third');
      await mine(
        { lists: ['1', '2', '3', '4', '5'] },
        chat.ann,
        'third',
      ).expect(400);
    });
  });
});
