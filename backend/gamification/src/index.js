'use strict';
const { loadConfig, loadBadges } = require('./config');
const { GamificationService } = require('./service');
const { createHandlers, registerRoutes } = require('./api');
const { startJobs } = require('./jobs');

// repo: PgRepo (src/adapters/pg-repo.js) hoặc bản bộ nhớ khi test
// redis: client ioredis (REDIS_URL trong docker-compose)
// flags(tenantId): cờ tính năng theo tenant, ví dụ { leaderboard: false }
function createGamification({ repo, redis, flags, configOverrides, badgeDefs, logger } = {}) {
  const config = loadConfig(configOverrides);
  const service = new GamificationService({ repo, redis, config, badgeDefs: badgeDefs || loadBadges(), flags, logger });
  return { service, handlers: createHandlers(service), config };
}

module.exports = { createGamification, registerRoutes, startJobs };
