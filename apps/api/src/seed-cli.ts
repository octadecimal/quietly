import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Database } from './database.js';
import { seedDemos, seedTestAccount } from './seed.js';
import { SEEDED_MEMBERS, SEEDED_MEMBER_PASSWORD, seedActivity } from './seed-activity.js';

async function run() {
  const dataDir = process.env.QUIETLY_DATA_DIR ?? fileURLToPath(new URL('../../../.quietly/', import.meta.url));
  const reset = process.argv.includes('--reset');
  if (reset) {
    for (const file of ['quietly.sqlite', 'quietly.sqlite-wal', 'quietly.sqlite-shm']) {
      rmSync(join(dataDir, file), { force: true });
    }
    rmSync(join(dataDir, 'uploads'), { recursive: true, force: true });
  }

  const db = new Database({
    dataDir,
    origins: [],
    secureCookies: false,
    testAccount: process.env.QUIETLY_TEST_ACCOUNT === 'true',
    seedActivity: true,
  });

  try {
    seedDemos(db);
    if (process.env.QUIETLY_TEST_ACCOUNT === 'true') await seedTestAccount(db);
    await seedActivity(db, dataDir);
    console.log(`Seeded Quietly data in ${dataDir}`);
    console.log(`Primary showcase account: ${SEEDED_MEMBERS[0].email} / ${SEEDED_MEMBER_PASSWORD}`);
    console.log(`All ${SEEDED_MEMBERS.length} seeded member accounts use password: ${SEEDED_MEMBER_PASSWORD}`);
  } finally {
    db.onModuleDestroy();
  }
}

await run();
