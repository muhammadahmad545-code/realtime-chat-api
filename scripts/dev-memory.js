// Runs the built API with a throwaway in-memory MongoDB, so nothing needs installing.
// Everything is gone when it stops, unless DATA_DIR says where to keep it.
const { mkdirSync } = require('fs');
const { resolve } = require('path');
const { MongoMemoryServer } = require('mongodb-memory-server');

async function main() {
  const keep = process.env.DATA_DIR && resolve(process.env.DATA_DIR);
  if (keep) mkdirSync(keep, { recursive: true });
  const mongo = await MongoMemoryServer.create({
    instance: {
      // The first start on a new machine can be slow.
      launchTimeout: 60_000,
      ...(keep && { dbPath: keep, storageEngine: 'wiredTiger' }),
    },
  });
  process.env.MONGODB_URI = mongo.getUri('realtime-chat');
  process.env.NODE_ENV ??= 'development';
  const stop = () => mongo.stop({ doCleanup: !keep }).finally(() => process.exit(0));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  require('../dist/main');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
