'use strict';
const { vnWeekId, weekStartMs, WEEK_MS } = require('./dates');

// Bảng xếp hạng tuần: Redis Sorted Set (đọc nhanh) + bảng leaderboard_weekly trong Postgres (nguồn sự thật, dựng lại được).
// Code dùng đúng API của ioredis (zadd, zincrby, zscore, zrem, zrevrange, zrevrank, expire).
//
// Ghi gồm hai bước tách rời:
//   1. recordWeekly: cộng vào bảng Postgres, nằm TRONG giao dịch của sự kiện (rollback thì mất cùng nhau).
//   2. pushRedis: cập nhật Redis SAU KHI giao dịch commit. Redis lỗi (ví dụ đầy bộ nhớ với noeviction)
//      chỉ ghi log, không làm hỏng việc cộng XP; reconcile(weekId) dựng lại Redis từ Postgres.
//
// Điểm trong sorted set = tổng XP tuần + phần thập phân (0,1) để xử lý hòa điểm:
// đạt mốc điểm sớm hơn thì phần thập phân lớn hơn, nên xếp trên (ZREVRANGE).
class Leaderboard {
  constructor({ repo, redis, config, logger }) {
    this.repo = repo;
    this.redis = redis;
    this.config = config;
    this.logger = logger || console;
  }

  key(weekId, scope, scopeId) {
    if (scope === 'global') return `lb:${weekId}:global`;
    return `lb:${weekId}:${scope}:${scopeId}`;
  }

  // Học viên cá nhân chưa thuộc trung tâm (tenantId rỗng) chỉ có bảng toàn hệ thống (và lớp nếu có)
  keysFor(weekId, { tenantId, classId }) {
    const keys = [this.key(weekId, 'global')];
    if (tenantId) keys.push(this.key(weekId, 'center', tenantId));
    if (classId) keys.push(this.key(weekId, 'class', classId));
    return keys;
  }

  score(totalXp, atMs, weekId) {
    const frac = 1 - (atMs - weekStartMs(weekId)) / (WEEK_MS + 1);
    return totalXp + Math.min(0.999999, Math.max(0.000001, frac));
  }

  async recordWeekly({ userId, tenantId, classId, weekId, delta, at }) {
    const row = await this.repo.addWeeklyXp({ weekId, userId, tenantId: tenantId ?? null, classId: classId ?? null, delta, at: at.getTime() });
    const profile = await this.repo.getProfile(userId);
    return { userId, tenantId: tenantId ?? null, classId: classId ?? null, weekId, delta, row, hidden: !!profile.hidden };
  }

  // delta > 0: ZADD theo tổng tuần lấy từ Postgres (cập nhật cả thời điểm đạt mốc).
  // delta < 0: bù trừ -> ZINCRBY (theo yêu cầu của nhóm), chỉ khi người dùng đang có trong bảng.
  async pushRedis(rec) {
    if (rec.hidden) return true;
    try {
      const ttl = this.config.leaderboard.keyTtlDays * 86400;
      for (const key of this.keysFor(rec.weekId, rec)) {
        if (rec.delta > 0) {
          await this.redis.zadd(key, this.score(rec.row.xp, rec.row.reachedAt, rec.weekId), rec.userId);
          await this.redis.expire(key, ttl);
        } else if ((await this.redis.zscore(key, rec.userId)) !== null) {
          await this.redis.zincrby(key, rec.delta, rec.userId);
        }
      }
      return true;
    } catch (e) {
      this.logger.error(`[gamification] Redis lỗi khi cập nhật bảng xếp hạng ${rec.weekId}, cần reconcile: ${e.message}`);
      return false;
    }
  }

  // Lấy top và hạng của người xem. scopeId luôn lấy từ phiên đăng nhập, không tin tham số từ client.
  async read({ auth, scope, limit, now }) {
    const weekId = vnWeekId(now);
    const scopeId = scope === 'class' ? auth.classId : scope === 'center' ? auth.tenantId : null;
    const key = this.key(weekId, scope, scopeId);
    const flat = await this.redis.zrevrange(key, 0, limit - 1, 'WITHSCORES');
    const members = [];
    for (let i = 0; i < flat.length; i += 2) members.push({ id: flat[i], xp: Math.floor(Number(flat[i + 1])) });
    const profiles = await this.repo.getProfiles(members.map((m) => m.id));
    const entries = members.map((m, i) => ({
      rank: i + 1,
      display_name: displayName(m.id, profiles.get(m.id)),
      xp: m.xp,
      is_me: m.id === auth.userId,
    }));
    let me = null;
    const myProfile = await this.repo.getProfile(auth.userId);
    if (!myProfile.hidden) {
      const rank = await this.redis.zrevrank(key, auth.userId);
      if (rank !== null && rank !== undefined) {
        me = { rank: rank + 1, xp: Math.floor(Number(await this.redis.zscore(key, auth.userId))) };
      }
    }
    return { scope, week_id: weekId, entries, me };
  }

  async setHidden({ userId, tenantId, classId, hidden, now }) {
    await this.repo.setProfile(userId, { hidden });
    const weekId = vnWeekId(now);
    for (const key of this.keysFor(weekId, { tenantId, classId })) {
      if (hidden) await this.redis.zrem(key, userId);
    }
    if (!hidden) {
      const row = await this.repo.getWeeklyRow(weekId, userId);
      if (row && row.xp > 0) {
        for (const key of this.keysFor(weekId, row)) {
          await this.redis.zadd(key, this.score(row.xp, row.reachedAt, weekId), userId);
        }
      }
    }
  }

  // Dựng lại sorted set của một tuần từ Postgres (sau khi Redis mất dữ liệu, đầy bộ nhớ hoặc lệch).
  async reconcile(weekId) {
    const profiles = new Map();
    let n = 0;
    for (const row of await this.repo.listWeekly(weekId)) {
      if (!profiles.has(row.userId)) profiles.set(row.userId, await this.repo.getProfile(row.userId));
      if (profiles.get(row.userId).hidden || row.xp <= 0) continue;
      for (const key of this.keysFor(weekId, row)) {
        await this.redis.zadd(key, this.score(row.xp, row.reachedAt, weekId), row.userId);
      }
      n++;
    }
    return n;
  }
}

// Không bao giờ lộ tên thật: dùng nickname, mặc định là mã ẩn danh.
function displayName(userId, profile) {
  return (profile && profile.nickname) || `Learner-${String(userId).slice(-4)}`;
}

module.exports = { Leaderboard, displayName };
