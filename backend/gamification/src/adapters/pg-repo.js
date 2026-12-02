'use strict';

// Repo Postgres dùng Prisma Client qua $queryRaw / $executeRaw (tagged template, luôn tham số hóa).
// Chọn SQL thô thay vì API model vì cần: INSERT ... ON CONFLICT (không làm hỏng giao dịch khi trùng khóa),
// upsert cộng dồn nguyên tử, và pg_advisory_xact_lock để tuần tự hóa theo người dùng.
//
//   const { PrismaClient } = require('@prisma/client');
//   const repo = new PgRepo(new PrismaClient());
//
// Quy ước để chạy được trên Prisma lẫn bộ test:
//  - tham số số luôn kèm ép kiểu (::int, ::bigint), thời gian truyền chuỗi ISO rồi ::timestamp, JSON truyền chuỗi rồi ::jsonb
//  - cột bigint đọc về qua Number() (Prisma trả BigInt), cột thời gian đọc về qua to_char thành chuỗi ISO
const LOCK_NAMESPACE = 7421; // khóa advisory hai tầng, tránh đụng khóa của module khác

const iso = (d) => (d instanceof Date ? d : new Date(d)).toISOString();
const isoOrNull = (d) => (d === null || d === undefined ? null : iso(d));
const json = (v) => (v === null || v === undefined ? null : JSON.stringify(v));
const parseJson = (v) => (typeof v === 'string' ? JSON.parse(v) : v);

function mapLedger(r) {
  return {
    id: Number(r.id), userId: r.user_id, tenantId: r.tenant_id, classId: r.class_id, eventId: r.event_id,
    reason: r.reason, points: Number(r.points), refEventId: r.ref_event_id, localDate: r.local_date, weekId: r.week_id,
  };
}
function mapQuest(r) {
  return {
    id: r.id, userId: r.user_id, localDate: r.local_date, slot: Number(r.slot), type: r.type, params: parseJson(r.params),
    text: r.text, target: Number(r.target), progress: Number(r.progress), reward: Number(r.reward),
    completedAt: r.completed_at || null, rewardedAt: r.rewarded_at || null,
  };
}
function mapWeekly(r) {
  return { weekId: r.week_id, userId: r.user_id, tenantId: r.tenant_id, classId: r.class_id, xp: Number(r.xp), reachedAt: Number(r.reached_at) };
}
function uniqueViolation(e) {
  const msg = String((e && e.message) || '');
  return msg.includes('23505') || msg.includes('duplicate key');
}

class PgRepo {
  constructor(db) {
    this.db = db;
  }

  // Giao dịch tương tác của Prisma. Trong giao dịch, `db` là client giao dịch (không có $transaction)
  // nên các lần gọi lồng nhau chỉ chạy tiếp trong cùng giao dịch.
  async transaction(fn) {
    if (typeof this.db.$transaction === 'function') {
      return this.db.$transaction(async (tx) => fn(new PgRepo(tx)), { timeout: 15000, maxWait: 5000 });
    }
    return fn(this);
  }

