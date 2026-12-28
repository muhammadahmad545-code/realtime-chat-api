import { getModelToken } from '@nestjs/mongoose';
import { createDecipheriv, createECDH, createHmac, randomBytes } from 'crypto';
import { Model } from 'mongoose';
import * as webPush from 'web-push';
import { Message } from '../src/chat/chat.schemas';
import { ClockService } from '../src/later/clock.service';
import { isPushAddress } from '../src/push/push.dto';
import { Note, PushService } from '../src/push/push.service';
import { Reminder } from '../src/reminders/reminder.schema';
import { Account, collect, next, PASSWORD, useChat } from './helpers';

const inMinutes = (minutes: number) =>
  new Date(Date.now() + minutes * 60_000).toISOString();

describe('events, reminders and notifications while the website is closed', () => {
  const { chat, as, get, send, makeRoom, enter } = useChat();
  beforeEach(() => makeRoom('general', [chat.bob]));

  const say = async (content: string, who = chat.ann, room = 'general') =>
    (await send({ room, content }, who).expect(201)).body;
  const model = <T>(name: string) =>
    chat.t.app.get<Model<T>>(getModelToken(name));
  /** Twice, because one that already runs may have looked before the change. */
  const tick = async () => {
    const clock = chat.t.app.get(ClockService);
    await clock.tick();
    await clock.tick();
  };
  const inbox = async (who: Account) =>
    (await get('/notifications', who).expect(200)).body.items;
  const direct = async () =>
    (await as(chat.ann, 'post', '/direct', { username: 'bob' })).body.name;

  describe('events', () => {
    const plan = (body: object = {}, who = chat.ann) =>
      send(
        {
          room: 'general',
          content: 'Dinner',
          eventAt: inMinutes(120),
          eventPlace: 'At the station',
          ...body,
        },
        who,
      );
    const answer = (id: string, body: object, who = chat.bob) =>
      as(who, 'put', `/events/${id}/answer`, body);

    it('collect one answer per person, which can change, live', async () => {
      const { socket } = await enter(chat.ann);
      const { body } = await plan().expect(201);
      expect(body).toMatchObject({
        content: 'Dinner',
        event: {
          place: 'At the station',
          cancelled: false,
          answers: { going: ['ann'], maybe: [], no: [] },
        },
      });
      const update = next(socket, 'message:update');
      await answer(body._id, { answer: 'maybe' }).expect(200);
      expect((await update).event.answers).toEqual({
        going: ['ann'],
        maybe: ['bob'],
        no: [],
      });
      await Promise.all(
        ['going', 'no', 'going', 'maybe'].map((a) =>
          answer(body._id, { answer: a }).expect(200),
        ),
      );
      const now = await answer(body._id, { answer: 'no' }).expect(200);
      expect(now.body.event.answers).toEqual({
        going: ['ann'],
        maybe: [],
        no: ['bob'],
      });
      const none = await answer(body._id, {}).expect(200);
      expect(none.body.event.answers.no).toEqual([]);
    });

    it('need a name and a time that is still to come', async () => {
      await plan({ content: '  ' }).expect(400);
      await plan({ eventAt: inMinutes(-5) }).expect(400);
      await plan({ eventAt: inMinutes(400 * 24 * 60) }).expect(400);
      await plan({ eventAt: 'tomorrow' }).expect(400);
      await plan({ eventAt: null }).expect(400);
      await plan({ eventAt: undefined }).expect(400);
      await plan({ eventPlace: 'x'.repeat(501) }).expect(400);
      // A link from a map.
      await plan({ eventPlace: 'x'.repeat(500) }).expect(201);
      await plan({ pollOptions: ['a', 'b'] }).expect(400);
      const { body } = await plan({ eventPlace: undefined }).expect(201);
      expect(body.event.place).toBe('');
      const text = await say('No event');
      await answer(text._id, { answer: 'going' }).expect(400);
      await answer(body._id, { answer: 'never' }).expect(400);
    });

    it('are only for people in the chat who may write', async () => {
      const { body } = await plan().expect(201);
      await answer(body._id, { answer: 'going' }, chat.cat).expect(404);
      await get('/rooms/general/events', chat.cat).expect(403);
      expect((await get('/events', chat.cat)).body).toEqual([]);
      await as(chat.ann, 'patch', '/rooms/general/members/bob', {
        muteMinutes: 60,
      }).expect(200);
      await answer(body._id, { answer: 'going' }).expect(403);
    });

    it('are listed soonest first, in one chat or all', async () => {
      const name = await direct();
      await plan({ content: 'Later', eventAt: inMinutes(300) }).expect(201);
      await plan({ content: 'Soon', room: name }, chat.bob).expect(201);
      const gone = (await plan({ content: 'Off' }).expect(201)).body;
      await as(chat.ann, 'post', `/events/${gone._id}/cancel`).expect(200);
      const all = (await get('/events').expect(200)).body;
      expect(all.map((e: any) => e.message.content)).toEqual(['Soon', 'Later']);
      expect(all[0].room.person.username).toBe('bob');
      const one = (await get('/rooms/general/events', chat.bob)).body;
      expect(one.map((e: any) => e.message.content)).toEqual(['Later']);
    });

    it('can be cancelled by their maker or an admin, and people are told', async () => {
      const { body } = await plan({}, chat.bob).expect(201);
      const other = (await plan().expect(201)).body;
      await as(chat.bob, 'post', `/events/${other._id}/cancel`).expect(403);
      await answer(body._id, { answer: 'going' }, chat.ann).expect(200);
      await as(chat.ann, 'post', `/events/${body._id}/cancel`).expect(200);
      const again = await as(chat.bob, 'post', `/events/${body._id}/cancel`);
      expect(again.body.event.cancelled).toBe(true);
      expect(await inbox(chat.bob)).toMatchObject([
        { type: 'event', text: 'This event was cancelled: Dinner' },
      ]);
      expect(await inbox(chat.ann)).toEqual([]);
      await answer(body._id, { answer: 'no' }).expect(400);
    });

    it('are not lost silently when they are deleted', async () => {
      const text = 'This event was cancelled: Dinner';
      const remove = (id: string) =>
        as(chat.ann, 'delete', `/chat/messages/${id}`).expect(200);
      const one = (await plan().expect(201)).body;
      await answer(one._id, { answer: 'going' }).expect(200);
      await remove(one._id);
      expect(await inbox(chat.bob)).toMatchObject([{ type: 'event', text }]);
      expect(await inbox(chat.ann)).toEqual([]);
      // Cancelled first: what people were told stays, and is not told twice.
      const two = (await plan().expect(201)).body;
      await answer(two._id, { answer: 'maybe' }).expect(200);
      await as(chat.ann, 'post', `/events/${two._id}/cancel`).expect(200);
      await remove(two._id);
      expect(await inbox(chat.bob)).toMatchObject([{ text }, { text }]);
    });

    it('bring no news from someone you blocked', async () => {
      const room = await direct();
      const { body } = await plan({ room }, chat.bob).expect(201);
      await answer(body._id, { answer: 'going' }, chat.ann).expect(200);
      await as(chat.ann, 'put', '/users/me/blocked/bob').expect(204);
      await as(chat.bob, 'post', `/events/${body._id}/cancel`).expect(200);
      expect(await inbox(chat.ann)).toEqual([]);
    });

    it('show as cancelled to everyone in the chat, wherever they are', async () => {
      const { body } = await plan().expect(201);
      const socket = await chat.t.connect(chat.bob.token);
      const update = next(socket, 'message:update');
      await as(chat.ann, 'post', `/events/${body._id}/cancel`).expect(200);
      expect((await update).event.cancelled).toBe(true);
    });

    it('remind those who come once, half an hour before', async () => {
      await as(chat.cat, 'post', '/rooms/general/join').expect(204);
      const { body } = await plan({ eventAt: inMinutes(31) }).expect(201);
      await answer(body._id, { answer: 'maybe' }).expect(200);
      await answer(body._id, { answer: 'no' }, chat.cat).expect(200);
      await tick();
      expect(await inbox(chat.bob)).toEqual([]);
      await model<Message>(Message.name).updateMany(
        { event: { $exists: true } },
        { 'event.remindAt': new Date() },
      );
      await tick();
      const text = 'This event starts in 31 minutes: Dinner';
      expect(await inbox(chat.bob)).toMatchObject([{ type: 'event', text }]);
      expect(await inbox(chat.ann)).toMatchObject([{ type: 'event', text }]);
      expect(await inbox(chat.cat)).toEqual([]);
    });

    it('stay as they are, and until they are over', async () => {
      await as(chat.ann, 'put', '/rooms/general/timer', { hours: 24 });
      const { body } = await plan({ eventAt: inMinutes(3 * 24 * 60) });
      expect(Date.parse(body.expiresAt)).toBeGreaterThan(
        Date.parse(body.event.startsAt),
      );
      await as(chat.ann, 'patch', `/chat/messages/${body._id}`, {
        content: 'Lunch',
      }).expect(400);
      await as(chat.ann, 'post', `/chat/messages/${body._id}/forward`, {
        room: 'general',
      }).expect(400);
      const deleted = await as(
        chat.ann,
        'delete',
        `/chat/messages/${body._id}`,
      );
      expect(deleted.body.event).toBeNull();
      expect((await get('/events')).body).toEqual([]);
    });

    it('forget people who delete their account', async () => {
      const { body } = await plan().expect(201);
      await answer(body._id, { answer: 'going' }).expect(200);
      await as(chat.bob, 'post', '/users/me/delete', {
        password: PASSWORD,
      }).expect(204);
      const [message] = (await get('/chat/general')).body.messages;
      expect(message.event.answers.going).toEqual(['ann']);
    });
  });

  describe('reminders', () => {
    const remind = (id: string, at = inMinutes(60), who = chat.bob) =>
      as(who, 'put', `/reminders/${id}`, { at });
    const isDue = () =>
      model<Reminder>(Reminder.name).updateMany({}, { at: new Date() });

    it('tell only you, once, at the time you chose', async () => {
      const message = await say('Bring the keys');
      await remind(message._id).expect(200);
      const at = inMinutes(90);
      await remind(message._id, at).expect(200);
      expect((await get('/reminders', chat.bob)).body).toMatchObject([
        { at, message: { content: 'Bring the keys' }, room: { person: null } },
      ]);
      expect((await get('/reminders')).body).toEqual([]);
      await tick();
      expect(await inbox(chat.bob)).toEqual([]);

      const { socket } = await enter(chat.bob);
      const told = next(socket, 'notification');
      await isDue();
      await tick();
      expect(await told).toMatchObject({
        type: 'reminder',
        text: 'Bring the keys',
        from: { username: 'ann' },
        messageId: message._id,
      });
      expect(await inbox(chat.bob)).toHaveLength(1);
      expect(await inbox(chat.ann)).toEqual([]);
      expect((await get('/reminders', chat.bob)).body).toEqual([]);
    });

    it('need a message you can read and a time to come', async () => {
      const message = await say('Hello');
      await remind(message._id, inMinutes(60), chat.cat).expect(404);
      await remind(message._id, inMinutes(-1)).expect(400);
      await remind(message._id, 'soon').expect(400);
      await remind('0'.repeat(24)).expect(404);
      await as(chat.bob, 'delete', `/reminders/${message._id}`).expect(204);
    });

    it('say nothing about what was deleted or a chat you left', async () => {
      const one = await say('Gone soon');
      const two = await say('Still here');
      await remind(one._id).expect(200);
      await remind(two._id).expect(200);
      await as(chat.ann, 'delete', `/chat/messages/${one._id}`).expect(200);
      expect((await get('/reminders', chat.bob)).body).toHaveLength(1);
      await as(chat.bob, 'post', '/rooms/general/leave').expect(204);
      expect((await get('/reminders', chat.bob)).body).toEqual([]);
      // Also not hidden somewhere, where it would count for the most you can have.
      expect(await model<Reminder>(Reminder.name).countDocuments()).toBe(0);
      await isDue();
      await tick();
      expect(await inbox(chat.bob)).toEqual([]);
    });

    it('cannot be for a time when the message has disappeared', async () => {
      await as(chat.ann, 'put', '/rooms/general/timer', { hours: 24 });
      const message = await say('Only today');
      const late = await remind(message._id, inMinutes(25 * 60)).expect(400);
      expect(late.body.message).toContain('will be deleted before');
      await remind(message._id, inMinutes(23 * 60)).expect(200);
    });

    it('show the new text after an edit', async () => {
      const message = await say('Secret');
      await remind(message._id).expect(200);
      await isDue();
      await tick();
      await as(chat.ann, 'patch', `/chat/messages/${message._id}`, {
        content: 'Changed',
      }).expect(200);
      expect(await inbox(chat.bob)).toMatchObject([{ text: 'Changed' }]);
    });
  });

  describe('notifications', () => {
    const browser = () => {
      const keys = createECDH('prime256v1');
      return {
        endpoint: `https://fcm.googleapis.com/fcm/send/${randomBytes(9).toString('hex')}`,
        p256dh: keys.generateKeys('base64url'),
        auth: randomBytes(16).toString('base64url'),
        keys,
      };
    };
    const signUp = async (who: Account, given = browser()) => {
      const { endpoint, p256dh, auth } = given;
      await as(who, 'put', '/push', { endpoint, p256dh, auth }).expect(204);
      return given;
    };
    let sent: { endpoint: string; note: Note }[];
    /** Everything but the last step, which would go to a real browser maker. */
    beforeEach(() => {
      sent = [];
      jest
        .spyOn(chat.t.app.get(PushService), 'post')
        .mockImplementation(({ endpoint }, note) => {
          sent.push({ endpoint, note });
          return Promise.resolve();
        });
    });
    const settled = () => new Promise((done) => setTimeout(done, 150));

    it('reach a closed website, for messages, answers and invitations', async () => {
      const { endpoint } = await signUp(chat.bob);
      const message = await say('Hello Bob');
      await settled();
      expect(sent).toEqual([
        {
          endpoint,
          note: {
            title: 'ann in general',
            body: 'Hello Bob',
            tag: 'chat:general',
            url: `/chat/general?message=${message._id}`,
          },
        },
      ]);
      const name = await direct();
      await say('Only you', chat.ann, name);
      await makeRoom('hidden', [], { visibility: 'private' });
      await as(chat.ann, 'post', '/rooms/hidden/invitations', {
        username: 'bob',
      }).expect(204);
      await settled();
      expect(sent.slice(1).map(({ note }) => note.title)).toEqual([
        'ann',
        'ann invites you to hidden',
      ]);
    });

    it('stay quiet when the website is open there', async () => {
      await signUp(chat.bob);
      const { socket } = await enter(chat.bob);
      await say('One');
      await settled();
      expect(sent).toEqual([]);
      socket.disconnect();
      await settled();
      await say('Two');
      await settled();
      expect(sent).toHaveLength(1);
    });

    it('also come when every page is hidden, such as on a locked phone', async () => {
      await signUp(chat.bob);
      const [first, second] = [await enter(chat.bob), await enter(chat.bob)];
      const away = (socket: typeof first.socket, on: unknown) =>
        socket.emitWithAck('away', { on });
      expect(await away(first.socket, 'yes')).toMatchObject({ ok: false });
      await away(first.socket, true);
      await say('One page is still on screen');
      await settled();
      expect(sent).toEqual([]);
      await away(second.socket, true);
      await say('Now it is not');
      await settled();
      expect(sent.map(({ note }) => note.body)).toEqual(['Now it is not']);
      await away(first.socket, false);
      await say('Back again');
      await settled();
      expect(sent).toHaveLength(1);
    });

    it('wait in line only once for each chat', async () => {
      await signUp(chat.bob);
      const done: (() => void)[] = [];
      jest
        .spyOn(chat.t.app.get(PushService), 'post')
        .mockImplementation(({ endpoint }, note) => {
          sent.push({ endpoint, note });
          return new Promise((go) => done.push(go));
        });
      const push = chat.t.app.get(PushService);
      const tell = (tag: string, body: string) =>
        push.tell(['bob'], { title: 't', body, tag, url: '/' });
      // As many as are sent at the same time.
      for (let i = 0; i < 10; i++) tell(`chat:${i}`, 'first');
      await settled();
      for (let i = 0; i < 5; i++) {
        tell('chat:busy', `${i}`);
        await settled();
      }
      tell('event:x', 'An event');
      await settled();
      expect(sent).toHaveLength(10);
      while (done.length) {
        done.splice(0).forEach((go) => go());
        await settled();
      }
      const rest = sent.slice(10).map(({ note }) => note.body);
      expect(rest.sort()).toEqual(['4', 'An event']);
    });

    it('follow the setting of each room, a pause and a block', async () => {
      await signUp(chat.bob);
      const notify = (value: string) =>
        as(chat.bob, 'patch', '/rooms/general/me', { notify: value });
      await notify('mentions').expect(204);
      await say('Nothing');
      await say('Hi @bob');
      await settled();
      expect(sent.map(({ note }) => note.body)).toEqual(['Hi @bob']);
      await notify('off').expect(204);
      await say('Again @bob');
      await notify('all').expect(204);
      const { body } = await as(chat.bob, 'put', '/push/pause', {
        minutes: 60,
      }).expect(200);
      expect(Date.parse(body.pausedUntil)).toBeGreaterThan(Date.now());
      await say('Paused');
      await settled();
      expect(sent).toHaveLength(1);
      // A time someone chose is kept.
      const message = await say('Later');
      await as(chat.bob, 'put', `/reminders/${message._id}`, {
        at: inMinutes(5),
      }).expect(200);
      await model<Reminder>(Reminder.name).updateMany({}, { at: new Date() });
      await tick();
      await settled();
      expect(sent[1].note).toMatchObject({ title: 'Your reminder' });
      await as(chat.bob, 'put', '/push/pause', { minutes: 0 }).expect(200);
      // All day but ten minutes, so it does not matter when this test runs.
      const now = new Date().getUTCHours() * 60 + new Date().getUTCMinutes();
      const hours = { from: (now + 1430) % 1440, to: (now + 1420) % 1440 };
      await as(chat.bob, 'put', '/push/quiet', {
        ...hours,
        zone: 'UTC',
      }).expect(200);
      await say('At night');
      await settled();
      expect(sent).toHaveLength(2);
      await as(chat.bob, 'delete', '/push/quiet').expect(200);
      await say('In the morning');
      await settled();
      expect(sent).toHaveLength(3);
      await as(chat.bob, 'put', '/users/me/blocked/ann').expect(204);
      await say('From someone blocked');
      await settled();
      expect(sent).toHaveLength(3);
    });

    it('end with the sign-in', async () => {
      await signUp(chat.bob);
      const settings = await get('/push', chat.bob).expect(200);
      expect(settings.body.key).toMatch(/^[\w-]{87}$/);
      expect(settings.body.endpoint).toContain('https://fcm');
      await as(chat.bob, 'post', '/auth/logout').expect(204);
      await say('After');
      await settled();
      expect(sent).toEqual([]);
    });

    it('belong to whoever signed in last in that browser', async () => {
      const same = await signUp(chat.bob);
      await as(chat.cat, 'post', '/rooms/general/join').expect(204);
      await signUp(chat.cat, same);
      await say('For Cat');
      await settled();
      expect(sent).toHaveLength(1);
      expect((await get('/push', chat.bob)).body.endpoint).toBeNull();
      await as(chat.cat, 'delete', '/push').expect(204);
      await say('For nobody');
      await settled();
      expect(sent).toHaveLength(1);
    });

    it('forget a browser that is gone, but not one that is busy', async () => {
      const post = jest.spyOn(chat.t.app.get(PushService), 'post');
      await signUp(chat.bob);
      post.mockRejectedValue({ statusCode: 503 });
      await say('One');
      await settled();
      expect((await get('/push', chat.bob)).body.endpoint).not.toBeNull();
      post.mockRejectedValue({ statusCode: 410 });
      await say('Two');
      await settled();
      expect((await get('/push', chat.bob)).body.endpoint).toBeNull();
    });

    it('go only to the makers of browsers', async () => {
      for (const good of [
        'https://fcm.googleapis.com/fcm/send/abc',
        'https://updates.push.services.mozilla.com/wpush/v2/abc',
        'https://web.push.apple.com/abc',
        'https://wns2-am3p.notify.windows.com/w/?token=abc',
      ]) {
        expect([good, isPushAddress(good)]).toEqual([good, true]);
      }
      for (const bad of [
        'http://fcm.googleapis.com/x',
        'https://localhost/x',
        'https://169.254.169.254/latest',
        'https://fcm.googleapis.com.evil.com/x',
        'https://evil.com/fcm.googleapis.com',
        'https://fcm.googleapis.com@evil.com/x',
        'https://fcm.googleapis.com:8080/x',
        'https://evilpush.apple.com.evil.com/x',
        'https://xpush.apple.com/x',
        'https://fcm.googleapis.com\\@evil.com/',
        'https:fcm.googleapis.com/x',
        'https://10.0.0.5%2epush.apple.com/x',
        `https://${'a.'.repeat(130)}push.apple.com/x`,
        'https://fcm.goo\ngleapis.com/x',
        'fcm.googleapis.com',
        '',
        null,
        { href: 'https://fcm.googleapis.com' },
      ]) {
        expect([bad, isPushAddress(bad)]).toEqual([bad, false]);
      }
      const { endpoint, p256dh, auth } = browser();
      await as(chat.bob, 'put', '/push', {
        endpoint: 'https://localhost/x',
        p256dh,
        auth,
      }).expect(400);
      await as(chat.bob, 'put', '/push', {
        endpoint,
        p256dh: 'x',
        auth,
      }).expect(400);
    });

    it('can only be read by that browser', () => {
      const { endpoint, p256dh, auth, keys } = browser();
      const { publicKey, privateKey } = webPush.generateVAPIDKeys();
      const { body, headers } = webPush.generateRequestDetails(
        { endpoint, keys: { p256dh, auth } },
        'Hello Bob',
        {
          vapidDetails: {
            subject: 'https://example.com',
            publicKey,
            privateKey,
          },
        },
      );
      expect(body.includes('Hello')).toBe(false);
      expect(headers['Content-Encoding']).toBe('aes128gcm');
      // What the browser does with it (RFC 8291).
      const salt = body.subarray(0, 16);
      const from = body.subarray(21, 21 + body[20]);
      const hmac = (key: Buffer, data: Buffer) =>
        createHmac('sha256', key).update(data).digest();
      const secret = hmac(
        hmac(Buffer.from(auth, 'base64url'), keys.computeSecret(from)),
        Buffer.concat([
          Buffer.from('WebPush: info\0'),
          keys.getPublicKey(),
          from,
          Buffer.from([1]),
        ]),
      );
      const prk = hmac(salt, secret);
      const part = (name: string, length: number) =>
        hmac(
          prk,
          Buffer.concat([
            Buffer.from(`Content-Encoding: ${name}\0`),
            Buffer.from([1]),
          ]),
        ).subarray(0, length);
      const data = body.subarray(21 + body[20]);
      const open = createDecipheriv(
        'aes-128-gcm',
        part('aes128gcm', 16),
        part('nonce', 12),
      );
      open.setAuthTag(data.subarray(-16));
      const text = Buffer.concat([
        open.update(data.subarray(0, -16)),
        open.final(),
      ]);
      expect(text.toString()).toBe('Hello Bob\u0002');
    });
  });

  it('quiet hours are kept, and shown on all your devices', async () => {
    const { socket } = await enter(chat.bob);
    const told = next(socket, 'quiet');
    const quietHours = { from: 1320, to: 420, zone: 'Asia/Karachi' };
    const save = (body: object) => as(chat.bob, 'put', '/push/quiet', body);
    await save(quietHours).expect(200);
    expect(await told).toEqual({ quietHours });
    const mine = () => get('/push', chat.bob).expect(200);
    expect((await mine()).body.quietHours).toEqual(quietHours);
    for (const wrong of [
      { zone: 'Moon/Base' },
      { to: 1320 },
      { from: 1440 },
      { from: -1 },
      { from: 1.5 },
      { zone: undefined },
    ]) {
      await save({ ...quietHours, ...wrong }).expect(400);
    }
    expect((await get('/push', chat.ann)).body.quietHours).toBeNull();
    await as(chat.bob, 'delete', '/push/quiet').expect(200);
    expect((await mine()).body.quietHours).toBeNull();
  });

  it('a pause shows on all your devices', async () => {
    const { socket } = await enter(chat.bob);
    const heard = collect(socket, 'pause');
    const told = next(socket, 'pause');
    await as(chat.bob, 'put', '/push/pause', { minutes: 30 }).expect(200);
    await told;
    expect(heard).toHaveLength(1);
    await as(chat.bob, 'put', '/push/pause', { minutes: -1 }).expect(400);
    await as(chat.bob, 'put', '/push/pause', { minutes: 1e6 }).expect(400);
  });
});
