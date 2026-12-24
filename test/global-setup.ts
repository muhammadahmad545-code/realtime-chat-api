import { MongoMemoryServer } from 'mongodb-memory-server';

export default async function globalSetup() {
  const mongo = await MongoMemoryServer.create({
    // The first start on a new machine can be slow.
    instance: { launchTimeout: 60_000 },
  });
  (globalThis as { mongo?: MongoMemoryServer }).mongo = mongo;
  process.env.TEST_MONGO_URI = mongo.getUri();
}
