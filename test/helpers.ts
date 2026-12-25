import { getConnectionToken } from '@nestjs/mongoose';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import { Connection } from 'mongoose';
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
  code: string;
}

/**
 * One database per test file, emptied for every app. Making a new one each time would
 * mean building all the indexes again, which is slow.
 */
const DATABASE = `test-${randomUUID()}`;

/** The whole app on a free port with an empty database. */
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
  uri.pathname = `/${DATABASE}`;
  process.env.MONGODB_URI = uri.toString();

  const module = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app = module.createNestApplication<NestExpressApplication>();
  const { db } = app.get<Connection>(getConnectionToken());
  await Promise.all(
    (await db!.collections()).map((collection) => collection.deleteMany({})),
  );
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
      return {
        username,
        token: res.body.access_token,
        code: res.body.recoveryCode,
      };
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

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

/** People in a new app for every test, so limits and online lists start empty. */
export function useChat() {
  const chat = {} as { t: TestApp; ann: Account; bob: Account; cat: Account };

  beforeEach(async () => {
    chat.t = await startApp();
    [chat.ann, chat.bob, chat.cat] = await Promise.all([
      chat.t.register('ann'),
      chat.t.register('bob'),
      chat.t.register('cat'),
    ]);
  });
  afterEach(() => chat.t.stop());

  /** A request as someone. */
  const as = (who: Account, method: Method, path: string, body?: object) => {
    const call = chat.t.http()[method](path).set('Authorization', bearer(who));
    return body ? call.send(body) : call;
  };
  return {
    chat,
    as,
    get: (path: string, who = chat.ann) => as(who, 'get', path),
    send: (body: object, who = chat.ann) => as(who, 'post', '/chat/send', body),
    /** Ann makes a group with this name and address; the others join it. */
    makeRoom: async (name: string, others: Account[] = [], extra = {}) => {
      // A group that starts private gets an address nobody can guess.
      const { visibility, ...rest } = extra as { visibility?: string };
      await as(chat.ann, 'post', '/rooms', { title: name, ...rest }).expect(
        201,
      );
      if (visibility) {
        await as(chat.ann, 'patch', `/rooms/${name}`, { visibility }).expect(
          200,
        );
      }
      for (const other of others) {
        if ('visibility' in extra) {
          await as(chat.ann, 'post', `/rooms/${name}/invitations`, {
            username: other.username,
          }).expect(204);
        }
        await as(other, 'post', `/rooms/${name}/join`).expect(204);
      }
    },
    enter: async (who: Account, room = 'general') => {
      const socket = await chat.t.connect(who.token);
      return { socket, joined: await ask(socket, 'join', { room }) };
    },
  };
}
