'use strict';
// Chọn backend cho bộ test bằng biến môi trường GAMIF_BACKEND:
//   memory (mặc định): repo bộ nhớ + Redis giả, chạy mọi nơi
//   psql:   Postgres thật qua phiên psql + Redis thật (REDIS_PORT), dùng khi không cài được Prisma
//   prisma: Prisma Client thật (DATABASE_URL) + ioredis thật (REDIS_URL); chạy trên máy nhóm với docker-compose.dev.yml
// Với psql/prisma phải chạy tuần tự: node --test --test-concurrency=1
const fs = require('node:fs');
const path = require('node:path');
const { MemoryRepo } = require('../src/adapters/memory-repo');
const { FakeRedis } = require('../src/adapters/fake-redis');
const { PgRepo } = require('../src/adapters/pg-repo');
const { createGamification } = require('../src');

const MODE = process.env.GAMIF_BACKEND || 'memory';
const TABLES = [
  'xp_ledger', 'gamification_processed_events', 'daily_activity', 'streaks', 'badge_unlocks', 'quests', 'notifications',
  'gamification_profiles', 'last_wrong', 'gamification_user_stats', 'mastered_kc', 'weak_kc', 'weak_phonemes', 'pron_state',
  'pron_audio_hashes', 'pron_item_last', 'leaderboard_weekly', 'gamification_outbox',
];

let shared = null;
async function backend() {
  if (shared) return shared;
  if (MODE === 'psql') {
    const { PsqlClient } = require('./support/psql-shim');
    const { RespRedis } = require('./support/resp-redis');
    const db = new PsqlClient({ database: process.env.PGDATABASE || 'gamif_test' });
    shared = { db, redis: new RespRedis({ port: Number(process.env.REDIS_PORT || 6390) }), exec: (sql) => db.exec(sql) };
  } else if (MODE === 'prisma') {
    const { PrismaClient } = require('@prisma/client');
    const Redis = require('ioredis');
    const db = new PrismaClient();
    shared = { db, redis: new Redis(process.env.REDIS_URL), exec: (sql) => db.$executeRawUnsafe(sql) };
  }
  return shared;
}

async function env(opts = {}) {
  const logger = { error() {}, warn() {}, log() {} };
  let repo;
  let redis;
  if (MODE === 'memory') {
    repo = new MemoryRepo();
    redis = new FakeRedis();
  } else {
    const b = await backend();
    await b.exec(`TRUNCATE ${TABLES.join(', ')} RESTART IDENTITY`);
    await b.redis.flushall();
    repo = new PgRepo(b.db);
    redis = b.redis;
  }
  if (opts.redis) redis = opts.redis(redis);
  const g = createGamification({ repo, redis, flags: opts.flags, configOverrides: opts.config, logger });
  return { repo, redis, svc: g.service, handlers: g.handlers, config: g.config, mode: MODE };
}

// Chuẩn bị schema một lần trước khi chạy (dùng trong setup-db.js)
async function applySchema() {
  const b = await backend();
  const dir = path.join(__dirname, '..', 'prisma');
  await b.exec(`DROP TABLE IF EXISTS ${TABLES.join(', ')} CASCADE`);
  await b.exec(fs.readFileSync(path.join(dir, 'gamification.sql'), 'utf8'));
  await b.exec(fs.readFileSync(path.join(dir, 'xp_ledger_append_only.sql'), 'utf8'));
}

let n = 0;
const eid = () => `ev${++n}`;
// 2026-12-02T03:00Z = 10:00 thứ Tư giờ Việt Nam, thuộc tuần 2026-11-30
const T0 = '2026-12-02T03:00:00Z';
const base = (over = {}) => ({ event_id: eid(), user_id: 'u1', tenant_id: 't1', class_id: 'c1', occurred_at: T0, ...over });
const graded = (over = {}) => base({ question_id: `q${n}`, kc_ids: ['k1'], correct: true, ...over });
const submitted = (over = {}) => base({ mode: 'PRACTICE', total_questions: 10, correct_count: 10, ...over });
const pron = (over = {}) => base({
  item_id: `item${n}`, audio_hash: `h${n}`, audio_quality_ok: true, sentence_score: 90,
  words: [{ word: 'hello', score: 90 }, { word: 'world', score: 88 }], errors: [], ...over,
});
const at = (iso, plusSeconds = 0) => new Date(Date.parse(iso) + plusSeconds * 1000).toISOString();

module.exports = { env, applySchema, eid, base, graded, submitted, pron, at, T0, MODE };
