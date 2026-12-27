// Seeds Omnibus' DB-only configuration from env before the server starts.
//
// * Every OMNIBUS_SETTING_<KEY> env var (non-empty) is upserted as SystemSetting
//   <key> (lowercased), e.g. OMNIBUS_SETTING_CV_API_KEY -> cv_api_key. Values go
//   in as plaintext: the server's db-init encrypts secret keys (cv_api_key,
//   prowlarr_key, ...) with NEXTAUTH_SECRET on this same boot.
// * OMNIBUS_SEED_DOWNLOAD_CLIENTS / OMNIBUS_SEED_INDEXERS: JSON arrays of
//   DownloadClient / Indexer rows, upserted by "id" (rows added in the UI with
//   other ids are left alone).
// * OMNIBUS_DISCORD_WEBHOOK_URL: Discord webhook for the "available" messages.
//
// Git/Vault win: a value changed in the UI is overwritten at the next start.
const { createRequire } = require('module');
const req = createRequire('/app/');
const { PrismaClient } = req('@prisma/client');

const PREFIX = 'OMNIBUS_SETTING_';
const settings = Object.entries(process.env)
  .filter(([k, v]) => k.startsWith(PREFIX) && v && v.trim())
  .map(([k, v]) => [k.slice(PREFIX.length).toLowerCase(), v.trim()]);

const tables = [
  ['OMNIBUS_SEED_DOWNLOAD_CLIENTS', 'downloadClient'],
  ['OMNIBUS_SEED_INDEXERS', 'indexer'],
];

(async () => {
  const prisma = new PrismaClient();
  try {
    for (const [key, value] of settings) {
      await prisma.systemSetting.upsert({
        where: { key },
        update: { value },
        create: { key, value },
      });
      console.log(`[seed-settings] ${key} set from env`);
    }
    for (const [env, model] of tables) {
      if (!process.env[env]) continue;
      for (const row of JSON.parse(process.env[env])) {
        const { id, ...data } = row;
        await prisma[model].upsert({ where: { id }, update: data, create: row });
        console.log(`[seed-settings] ${model} ${id} (${row.name}) set from env`);
      }
    }
    const url = (process.env.OMNIBUS_DISCORD_WEBHOOK_URL || '').trim();
    if (url) {
      const hook = { name: 'RPCU', url, isActive: true, events: JSON.stringify(['comic_available']), botUsername: 'Omnibus' };
      await prisma.discordWebhook.upsert({ where: { id: 'rpcu-discord' }, update: hook, create: { id: 'rpcu-discord', ...hook } });
      console.log('[seed-settings] discordWebhook set from env');
    }
  } finally {
    await prisma.$disconnect();
  }
})().catch((e) => {
  // Never block the app on seeding.
  console.error(`[seed-settings] failed: ${e.message}`);
});
