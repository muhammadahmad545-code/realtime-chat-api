import { JwtService } from '@nestjs/jwt';
import {
  Account,
  bearer,
  JWT_SECRET,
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
  const me = (token: string) =>
    t.http().get('/auth/me').set('Authorization', `Bearer ${token}`);

  it('signs up, and never sends back the password or its hash', async () => {
    const res = await register({ username: 'Bob', password: PASSWORD });
    expect(res.status).toBe(201);
    expect(res.body.user).toEqual({ username: 'Bob', avatar: null });
    expect(JSON.stringify(res.body)).not.toMatch(/\$2|password/i);
    expect((await me(res.body.access_token)).body.username).toBe('Bob');
  });

  it('signs in, ignoring capital letters in the name', async () => {
    const res = await login({ username: 'ANN', password: PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.user).toEqual({ username: 'ann', avatar: null });
    expect(JSON.stringify(res.body)).not.toMatch(/\$2|password/i);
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
    const forge = (secret: string, expiresIn: number) =>
      new JwtService({ secret }).sign(
        { sub: new JwtService().decode<{ sub: string }>(ann.token).sub },
        { expiresIn },
      );
    await t.http().get('/auth/me').expect(401);
    // The secret that used to be written in this project's public code.
    await me(forge('ThisIsMySuperSecretKey123!@#', 60)).expect(401);
    await me(forge(JWT_SECRET, -1)).expect(401);
    await me(forge(JWT_SECRET, 60)).expect(200);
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