  // Tuần tự hóa mọi sự kiện của cùng một người dùng (trần ngày, streak, combo cần đọc-rồi-ghi nhất quán)
  async lockUser(userId) {
    await this.db.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_NAMESPACE}::int, hashtext(${userId}))`;
  }

  async markProcessed(consumer, eventId) {
    const n = await this.db.$executeRaw`
      INSERT INTO gamification_processed_events (consumer, event_id) VALUES (${consumer}, ${eventId})
      ON CONFLICT DO NOTHING`;
    return n === 1;
  }

  // ---- hồ sơ ----
  async getProfile(userId) {
    const rows = await this.db.$queryRaw`
      SELECT timezone, nickname, hidden, streak_reminder FROM gamification_profiles WHERE user_id = ${userId}`;
    const r = rows[0];
    return {
      tz: r ? r.timezone : 'Asia/Ho_Chi_Minh', nickname: r ? r.nickname : null,
      hidden: r ? !!r.hidden : false, streakReminder: r ? !!r.streak_reminder : true,
    };
  }
  async setProfile(userId, patch) {
    const p = { ...(await this.getProfile(userId)), ...patch };
    await this.db.$executeRaw`
      INSERT INTO gamification_profiles (user_id, timezone, nickname, hidden, streak_reminder)
      VALUES (${userId}, ${p.tz}, ${p.nickname}, ${p.hidden}::boolean, ${p.streakReminder}::boolean)
      ON CONFLICT (user_id) DO UPDATE SET timezone = EXCLUDED.timezone, nickname = EXCLUDED.nickname,
        hidden = EXCLUDED.hidden, streak_reminder = EXCLUDED.streak_reminder`;
  }
  async getProfiles(ids) {
    const m = new Map();
    for (const id of ids) m.set(id, await this.getProfile(id));
    return m;
  }

  // ---- sổ cái ----
  async findLedger(eventId, reason) {
    const rows = await this.db.$queryRaw`SELECT * FROM xp_ledger WHERE event_id = ${eventId} AND reason = ${reason}`;
    return rows[0] ? mapLedger(rows[0]) : null;
  }
  async listLedgerByEvent(eventId) {
    const rows = await this.db.$queryRaw`SELECT * FROM xp_ledger WHERE event_id = ${eventId} ORDER BY id`;
    return rows.map(mapLedger);
  }
  async findCompensation(refEventId, reason) {
    const adj = `ADJUST:${reason}`;
    const rows = await this.db.$queryRaw`SELECT * FROM xp_ledger WHERE ref_event_id = ${refEventId} AND reason = ${adj}`;
    return rows[0] ? mapLedger(rows[0]) : null;
  }
  async insertLedger(row) {
    try {
      const rows = await this.db.$queryRaw`
        INSERT INTO xp_ledger (user_id, tenant_id, class_id, event_id, reason, points, ref_event_id, local_date, week_id, occurred_at, meta)
        VALUES (${row.userId}, ${row.tenantId ?? null}, ${row.classId ?? null}, ${row.eventId}, ${row.reason}, ${row.points}::int,
          ${row.refEventId ?? null}, ${row.localDate}, ${row.weekId}, ${iso(row.occurredAt)}::timestamp, ${json(row.meta)}::jsonb)
        RETURNING *`;
      return mapLedger(rows[0]);
    } catch (e) {
      if (uniqueViolation(e)) throw Object.assign(new Error('UNIQUE'), { code: 'UNIQUE' });
      throw e;
    }
  }
  async sumLedger(userId, { localDate, baseReason } = {}) {
    const d = localDate ?? null;
    const b = baseReason ?? null;
    const rows = await this.db.$queryRaw`
      SELECT COALESCE(SUM(points), 0)::int AS s FROM xp_ledger
      WHERE user_id = ${userId}
        AND (${d}::text IS NULL OR local_date = ${d}::text)
        AND (${b}::text IS NULL OR reason = ${b}::text OR reason = 'ADJUST:' || ${b}::text)`;
    return Number(rows[0].s);
  }
  async sumLedgerTotal(userId) {
    return this.sumLedger(userId);
  }
  async countLedger(userId, { localDate, reason }) {
    const rows = await this.db.$queryRaw`
      SELECT COUNT(*)::int AS n FROM xp_ledger
      WHERE user_id = ${userId} AND local_date = ${localDate} AND reason = ${reason} AND points > 0`;
    return Number(rows[0].n);
  }

  // ---- hoạt động theo ngày ----
  async addDailyActivity(userId, localDate, { xp = 0, sessions = 0 }) {
    const rows = await this.db.$queryRaw`
      INSERT INTO daily_activity (user_id, local_date, xp, sessions) VALUES (${userId}, ${localDate}, ${xp}::int, ${sessions}::int)
      ON CONFLICT (user_id, local_date) DO UPDATE SET xp = daily_activity.xp + EXCLUDED.xp, sessions = daily_activity.sessions + EXCLUDED.sessions
      RETURNING xp, sessions`;
    return { xp: Number(rows[0].xp), sessions: Number(rows[0].sessions) };
  }
  async getDailyActivity(userId, localDate) {
    const rows = await this.db.$queryRaw`SELECT xp, sessions FROM daily_activity WHERE user_id = ${userId} AND local_date = ${localDate}`;
    return rows[0] ? { xp: Number(rows[0].xp), sessions: Number(rows[0].sessions) } : { xp: 0, sessions: 0 };
  }

  // ---- streak ----
  async getStreak(userId) {
    const rows = await this.db.$queryRaw`SELECT "current", longest, last_date, freeze_used_week FROM streaks WHERE user_id = ${userId}`;
    const r = rows[0];
    return r ? { current: Number(r.current), longest: Number(r.longest), lastDate: r.last_date, freezeUsedWeek: r.freeze_used_week } : null;
  }
  async saveStreak(userId, s) {
    await this.db.$executeRaw`
      INSERT INTO streaks (user_id, "current", longest, last_date, freeze_used_week)
      VALUES (${userId}, ${s.current}::int, ${s.longest}::int, ${s.lastDate ?? null}, ${s.freezeUsedWeek ?? null})
      ON CONFLICT (user_id) DO UPDATE SET "current" = EXCLUDED."current", longest = EXCLUDED.longest,
        last_date = EXCLUDED.last_date, freeze_used_week = EXCLUDED.freeze_used_week`;
  }
  // Với quy mô hàng chục nghìn người dùng, cần phân trang hoặc lọc theo múi giờ ở đây
  async listUsersWithStreak() {
    const rows = await this.db.$queryRaw`SELECT user_id FROM streaks WHERE "current" > 0 ORDER BY user_id`;
    return rows.map((r) => r.user_id);
  }

  // ---- trạng thái câu sai gần nhất ----
  async getLastWrong(userId, questionId) {
    const rows = await this.db.$queryRaw`SELECT 1 AS x FROM last_wrong WHERE user_id = ${userId} AND question_id = ${questionId}`;
    return rows.length > 0;
  }
  async setLastWrong(userId, questionId, wrong) {
    if (wrong) {
      await this.db.$executeRaw`INSERT INTO last_wrong (user_id, question_id) VALUES (${userId}, ${questionId}) ON CONFLICT DO NOTHING`;
    } else {
      await this.db.$executeRaw`DELETE FROM last_wrong WHERE user_id = ${userId} AND question_id = ${questionId}`;
    }
  }

  // ---- thống kê / mastery ----
  async getStats(userId) {
    const rows = await this.db.$queryRaw`SELECT sessions_completed, perfect_sessions FROM gamification_user_stats WHERE user_id = ${userId}`;
    return rows[0]
      ? { sessions_completed: Number(rows[0].sessions_completed), perfect_sessions: Number(rows[0].perfect_sessions) }
      : { sessions_completed: 0, perfect_sessions: 0 };
  }
  async incStats(userId, patch) {
    const s = patch.sessions_completed || 0;
    const p = patch.perfect_sessions || 0;
    await this.db.$executeRaw`
      INSERT INTO gamification_user_stats (user_id, sessions_completed, perfect_sessions) VALUES (${userId}, ${s}::int, ${p}::int)
      ON CONFLICT (user_id) DO UPDATE SET
        sessions_completed = gamification_user_stats.sessions_completed + EXCLUDED.sessions_completed,
        perfect_sessions = gamification_user_stats.perfect_sessions + EXCLUDED.perfect_sessions`;
  }
  async addMasteredKc(userId, kcId) {
    await this.db.$executeRaw`INSERT INTO mastered_kc (user_id, kc_id) VALUES (${userId}, ${kcId}) ON CONFLICT DO NOTHING`;
  }
  async countMasteredKc(userId) {
    const rows = await this.db.$queryRaw`SELECT COUNT(*)::int AS n FROM mastered_kc WHERE user_id = ${userId}`;
    return Number(rows[0].n);
  }
  async setWeakKc(userId, kcId, { name, mastery }) {
    await this.db.$executeRaw`
      INSERT INTO weak_kc (user_id, kc_id, name, mastery) VALUES (${userId}, ${kcId}, ${name ?? null}, ${mastery}::float8)
      ON CONFLICT (user_id, kc_id) DO UPDATE SET name = EXCLUDED.name, mastery = EXCLUDED.mastery`;
  }
  async deleteWeakKc(userId, kcId) {
    await this.db.$executeRaw`DELETE FROM weak_kc WHERE user_id = ${userId} AND kc_id = ${kcId}`;
  }
  async listWeakKc(userId) {
    const rows = await this.db.$queryRaw`SELECT kc_id, name, mastery FROM weak_kc WHERE user_id = ${userId} ORDER BY mastery ASC, kc_id ASC`;
    return rows.map((r) => ({ kcId: r.kc_id, name: r.name, mastery: Number(r.mastery) }));
  }
  async setWeakPhonemes(userId, list) {
    await this.db.$executeRaw`
      INSERT INTO weak_phonemes (user_id, phonemes) VALUES (${userId}, ${json(list)}::jsonb)
      ON CONFLICT (user_id) DO UPDATE SET phonemes = EXCLUDED.phonemes`;
  }
  async getWeakPhonemes(userId) {
    const rows = await this.db.$queryRaw`SELECT phonemes FROM weak_phonemes WHERE user_id = ${userId}`;
    return rows[0] ? [...parseJson(rows[0].phonemes)] : [];
  }

  // ---- huy hiệu ----
  async hasBadge(userId, badgeId) {
    const rows = await this.db.$queryRaw`SELECT 1 AS x FROM badge_unlocks WHERE user_id = ${userId} AND badge_id = ${badgeId}`;
    return rows.length > 0;
  }
  async unlockBadge(userId, badgeId, at) {
    const n = await this.db.$executeRaw`
      INSERT INTO badge_unlocks (user_id, badge_id, unlocked_at) VALUES (${userId}, ${badgeId}, ${iso(at)}::timestamp)
      ON CONFLICT DO NOTHING`;
    return n === 1;
  }
  async listBadges(userId) {
    const rows = await this.db.$queryRaw`
      SELECT badge_id, to_char(unlocked_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS unlocked_at
      FROM badge_unlocks WHERE user_id = ${userId} ORDER BY unlocked_at, badge_id`;
    return rows.map((r) => ({ id: r.badge_id, unlocked_at: r.unlocked_at }));
  }

  // ---- nhiệm vụ ----
  async findQuestsForDate(userId, localDate) {
    const rows = await this.db.$queryRaw`SELECT * FROM quests WHERE user_id = ${userId} AND local_date = ${localDate} ORDER BY slot`;
    return rows.map(mapQuest);
  }
  async insertQuests(rows) {
    for (const q of rows) {
      await this.db.$executeRaw`
        INSERT INTO quests (id, user_id, local_date, slot, type, params, text, target, progress, reward)
        VALUES (${q.id}, ${q.userId}, ${q.localDate}, ${q.slot}::int, ${q.type}, ${json(q.params)}::jsonb, ${q.text},
          ${q.target}::int, ${q.progress}::int, ${q.reward}::int)
        ON CONFLICT DO NOTHING`;
    }
  }
  async updateQuest(id, patch) {
    const hasC = Object.prototype.hasOwnProperty.call(patch, 'completedAt');
    const hasR = Object.prototype.hasOwnProperty.call(patch, 'rewardedAt');
    const progress = patch.progress ?? null;
    const rows = await this.db.$queryRaw`
      UPDATE quests SET
        progress = COALESCE(${progress}::int, progress),
        completed_at = CASE WHEN ${hasC}::boolean THEN ${isoOrNull(patch.completedAt)}::timestamp ELSE completed_at END,
        rewarded_at = CASE WHEN ${hasR}::boolean THEN ${isoOrNull(patch.rewardedAt)}::timestamp ELSE rewarded_at END
      WHERE id = ${id} RETURNING *`;
    return mapQuest(rows[0]);
  }

  // ---- luyện nói ----
  async getPronState(userId) {
    const rows = await this.db.$queryRaw`SELECT combo, max_combo, passed FROM pron_state WHERE user_id = ${userId}`;
    return rows[0]
      ? { combo: Number(rows[0].combo), maxCombo: Number(rows[0].max_combo), passed: Number(rows[0].passed) }
      : { combo: 0, maxCombo: 0, passed: 0 };
  }
  async savePronState(userId, s) {
    await this.db.$executeRaw`
      INSERT INTO pron_state (user_id, combo, max_combo, passed) VALUES (${userId}, ${s.combo}::int, ${s.maxCombo}::int, ${s.passed}::int)
      ON CONFLICT (user_id) DO UPDATE SET combo = EXCLUDED.combo, max_combo = EXCLUDED.max_combo, passed = EXCLUDED.passed`;
  }
  async hasAudioHash(userId, hash) {
    const rows = await this.db.$queryRaw`SELECT 1 AS x FROM pron_audio_hashes WHERE user_id = ${userId} AND audio_hash = ${hash}`;
    return rows.length > 0;
  }
  async addAudioHash(userId, hash) {
    await this.db.$executeRaw`INSERT INTO pron_audio_hashes (user_id, audio_hash) VALUES (${userId}, ${hash}) ON CONFLICT DO NOTHING`;
  }
  async getPronLastAt(userId, itemId) {
    const rows = await this.db.$queryRaw`SELECT last_at FROM pron_item_last WHERE user_id = ${userId} AND item_id = ${itemId}`;
    return rows[0] ? Number(rows[0].last_at) : null;
  }
  async setPronLastAt(userId, itemId, ms) {
    await this.db.$executeRaw`
      INSERT INTO pron_item_last (user_id, item_id, last_at) VALUES (${userId}, ${itemId}, ${ms}::bigint)
      ON CONFLICT (user_id, item_id) DO UPDATE SET last_at = EXCLUDED.last_at`;
  }

  // ---- bảng xếp hạng tuần (nguồn sự thật của Redis) ----
  async addWeeklyXp({ weekId, userId, tenantId, classId, delta, at }) {
    const rows = await this.db.$queryRaw`
      INSERT INTO leaderboard_weekly (week_id, user_id, tenant_id, class_id, xp, reached_at)
      VALUES (${weekId}, ${userId}, ${tenantId ?? null}, ${classId ?? null}, ${delta}::int, ${at}::bigint)
      ON CONFLICT (week_id, user_id) DO UPDATE SET
        xp = leaderboard_weekly.xp + EXCLUDED.xp,
        reached_at = CASE WHEN EXCLUDED.xp > 0 THEN EXCLUDED.reached_at ELSE leaderboard_weekly.reached_at END
      RETURNING *`;
    return mapWeekly(rows[0]);
  }
  async getWeeklyRow(weekId, userId) {
    const rows = await this.db.$queryRaw`SELECT * FROM leaderboard_weekly WHERE week_id = ${weekId} AND user_id = ${userId}`;
    return rows[0] ? mapWeekly(rows[0]) : null;
  }
  async listWeekly(weekId) {
    const rows = await this.db.$queryRaw`SELECT * FROM leaderboard_weekly WHERE week_id = ${weekId} ORDER BY user_id`;
    return rows.map(mapWeekly);
  }

  // ---- thông báo: tối đa 1 thông báo/người/ngày (UNIQUE user_id + local_date) ----
  async insertNotificationOnce({ userId, localDate, type, payload }) {
    const n = await this.db.$executeRaw`
      INSERT INTO notifications (user_id, local_date, type, payload) VALUES (${userId}, ${localDate}, ${type}, ${json(payload)}::jsonb)
      ON CONFLICT DO NOTHING`;
    return n === 1;
  }

  // ---- outbox: sự kiện gửi đi, ghi cùng giao dịch với dữ liệu ----
  async insertOutbox(event) {
    const n = await this.db.$executeRaw`
      INSERT INTO gamification_outbox (event_id, type, payload) VALUES (${event.event_id}, ${event.type}, ${json(event)}::jsonb)
      ON CONFLICT DO NOTHING`;
    return n === 1;
  }
  async claimOutbox(limit) {
    const rows = await this.db.$queryRaw`
      SELECT id, payload FROM gamification_outbox WHERE published_at IS NULL ORDER BY id LIMIT ${limit}::int`;
    return rows.map((r) => ({ id: Number(r.id), payload: parseJson(r.payload) }));
  }
  async markOutboxPublished(id) {
    await this.db.$executeRaw`UPDATE gamification_outbox SET published_at = now() WHERE id = ${id}::bigint`;
  }
  async listOutbox() {
    const rows = await this.db.$queryRaw`SELECT payload FROM gamification_outbox ORDER BY id`;
    return rows.map((r) => parseJson(r.payload));
  }

  // ---- chỉ dùng cho test ----
  async listLedgerAll() {
    return (await this.db.$queryRaw`SELECT * FROM xp_ledger ORDER BY id`).map(mapLedger);
  }
  async listQuestsAll() {
    return (await this.db.$queryRaw`SELECT * FROM quests ORDER BY id`).map(mapQuest);
  }
  async listNotificationsAll() {
    const rows = await this.db.$queryRaw`SELECT user_id, local_date FROM notifications ORDER BY user_id, local_date`;
    return rows.map((r) => ({ userId: r.user_id, localDate: r.local_date }));
  }
  async testClearProcessed() {
    await this.db.$executeRaw`DELETE FROM gamification_processed_events`;
  }
}

module.exports = { PgRepo };
