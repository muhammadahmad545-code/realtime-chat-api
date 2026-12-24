// Runs the built API with a throwaway in-memory MongoDB, so nothing needs installing.
// Everything is gone when it stops, unless DATA_DIR says where to keep it.
const { randomBytes } = require('crypto');
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('fs');
const { join, resolve } = require('path');
const { MongoMemoryServer } = require('mongodb-memory-server');

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** After a quick restart the last database may still be closing its files. */
async function startMongo(options, tries) {
  try {
    return await MongoMemoryServer.create(options);
  } catch (error) {
    if (tries <= 1) throw error;
    await pause(1000);
    return startMongo(options, tries - 1);
  }
}

/** The same secret after a restart, so people stay signed in. Never part of the code. */
function keptSecret(folder) {
  const file = join(folder, 'jwt-secret');
  if (!existsSync(file)) {
    writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600 });
  }
  return readFileSync(file, 'utf8');
}

async function main() {
  const keep = process.env.DATA_DIR && resolve(process.env.DATA_DIR);
  if (keep) mkdirSync(keep, { recursive: true });
  const mongo = await startMongo(
    {
      instance: {
        // The first start on a new machine can be slow.
        launchTimeout: 60_000,
        ...(keep && { dbPath: keep, storageEngine: 'wiredTiger' }),
      },
    },
    keep ? 10 : 1,
  );
  if (keep) process.env.JWT_SECRET ??= keptSecret(keep);
  process.env.MONGODB_URI = mongo.getUri('realtime-chat');
  process.env.NODE_ENV ??= 'development';
  const stop = () =>
    mongo.stop({ doCleanup: !keep }).finally(() => process.exit(0));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  require('../dist/main');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
