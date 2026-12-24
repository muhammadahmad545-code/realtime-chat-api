import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import { AddressInfo } from 'net';
import { io, Socket } from 'socket.io-client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { setupApp } from '../src/setup';

export const JWT_SECRET = 'a-secret-used-only-by-the-tests-000000';
export const PASSWORD = 'correct horse';

/** The smallest real PNG: one see-through pixel. */
export const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

export interface Account {
  username: string;
  token: string;
}

/** The whole app on a free port with its own empty database. */
export async function startApp(env: Record<string, string> = {}) {
  Object.assign(process.env, {
    NODE_ENV: 'test',
    JWT_SECRET,
    AUTH_ATTEMPTS: '1000',
    REQUESTS_PER_MINUTE: '1000',
    CLIENT_URL: 'http://localhost:3001',
    ...env,
  });
  const uri = new URL(process.env.TEST_MONGO_URI!);
  uri.pathname = `/test-${randomUUID()}`;
  process.env.MONGODB_URI = uri.toString();

  const module = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app = module.createNestApplication<NestExpressApplication>();
  setupApp(app);
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as AddressInfo;
  const url = `http://127.0.0.1:${port}`;
  const sockets: Socket[] = [];

  return {
    app,
    url,
    http: () => request(url),

    async register(username: string): Promise<Account> {
      const res = await request(url)
        .post('/auth/register')
        .send({ username, password: PASSWORD })
        .expect(201);
      return { username, token: res.body.access_token };
    },

    /** A live connection. Rejects when the server refuses it. */
    connect(token?: string): Promise<Socket> {
      const socket = io(url, { auth: { token }, forceNew: true });
      sockets.push(socket);
      return new Promise((resolve, reject) => {
        socket.once('connect', () => resolve(socket));
        socket.once('connect_error', reject);
      });
    },

    async stop() {
      sockets.forEach((socket) => socket.disconnect());
      await app.close();
    },
  };
}
export type TestApp = Awaited<ReturnType<typeof startApp>>;

export const bearer = (account: Account) => `Bearer ${account.token}`;

/** Sends an event and waits for the server's answer. */
export const ask = (socket: Socket, event: string, body?: unknown) =>
  socket.timeout(3000).emitWithAck(event, body);

/** The next time an event arrives and passes the check. */
export function next<T = any>(
  socket: Socket,
  event: string,
  matches: (data: T) => boolean = () => true,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`"${event}" never came`)),
      3000,
    );
    const listen = (data: T) => {
      if (!matches(data)) return;
      clearTimeout(timer);
      socket.off(event, listen);
      resolve(data);
    };
    socket.on(event, listen);
  });
}

/** Everything received for an event, to check that something did NOT arrive. */
export function collect<T = any>(socket: Socket, event: string): T[] {
  const received: T[] = [];
  socket.on(event, (data: T) => received.push(data));
  return received;
}

/** Two people in a new app for every test, so limits and online lists start empty. */
export function useChat() {
  const chat = {} as { t: TestApp; ann: Account; bob: Account };

  beforeEach(async () => {
    chat.t = await startApp();
    [chat.ann, chat.bob] = await Promise.all([
      chat.t.register('ann'),
      chat.t.register('bob'),
    ]);
  });
  afterEach(() => chat.t.stop());

  return {
    chat,
    get: (path: string, as = chat.ann) =>
      chat.t.http().get(path).set('Authorization', bearer(as)),
    send: (body: object, as = chat.ann) =>
      chat.t
        .http()
        .post('/chat/send')
        .set('Authorization', bearer(as))
        .send(body),
    enter: async (as: Account, room = 'general') => {
      const socket = await chat.t.connect(as.token);
      return { socket, joined: await ask(socket, 'join', { room }) };
    },
  };
}
