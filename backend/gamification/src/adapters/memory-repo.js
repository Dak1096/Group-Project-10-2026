'use strict';

// Bản cài đặt trong bộ nhớ của "repo" dùng cho test. Bản Prisma/Postgres phải giữ đúng các ràng buộc:
// UNIQUE(event_id, reason) ở xp_ledger, UNIQUE(consumer, event_id) ở processed_events,
// UNIQUE(user_id, badge_id), UNIQUE(user_id, local_date) ở notifications.
class MemoryRepo {
  constructor() {
    this.processed = new Set();
    this.profiles = new Map();
    this.ledger = [];
    this._seq = 0;
    this.activity = new Map();
    this.streaks = new Map();
    this.wrong = new Set();
    this.stats = new Map();
    this.mastered = new Map();
    this.weakKc = new Map();
    this.weakPh = new Map();
    this.badges = new Map();
    this.quests = [];
    this.pron = new Map();
    this.audioHashes = new Set();
    this.pronLast = new Map();
    this.weekly = new Map();
    this.notifications = new Map();
    this.outbox = [];
  }

  // ---- giao dịch (chụp ảnh trạng thái, lỗi thì khôi phục) ----
  _state() {
    const { processed, profiles, ledger, _seq, activity, streaks, wrong, stats, mastered, weakKc, weakPh, badges, quests, pron, audioHashes, pronLast, weekly, notifications, outbox } = this;
    return { processed, profiles, ledger, _seq, activity, streaks, wrong, stats, mastered, weakKc, weakPh, badges, quests, pron, audioHashes, pronLast, weekly, notifications, outbox };
  }
  async transaction(fn) {
    const snap = structuredClone(this._state());
    try {
      return await fn(this);
    } catch (e) {
      Object.assign(this, snap);
      throw e;
    }
  }
  async lockUser() {} // bản Postgres dùng pg_advisory_xact_lock để tuần tự hóa theo người dùng

  // ---- outbox (sự kiện gửi đi, ghi cùng giao dịch) ----
  async insertOutbox(event) {
    if (this.outbox.some((o) => o.eventId === event.event_id)) return false;
    this.outbox.push({ id: this.outbox.length + 1, eventId: event.event_id, type: event.type, payload: event, publishedAt: null });
    return true;
  }
  async claimOutbox(limit) {
    return this.outbox.filter((o) => !o.publishedAt).slice(0, limit).map((o) => ({ id: o.id, payload: o.payload }));
  }
  async markOutboxPublished(id) {
    this.outbox.find((o) => o.id === id).publishedAt = new Date();
  }
  async listOutbox() {
    return this.outbox.map((o) => o.payload);
  }

  // ---- chỉ dùng cho test ----
  async listLedgerAll() {
    return this.ledger.map((r) => ({ ...r }));
  }
  async listQuestsAll() {
    return this.quests.map((q) => ({ ...q }));
  }
  async listNotificationsAll() {
    return [...this.notifications.values()];
  }
  async testClearProcessed() {
    this.processed.clear();
  }

  async markProcessed(consumer, id) {
    const k = `${consumer}|${id}`;
    if (this.processed.has(k)) return false;
    this.processed.add(k);
    return true;
  }

  // ---- hồ sơ ----
  async getProfile(u) {
    return { tz: 'Asia/Ho_Chi_Minh', nickname: null, hidden: false, streakReminder: true, ...(this.profiles.get(u) || {}) };
  }
  async setProfile(u, patch) {
    this.profiles.set(u, { ...(this.profiles.get(u) || {}), ...patch });
  }
  async getProfiles(ids) {
    const m = new Map();
    for (const id of ids) m.set(id, await this.getProfile(id));
    return m;
  }

  // ---- sổ cái ----
  async findLedger(eventId, reason) {
    return this.ledger.find((r) => r.eventId === eventId && r.reason === reason) || null;
  }
  async listLedgerByEvent(eventId) {
    return this.ledger.filter((r) => r.eventId === eventId);
  }
  async findCompensation(refEventId, reason) {
    return this.ledger.find((r) => r.refEventId === refEventId && r.reason === `ADJUST:${reason}`) || null;
  }
  async insertLedger(row) {
    if (await this.findLedger(row.eventId, row.reason)) throw Object.assign(new Error('UNIQUE'), { code: 'UNIQUE' });
    const saved = { ...row, id: ++this._seq };
    this.ledger.push(saved);
    return saved;
  }
  async sumLedger(userId, { localDate, baseReason } = {}) {
    return this.ledger
      .filter((r) => r.userId === userId
        && (localDate === undefined || r.localDate === localDate)
        && (baseReason === undefined || r.reason === baseReason || r.reason === `ADJUST:${baseReason}`))
      .reduce((s, r) => s + r.points, 0);
  }
  async sumLedgerTotal(userId) {
    return this.sumLedger(userId);
  }
  async countLedger(userId, { localDate, reason }) {
    return this.ledger.filter((r) => r.userId === userId && r.localDate === localDate && r.reason === reason && r.points > 0).length;
  }

