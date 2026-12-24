// Runs the built API with a throwaway in-memory MongoDB, so nothing needs installing.
// Everything is gone when it stops.
const { MongoMemoryServer } = require('mongodb-memory-server');

async function main() {
  const mongo = await MongoMemoryServer.create({
    // The first start on a new machine can be slow.
    instance: { launchTimeout: 60_000 },
  });
  process.env.MONGODB_URI = mongo.getUri('realtime-chat');
  process.env.NODE_ENV ??= 'development';
  const stop = () => mongo.stop().finally(() => process.exit(0));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  require('../dist/main');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
