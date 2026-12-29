import { JwtService } from '@nestjs/jwt';
import {
  Account,
  bearer,
  JWT_SECRET,
  next,
  PASSWORD,
  PNG,
  startApp,
  TestApp,
} from './helpers';

describe('accounts', () => {
  let t: TestApp;
  let ann: Account;

  beforeAll(async () => {
    t = await startApp();
    ann = await t.register('ann');
  });
  afterAll(() => t.stop());

  const register = (body: object) => t.http().post('/auth/register').send(body);
  const login = (body: object) => t.http().post('/auth/login').send(body);
  const recover = (body: object) => t.http().post('/auth/recover').send(body);
  const me = (token: string) =>
    t.http().get('/auth/me').set('Authorization', `Bearer ${token}`);

  it('signs up, and never sends back the password or its hash', async () => {
    const res = await register({ username: 'Bob', password: PASSWORD });
    expect(res.status).toBe(201);
    expect(res.body.user).toEqual({
      username: 'Bob',
      name: 'Bob',
      avatar: null,
      status: '',
      bio: '',
      since: expect.any(String),
    });
    expect(JSON.stringify(res.body)).not.toMatch(/\$2|password/i);
    expect((await me(res.body.access_token)).body.username).toBe('Bob');
  });

  it('signs in, ignoring capital letters in the name', async () => {
    const res = await login({ username: 'ANN', password: PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.user.username).toBe('ann');
    expect(JSON.stringify(res.body)).not.toMatch(/\$2|password|recovery/i);
  });

  it('gives the same answer for a wrong password and an unknown name', async () => {
    const wrong = await login({ username: 'ann', password: 'nope' });
    const unknown = await login({ username: 'nobody', password: 'nope' });
    expect(wrong.status).toBe(401);
    expect(unknown.body).toEqual(wrong.body);
  });

  it('does not allow a taken name, whatever its capital letters', async () => {
    await register({ username: 'ann', password: PASSWORD }).expect(409);
    await register({ username: 'Ann', password: PASSWORD }).expect(409);
  });

  it('lets only one of several sign-ups at the same moment have a name', async () => {
    const results = await Promise.all(
      [1, 2, 3, 4].map(() =>
        register({ username: 'race', password: PASSWORD }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409]);
  });

  it.each([
    ['a short password', { username: 'carl', password: '1234567' }],
    [
      'a password bcrypt would cut',
      { username: 'carl', password: 'x'.repeat(73) },
    ],
    ['a well-known password', { username: 'carl', password: 'password123' }],
    ['the name as password', { username: 'carlos99', password: 'carlos99' }],
    ['a short name', { username: 'ab', password: PASSWORD }],
    ['HTML in the name', { username: '<b>carl</b>', password: PASSWORD }],
    ['no password', { username: 'carl' }],
    ['unknown fields', { username: 'carl', password: PASSWORD, admin: true }],
  ])('refuses %s', async (_, body) => {
    await register(body).expect(400);
  });

  it('refuses database operators in place of text', async () => {
    await login({ username: { $ne: null }, password: { $ne: null } }).expect(
      400,
    );
  });

  it('refuses missing, forged and expired tokens', async () => {
    const { sub, sid } = new JwtService().decode<Record<string, string>>(
      ann.token,
    );
    const forge = (secret: string, expiresIn: number, session = sid) =>
      new JwtService({ secret }).sign({ sub, sid: session }, { expiresIn });
    await t.http().get('/auth/me').expect(401);
    // The secret that used to be written in this project's public code.
    await me(forge('ThisIsMySuperSecretKey123!@#', 60)).expect(401);
    await me(forge(JWT_SECRET, -1)).expect(401);
    await me(forge(JWT_SECRET, 60, 'unknown')).expect(401);
    await me(forge(JWT_SECRET, 60)).expect(200);
  });

  describe('sessions', () => {
    const as = (token: string, method: 'get' | 'post' | 'delete', path = '') =>
      t.http()[method](`/auth/${path}`).set('Authorization', `Bearer ${token}`);
    const again = async (username: string, password = PASSWORD) =>
      (await login({ username, password })).body.access_token as string;

    it('signing out makes the token useless', async () => {
      const token = await again('ann');
      await as(token, 'post', 'logout').expect(204);
      await me(token).expect(401);
      await me(ann.token).expect(200);
    });

    it('are listed and can be ended one by one, cutting live connections', async () => {
      const { token } = await t.register('sam');
      const phone = await again('sam');
      const socket = await t.connect(phone);
      const { body } = await as(token, 'get', 'sessions');
      expect(body).toHaveLength(2);
      expect(body.filter((s: any) => s.current)).toHaveLength(1);
      const other = body.find((s: any) => !s.current).id as string;

      await as(ann.token, 'delete', `sessions/${other}`).expect(204);
      await me(phone).expect(200);

      const cut = next(socket, 'disconnect');
      await as(token, 'delete', `sessions/${other}`).expect(204);
      await cut;
      await me(phone).expect(401);
    });

    it('all end except this one when the password changes', async () => {
      const { token } = await t.register('kim');
      const phone = await again('kim');
      const change = (password: string, newPassword: string) =>
        as(token, 'post', 'password').send({ password, newPassword });
      await change('wrong one', 'battery staple').expect(403);
      await change(PASSWORD, 'password123').expect(400);
      await change(PASSWORD, 'battery staple').expect(204);
      await me(token).expect(200);
      await me(phone).expect(401);
      await login({ username: 'kim', password: PASSWORD }).expect(401);
      await login({ username: 'kim', password: 'battery staple' }).expect(200);
    });
  });

  describe('recovery code', () => {
    it('works once, also when it is sent several times at the same moment', async () => {
      const { code } = await t.register('fast');
      const body = { username: 'fast', code, password: 'a new secret 7' };
      const all = await Promise.all([1, 2, 3, 4].map(() => recover(body)));
      expect(all.map(({ status }) => status).sort()).toEqual([
        200, 401, 401, 401,
      ]);
    });

    it('sets a new password once and ends every sign-in', async () => {
      const lee = await t.register('lee');
      const body = { username: 'LEE', password: 'battery staple' };
      await recover({ ...body, code: 'AAAAA-AAAAA-AAAAA-AAAAA' }).expect(401);
      await recover({ ...body, username: 'nobody', code: lee.code }).expect(
        401,
      );
      // Small letters and no dashes are fine.
      const typed = lee.code.toLowerCase().replaceAll('-', ' ');
      const res = await recover({ ...body, code: typed }).expect(200);
      expect(res.body.recoveryCode).not.toBe(lee.code);
      await me(lee.token).expect(401);
      await me(res.body.access_token).expect(200);
      await recover({ ...body, code: lee.code }).expect(401);
      await login({ username: 'lee', password: 'battery staple' }).expect(200);
    });

    it('can be replaced with the password', async () => {
      const max = await t.register('max');
      const renew = (password: string) =>
        t
          .http()
          .post('/auth/recovery-code')
          .set('Authorization', bearer(max))
          .send({ password });
      await renew('wrong').expect(403);
      const { recoveryCode } = (await renew(PASSWORD).expect(200)).body;
      const body = { username: 'max', password: 'battery staple' };
      await recover({ ...body, code: max.code }).expect(401);
      await recover({ ...body, code: recoveryCode }).expect(200);
    });
  });

  /** The limit per address is much lower than this one. */
  it('stops guessing one account from many addresses, also at the same moment', async () => {
    const target = await t.register('target');
    const guess = (password: string) => login({ username: 'target', password });
    const all = await Promise.all(
      Array.from({ length: 110 }, (_, i) => guess(`wrong ${i}`)),
    );
    expect(all.filter((res) => res.status === 401)).toHaveLength(100);
    expect(all.filter((res) => res.status === 429)).toHaveLength(10);
    await guess(PASSWORD).expect(429);
    await login({ username: 'ann', password: PASSWORD }).expect(200);
    // The owner is not kept out: neither on a device that is signed in, nor with the code.
    await t
      .http()
      .post('/auth/recovery-code')
      .set('Authorization', bearer(target))
      .send({ password: PASSWORD })
      .expect(200, /recoveryCode/);
  }, 30_000);

  it('wrong recovery codes never keep the owner out', async () => {
    const { code } = await t.register('second');
    const body = { username: 'second', password: 'battery staple' };
    for (let i = 0; i < 35; i++) {
      await recover({ ...body, code: 'AAAAA-AAAAA-AAAAA-AAAAA' }).expect(401);
    }
    await recover({ ...body, code }).expect(200);
  });

  it('does not count signing in with the right password', async () => {
    await t.register('third');
    for (let i = 0; i < 32; i++) {
      await login({ username: 'third', password: PASSWORD }).expect(200);
    }
  });

  describe('profile picture', () => {
    it('can be added at sign-up and is served safely', async () => {
      const res = await t
        .http()
        .post('/auth/register')
        .field({ username: 'pia', password: PASSWORD })
        .attach('avatar', PNG, 'me.png');
      expect(res.status).toBe(201);

      const image = await t.http().get(`/images/${res.body.user.avatar}`);
      expect(image.status).toBe(200);
      expect(image.headers['content-type']).toBe('image/png');
      expect(image.headers['x-content-type-options']).toBe('nosniff');
      expect(image.headers['content-security-policy']).toContain('sandbox');
      expect(image.headers['cross-origin-resource-policy']).toBe(
        'cross-origin',
      );
      expect(Buffer.compare(image.body as Buffer, PNG)).toBe(0);
    });

    it('must really be a picture, and no account is made if it is not', async () => {
      const send = (file: Buffer) =>
        t
          .http()
          .post('/auth/register')
          .field({ username: 'eve', password: PASSWORD })
          .attach('avatar', file, {
            filename: 'a.png',
            contentType: 'image/png',
          });
      await send(Buffer.from('<script>alert(1)</script>')).expect(400);
      await send(Buffer.alloc(3 * 1024 * 1024 + 1)).expect(413);
      await login({ username: 'eve', password: PASSWORD }).expect(401);
    });

    it('can be changed and removed; the old file is deleted', async () => {
      const change = () =>
        t
          .http()
          .put('/users/me/avatar')
          .set('Authorization', bearer(ann))
          .attach('image', PNG, 'a.png')
          .expect(200);
      const first = (await change()).body.avatar as string;
      const second = (await change()).body.avatar as string;
      await t.http().get(`/images/${first}`).expect(404);
      await t.http().get(`/images/${second}`).expect(200);

      await t
        .http()
        .delete('/users/me/avatar')
        .set('Authorization', bearer(ann))
        .expect(200);
      await t.http().get(`/images/${second}`).expect(404);
      expect((await me(ann.token)).body.avatar).toBe(null);
    });

    it('needs a sign-in to change', async () => {
      await t.http().put('/users/me/avatar').expect(401);
      await t.http().delete('/users/me/avatar').expect(401);
    });
  });
});

describe('site protection', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startApp({ AUTH_ATTEMPTS: '3', REQUESTS_PER_MINUTE: '5' });
  });
  afterAll(() => t.stop());

  it('stops password guessing after a few tries', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      const res = await t
        .http()
        .post('/auth/login')
        .send({ username: 'ann', password: `guess ${i}` });
      statuses.push(res.status);
    }
    expect(statuses).toEqual([401, 401, 401, 429]);
  });

  it('limits how often one address can ask for anything', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      statuses.push((await t.http().get('/rooms')).status);
    }
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
  });

  it('only allows the chat website to call it from a browser', async () => {
    const from = (origin: string) =>
      t.http().get('/health').set('Origin', origin);
    expect(
      (await from('http://localhost:3001')).headers[
        'access-control-allow-origin'
      ],
    ).toBe('http://localhost:3001');
    expect(
      (await from('https://evil.example')).headers[
        'access-control-allow-origin'
      ],
    ).toBeUndefined();
  });

  it('reports its health and shows the API docs', async () => {
    await t.http().get('/health').expect(200, { status: 'ok' });
    await t.http().get('/api').expect(200);
  });
});