  // ---- hoạt động theo ngày ----
  async addDailyActivity(u, d, { xp = 0, sessions = 0 }) {
    const k = `${u}|${d}`;
    const a = this.activity.get(k) || { xp: 0, sessions: 0 };
    a.xp += xp;
    a.sessions += sessions;
    this.activity.set(k, a);
    return { ...a };
  }
  async getDailyActivity(u, d) {
    return { xp: 0, sessions: 0, ...(this.activity.get(`${u}|${d}`) || {}) };
  }

  // ---- streak ----
  async getStreak(u) {
    const s = this.streaks.get(u);
    return s ? { ...s } : null;
  }
  async saveStreak(u, s) {
    this.streaks.set(u, { ...s });
  }
  async listUsersWithStreak() {
    return [...this.streaks.entries()].filter(([, s]) => s.current > 0).map(([u]) => u);
  }

  // ---- trạng thái câu sai gần nhất ----
  async getLastWrong(u, q) {
    return this.wrong.has(`${u}|${q}`);
  }
  async setLastWrong(u, q, v) {
    if (v) this.wrong.add(`${u}|${q}`);
    else this.wrong.delete(`${u}|${q}`);
  }

  // ---- thống kê / mastery ----
  async getStats(u) {
    return { sessions_completed: 0, perfect_sessions: 0, ...(this.stats.get(u) || {}) };
  }
  async incStats(u, patch) {
    const s = await this.getStats(u);
    for (const k of Object.keys(patch)) s[k] += patch[k];
    this.stats.set(u, s);
  }
  async addMasteredKc(u, kc) {
    if (!this.mastered.has(u)) this.mastered.set(u, new Set());
    this.mastered.get(u).add(kc);
  }
  async countMasteredKc(u) {
    return (this.mastered.get(u) || new Set()).size;
  }
  async setWeakKc(u, kcId, v) {
    if (!this.weakKc.has(u)) this.weakKc.set(u, new Map());
    this.weakKc.get(u).set(kcId, { kcId, ...v });
  }
  async deleteWeakKc(u, kcId) {
    if (this.weakKc.has(u)) this.weakKc.get(u).delete(kcId);
  }
  async listWeakKc(u) {
    return [...(this.weakKc.get(u) || new Map()).values()].sort((a, b) => a.mastery - b.mastery || (a.kcId < b.kcId ? -1 : 1));
  }
  async setWeakPhonemes(u, list) {
    this.weakPh.set(u, [...list]);
  }
  async getWeakPhonemes(u) {
    return [...(this.weakPh.get(u) || [])];
  }

  // ---- huy hiệu ----
  async hasBadge(u, id) {
    return (this.badges.get(u) || new Map()).has(id);
  }
  async unlockBadge(u, id, at) {
    if (!this.badges.has(u)) this.badges.set(u, new Map());
    if (this.badges.get(u).has(id)) return false;
    this.badges.get(u).set(id, at.toISOString());
    return true;
  }
  async listBadges(u) {
    return [...(this.badges.get(u) || new Map()).entries()].map(([id, unlocked_at]) => ({ id, unlocked_at }));
  }

  // ---- nhiệm vụ ----
  async findQuestsForDate(u, d) {
    return this.quests.filter((q) => q.userId === u && q.localDate === d).map((q) => ({ ...q }));
  }
  async insertQuests(rows) {
    for (const r of rows) this.quests.push({ ...r });
  }
  async updateQuest(id, patch) {
    const q = this.quests.find((x) => x.id === id);
    Object.assign(q, patch);
    return { ...q };
  }

  // ---- luyện nói ----
  async getPronState(u) {
    return { combo: 0, maxCombo: 0, passed: 0, ...(this.pron.get(u) || {}) };
  }
  async savePronState(u, s) {
    this.pron.set(u, { ...s });
  }
  async hasAudioHash(u, h) {
    return this.audioHashes.has(`${u}|${h}`);
  }
  async addAudioHash(u, h) {
    this.audioHashes.add(`${u}|${h}`);
  }
  async getPronLastAt(u, item) {
    const v = this.pronLast.get(`${u}|${item}`);
    return v === undefined ? null : v;
  }
  async setPronLastAt(u, item, ms) {
    this.pronLast.set(`${u}|${item}`, ms);
  }

  // ---- bản sao bảng xếp hạng tuần (backup của Redis) ----
  async addWeeklyXp({ weekId, userId, tenantId, classId, delta, at }) {
    const k = `${weekId}|${userId}`;
    const row = this.weekly.get(k) || { weekId, userId, tenantId, classId, xp: 0, reachedAt: at };
    row.xp += delta;
    if (delta > 0) row.reachedAt = at;
    this.weekly.set(k, row);
    return { ...row };
  }
  async getWeeklyRow(weekId, userId) {
    const r = this.weekly.get(`${weekId}|${userId}`);
    return r ? { ...r } : null;
  }
  async listWeekly(weekId) {
    return [...this.weekly.values()].filter((r) => r.weekId === weekId).map((r) => ({ ...r }));
  }

  // ---- thông báo: tối đa 1 thông báo/người/ngày ----
  async insertNotificationOnce({ userId, localDate, type, payload }) {
    const k = `${userId}|${localDate}`;
    if (this.notifications.has(k)) return false;
    this.notifications.set(k, { userId, localDate, type, payload });
    return true;
  }
}

module.exports = { MemoryRepo };
