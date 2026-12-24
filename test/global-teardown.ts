import type { MongoMemoryServer } from 'mongodb-memory-server';

export default async function globalTeardown() {
  await (globalThis as { mongo?: MongoMemoryServer }).mongo?.stop();
}
