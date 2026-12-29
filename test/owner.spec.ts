import { getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { SiteReport } from '../src/owner/site-report.schema';
import { APP_CONFIG, AppConfig } from '../src/config';
import { ask, collect, next, PASSWORD, startApp, useChat } from './helpers';

/** What the owner of the website can do, and nobody else. */
describe('the owner of the website', () => {
  const { chat, as, get, send, makeRoom } = useChat();
  const report = (path: string, reason = 'Spam', who = chat.bob) =>
    as(who, 'post', `${path}/report`, { reason });
  const reports = async () => (await get('/owner/reports')).body;
  const signIn = (username: string) =>
    chat.t.http().post('/auth/login').send({ username, password: PASSWORD });

  beforeEach(async () => {
    // Written in another way than the account, as people do.
    chat.t.app.get<AppConfig>(APP_CONFIG).siteOwner = 'ann';
    await makeRoom('general', [chat.bob, chat.cat]);
  });

  it('is the only one who gets in', async () => {
    const calls: [Parameters<typeof as>[1], string, object?][] = [
      ['get', '/owner'],
      ['get', '/owner/reports'],
      ['get', '/owner/people?q=a'],
      ['delete', `/owner/reports/${'0'.repeat(24)}`],
      ['put', '/owner/locked/cat'],
      ['delete', '/owner/locked/cat'],
      ['post', '/owner/people/cat/delete', { password: PASSWORD }],
      ['delete', '/owner/groups/general'],
    ];
    for (const [method, path, body] of calls) {
      const res = await as(chat.bob, method, path, body);
      expect([path, res.status]).toEqual([path, 403]);
    }
    await chat.t.http().get('/owner').expect(401);
    expect((await get('/site', chat.bob)).body).toEqual({
      owner: false,
      takesReports: true,
      open: 0,
    });
    const numbers = (await get('/owner').expect(200)).body;
    expect(numbers).toMatchObject({
      people: 3,
      newPeople: 3,
      locked: 0,
      groups: 1,
    });
    // Nothing here can be used to read what others write.
    const people = (await get('/owner/people').expect(200)).body;
    expect(Object.keys(people[0]).sort()).toEqual(
      ['avatar', 'lockedAt', 'name', 'since', 'status', 'username'].sort(),
    );
  });

  it('hears about people and groups, once from each person', async () => {
    const live = await chat.t.connect(chat.ann.token);
    const others = await chat.t.connect(chat.cat.token);
    const heard = collect(others, 'site');
    const told = next(live, 'site');
    await report('/users/CAT').expect(204);
    await told;
    await report('/users/cat').expect(204);
    await report('/rooms/general', 'Bad things').expect(204);
    expect(await reports()).toMatchObject([
      { kind: 'group', about: 'general', members: 3, reason: 'Bad things' },
      { kind: 'person', about: 'cat', name: 'cat', from: 'bob' },
    ]);
    expect((await get('/site')).body.open).toBe(2);
    expect(heard).toEqual([]);
    const [first] = await reports();
    await as(chat.ann, 'delete', `/owner/reports/${first._id}`).expect(204);
    expect(await reports()).toHaveLength(1);
  });

  it('refuses reports that make no sense, and too many', async () => {
    await report('/users/bob').expect(400);
    await report('/users/nobody').expect(404);
    // The owner would read it, with the name of whoever wrote it.
    await report('/users/ann').expect(400);
    await report('/rooms/nothing').expect(404);
    const dm = await as(chat.ann, 'post', '/direct', { username: 'cat' });
    await report(`/rooms/${dm.body.name}`).expect(404);
    // Trying does not tell whether a private group is there.
    const secret = await as(chat.ann, 'post', '/rooms', {
      title: 'Secret',
      visibility: 'private',
    });
    const hidden = await report(`/rooms/${secret.body.name}`);
    const missing = await report('/rooms/secret-000000');
    expect([hidden.status, hidden.body]).toEqual([
      missing.status,
      missing.body,
    ]);
    await report('/users/cat', 'x'.repeat(301)).expect(400);
    for (const name of ['p1', 'p2', 'p3', 'p4', 'p5', 'p6']) {
      await chat.t.register(`${name}x`);
    }
    for (const n of [1, 2, 3, 4, 5]) await report(`/users/p${n}x`).expect(204);
    await report('/users/p6x').expect(429);
    chat.t.app.get<AppConfig>(APP_CONFIG).siteOwner = '';
    expect((await get('/site')).body).toMatchObject({
      owner: false,
      takesReports: false,
    });
    await report('/users/ann', '', chat.cat).expect(400);
  });

  it('sees who reported, whatever they call themselves', async () => {
    await as(chat.bob, 'patch', '/users/me', { name: 'Ann' }).expect(200);
    await report('/users/cat').expect(204);
    expect((await reports())[0]).toMatchObject({
      from: 'bob',
      fromName: 'Ann',
    });
    // Made-up reports go away with whoever wrote them.
    await as(chat.ann, 'put', '/owner/locked/bob').expect(204);
    expect(await reports()).toEqual([]);
  });

  it('takes only so many open reports from one person', async () => {
    const model = chat.t.app.get<Model<SiteReport>>(
      getModelToken(SiteReport.name),
    );
    await model.insertMany(
      Array.from({ length: 20 }, (_, n) => ({
        kind: 'person',
        about: `someone${n}`,
        from: 'bob',
      })),
    );
    await report('/users/cat').expect(400);
    await report('/users/cat', 'Spam', await chat.t.register('dan')).expect(
      204,
    );
  });

  it('finds the exact username first, and counts groups like dm-friends', async () => {
    await chat.t.register('catherine');
    await makeRoom('dm-friends');
    const found = (await get('/owner/people?q=cat')).body;
    expect(found.map((one: any) => one.username)).toEqual(['cat', 'catherine']);
    expect((await get('/owner')).body.groups).toBe(2);
  });

  it('can lock an account and open it again', async () => {
    await send({ room: 'general', content: 'Buy this' }, chat.cat).expect(201);
    await report('/users/cat').expect(204);
    const live = await chat.t.connect(chat.cat.token);
    const gone = next(live, 'disconnect');
    await as(chat.ann, 'put', '/owner/locked/Cat').expect(204);
    await gone;
    await get('/rooms', chat.cat).expect(401);
    await expect(chat.t.connect(chat.cat.token)).rejects.toThrow();
    // Only somebody with the right password is told why.
    const refused = await signIn('cat').expect(403);
    expect(refused.body.message).toContain('locked your account');
    await chat.t
      .http()
      .post('/auth/login')
      .send({ username: 'cat', password: 'not the password' })
      .expect(401);
    const { code } = chat.cat;
    const body = { username: 'cat', code, password: 'a new secret 7' };
    await chat.t.http().post('/auth/recover').send(body).expect(403);
    expect((await get('/users?q=cat', chat.bob)).body).toEqual([]);
    expect(await reports()).toEqual([]);
    const locked = (await get('/owner/people?locked=true')).body;
    expect(locked.map((one: any) => one.username)).toEqual(['cat']);

    await as(chat.ann, 'delete', '/owner/locked/cat').expect(204);
    await signIn('cat').expect(200);
    expect((await get('/users?q=cat', chat.bob)).body).toHaveLength(1);
  });

  it('can delete an account with the password, but not their own', async () => {
    const remove = (username: string, password = PASSWORD) =>
      as(chat.ann, 'post', `/owner/people/${username}/delete`, { password });
    await remove('cat', 'wrong password').expect(403);
    await signIn('cat').expect(200);
    await report('/users/cat').expect(204);
    await report('/users/bob', '', chat.cat).expect(204);
    await remove('cat').expect(204);
    await signIn('cat').expect(401);
    await get('/users/cat').expect(404);
    expect(await reports()).toEqual([]);
    await remove('ann').expect(400);
    await as(chat.ann, 'put', '/owner/locked/ann').expect(400);
    await get('/owner').expect(200);
  });

  it('can delete any group, but no conversation', async () => {
    const { body } = await as(chat.bob, 'post', '/rooms', {
      title: 'Bad things',
      visibility: 'private',
    });
    await report(`/rooms/${body.name}`).expect(204);
    const live = await chat.t.connect(chat.bob.token);
    await ask(live, 'join', { room: body.name });
    const removed = next(live, 'removed');
    await as(chat.ann, 'delete', `/owner/groups/${body.name}`).expect(204);
    expect(await removed).toMatchObject({ reason: 'deleted' });
    await get(`/rooms/${body.name}`, chat.bob).expect(404);
    expect(await reports()).toEqual([]);
    const dm = await as(chat.bob, 'post', '/direct', { username: 'cat' });
    await as(chat.ann, 'delete', `/owner/groups/${dm.body.name}`).expect(404);
    await as(chat.ann, 'delete', '/owner/groups/nothing').expect(404);
  });
});

it('nobody can take the name of the owner on a live site', async () => {
  const t = await startApp({ SITE_OWNER: ' @Ahmad ', NODE_ENV: 'production' });
  try {
    const body = { username: 'AHMAD', password: PASSWORD };
    await t.http().post('/auth/register').send(body).expect(409);
    const free = await t.http().get('/auth/free/ahmad').expect(200);
    expect(free.body.free).toBe(false);
    const { token } = await t.register('someone');
    const site = t.http().get('/site').set('Authorization', `Bearer ${token}`);
    expect((await site).body).toMatchObject({ takesReports: false });
  } finally {
    await t.stop();
    delete process.env.SITE_OWNER;
  }
});
