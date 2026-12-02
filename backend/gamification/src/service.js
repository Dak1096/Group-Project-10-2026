'use strict';
const { localDate, localHour, vnWeekId, addDays } = require('./dates');
const { levelProgress } = require('./xp');
const S = require('./streak');
const { Ledger } = require('./ledger');
const { Leaderboard } = require('./leaderboard');
const { Quests } = require('./quests');
const { Badges } = require('./badges');
const { isPassed } = require('./pronunciation');

const HANDLERS = {
  'answer.graded': '_onAnswerGraded',
  'attempt.submitted': '_onAttemptSubmitted',
  'mastery.updated': '_onMasteryUpdated',
  'pronunciation.scored': '_onPronunciationScored',
  'chat.answered': '_onChatAnswered',
  'result.adjusted': '_onResultAdjusted',
};

function validTz(tz) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

class GamificationService {
  // repo: kho dữ liệu (Postgres hoặc bộ nhớ); redis: client ioredis; logger: console hoặc tương đương
  constructor(opts) {
    const { repo, redis, config, badgeDefs, flags, logger } = opts;
    this.opts = opts;
    this.config = config;
    this.logger = logger || console;
    this.flags = async (tenantId) => ({ ...config.featureFlagsDefault, ...(flags ? await flags(tenantId) : {}) });
    this.repo = repo;
    this.ledger = new Ledger({ repo, config });
    this.leaderboard = new Leaderboard({ repo, redis, config, logger: this.logger });
    this.quests = new Quests({ repo, config });
    this.badges = new Badges({ repo, defs: badgeDefs });
    this._after = [];
  }

  // Bản sao của service dùng repo của MỘT giao dịch (mọi truy vấn trong giao dịch đi qua đây)
  _bind(txRepo) {
    return new GamificationService({ ...this.opts, repo: txRepo });
  }

  // ---- Điều phối sự kiện (consumer) ----
  // Mỗi sự kiện chạy trong MỘT giao dịch: khóa theo người dùng -> đánh dấu đã xử lý -> ghi sổ cái, streak, huy hiệu, outbox.
  // Lỗi giữa chừng thì rollback toàn bộ (kể cả dấu "đã xử lý"), nên sự kiện được giao lại sẽ chạy lại từ đầu.
  // Redis chỉ được cập nhật sau khi commit.
  async dispatch(type, ev) {
    const method = HANDLERS[type];
    if (!method) throw new Error(`Sự kiện không hỗ trợ: ${type}`);
    let bound;
    const result = await this.repo.transaction(async (txRepo) => {
      bound = this._bind(txRepo);
      await txRepo.lockUser(ev.user_id);
      return bound[method](ev);
    });
    await bound._runAfterCommit();
    return result;
  }

  answerGraded(ev) { return this.dispatch('answer.graded', ev); }
  attemptSubmitted(ev) { return this.dispatch('attempt.submitted', ev); }
  masteryUpdated(ev) { return this.dispatch('mastery.updated', ev); }
  pronunciationScored(ev) { return this.dispatch('pronunciation.scored', ev); }
  chatAnswered(ev) { return this.dispatch('chat.answered', ev); }
  resultAdjusted(ev) { return this.dispatch('result.adjusted', ev); }

  async _runAfterCommit() {
    for (const fn of this._after) {
      try {
        await fn();
      } catch (e) {
        this.logger.error(`[gamification] tác vụ sau commit lỗi: ${e.message}`);
      }
    }
    this._after = [];
  }

  async _ctx(ev) {
    let profile = await this.repo.getProfile(ev.user_id);
    // Nếu nguồn sự kiện biết múi giờ người dùng thì cập nhật (chưa chốt nguồn múi giờ, xem README)
    if (ev.user_tz && ev.user_tz !== profile.tz && validTz(ev.user_tz)) {
      await this.repo.setProfile(ev.user_id, { tz: ev.user_tz });
      profile = { ...profile, tz: ev.user_tz };
    }
    const at = new Date(ev.occurred_at);
    return {
      userId: ev.user_id, tenantId: ev.tenant_id ?? null, classId: ev.class_id ?? null, at,
      tz: profile.tz, localDate: localDate(at, profile.tz), weekId: vnWeekId(at),
      flags: await this.flags(ev.tenant_id ?? null),
    };
  }

  async _emit(event) {
    await this.repo.insertOutbox(event); // cùng giao dịch với dữ liệu, worker đọc outbox rồi phát đi
  }

  async _award(ctx, { eventId, reason, points, capGroup, maxPerDay }) {
    const res = await this.ledger.award({
      userId: ctx.userId, tenantId: ctx.tenantId, classId: ctx.classId, eventId, reason, points,
      occurredAt: ctx.at, localDate: ctx.localDate, weekId: ctx.weekId, capGroup, maxPerDay,
    });
    if (!res.duplicate && res.awarded > 0) {
      const rec = await this.leaderboard.recordWeekly({
        userId: ctx.userId, tenantId: ctx.tenantId, classId: ctx.classId, weekId: ctx.weekId, delta: res.awarded, at: ctx.at,
      });
      if (ctx.flags.leaderboard) this._after.push(() => this.leaderboard.pushRedis(rec));
      await this._emit({
        type: 'xp.awarded', event_id: `xp:${res.row.id}`, source_event_id: eventId,
        user_id: ctx.userId, tenant_id: ctx.tenantId, reason, points: res.awarded, occurred_at: ctx.at.toISOString(),
      });
    }
    return res;
  }

  async _questProgress(ctx, type, amount, match = {}) {
    if (!ctx.flags.quests) return;
    const done = await this.quests.progress(ctx.userId, ctx.localDate, type, amount, { ...match, at: ctx.at.toISOString() });
    for (const q of done) {
      await this._award(ctx, { eventId: `quest:${q.id}`, reason: 'QUEST_REWARD', points: q.reward });
      await this.repo.updateQuest(q.id, { rewardedAt: ctx.at.toISOString() });
    }
  }

  // Sau mỗi sự kiện: cập nhật streak (>= 1 phiên hoặc >= 20 XP trong ngày) rồi xét huy hiệu.
  async _afterActivity(ctx) {
    const act = await this.repo.getDailyActivity(ctx.userId, ctx.localDate);
    if (act.sessions >= 1 || act.xp >= this.config.streak.minXpForDay) {
      const r = S.registerActive((await this.repo.getStreak(ctx.userId)) || S.newStreak(), ctx.localDate);
      if (r.changed) await this.repo.saveStreak(ctx.userId, r.state);
    }
    const metrics = await this._metrics(ctx.userId);
    for (const def of await this.badges.evaluate(ctx.userId, metrics, ctx.at)) {
      await this._emit({
        type: 'badge.unlocked', event_id: `badge:${ctx.userId}:${def.id}`, user_id: ctx.userId,
        tenant_id: ctx.tenantId, badge_id: def.id, occurred_at: ctx.at.toISOString(),
      });
    }
  }

  async _metrics(userId) {
    const total = Math.max(0, await this.repo.sumLedgerTotal(userId));
    const streak = (await this.repo.getStreak(userId)) || S.newStreak();
    const stats = await this.repo.getStats(userId);
    const pron = await this.repo.getPronState(userId);
    return {
      xp_total: total, level: levelProgress(total, this.config).level,
      streak_current: streak.current, streak_longest: streak.longest,
      sessions_completed: stats.sessions_completed, perfect_sessions: stats.perfect_sessions,
      mastered_vocab: await this.repo.countMasteredKc(userId),
      pron_max_combo: pron.maxCombo, pron_passed: pron.passed,
    };
  }

  // ---- answer.graded: +2 mỗi câu đúng, +5 khi sửa được câu từng sai ----
  async _onAnswerGraded(ev) {
    if (!(await this.repo.markProcessed('answer.graded', ev.event_id))) return { duplicate: true };
    const ctx = await this._ctx(ev);
    const xp = this.config.xp;
    let awarded = 0;
    const wasWrong = ev.previously_wrong ?? (await this.repo.getLastWrong(ctx.userId, ev.question_id));
    if (ev.correct) {
      awarded += (await this._award(ctx, { eventId: ev.event_id, reason: 'CORRECT_ANSWER', points: xp.correctAnswer })).awarded;
      if (wasWrong) {
        awarded += (await this._award(ctx, { eventId: ev.event_id, reason: 'FIXED_WRONG', points: xp.fixedPreviousWrong })).awarded;
        await this.repo.setLastWrong(ctx.userId, ev.question_id, false);
      }
    } else {
      await this.repo.setLastWrong(ctx.userId, ev.question_id, true);
    }
    await this._questProgress(ctx, 'ANSWER_KC', 1, { kcIds: ev.kc_ids || [] });
    await this._afterActivity(ctx);
    return { awarded };
  }

  // ---- attempt.submitted: +20 hoàn thành phiên 10 câu, +10 nếu đúng 100% ----
  async _onAttemptSubmitted(ev) {
    if (!(await this.repo.markProcessed('attempt.submitted', ev.event_id))) return { duplicate: true };
    const ctx = await this._ctx(ev);
    const cfg = this.config;
    if (!cfg.sessions.eligibleModes.includes(ev.mode)) return { ignored: 'MODE' };
    let awarded = 0;
    await this.repo.addDailyActivity(ctx.userId, ctx.localDate, { sessions: 1 });
    const stats = { sessions_completed: 1, perfect_sessions: 0 };
    if (ev.total_questions >= cfg.sessions.minQuestions) {
      awarded += (await this._award(ctx, { eventId: ev.event_id, reason: 'SESSION_COMPLETE', points: cfg.xp.sessionComplete })).awarded;
      if (ev.correct_count === ev.total_questions) {
        awarded += (await this._award(ctx, { eventId: ev.event_id, reason: 'PERFECT_SESSION', points: cfg.xp.perfectSession })).awarded;
        stats.perfect_sessions = 1;
      }
    }
    await this.repo.incStats(ctx.userId, stats);
    await this._questProgress(ctx, 'COMPLETE_SESSION', 1);
    await this._afterActivity(ctx);
    return { awarded };
  }

  // ---- mastery.updated: +3 ôn đúng lịch (cờ is_due_review hoặc reason_code DUE_REVIEW) ----
  async _onMasteryUpdated(ev) {
    if (!(await this.repo.markProcessed('mastery.updated', ev.event_id))) return { duplicate: true };
    const ctx = await this._ctx(ev);
    let awarded = 0;
    const due = ev.is_due_review === true || ev.reason_code === 'DUE_REVIEW';
    if (due && ev.correct !== false) {
      awarded += (await this._award(ctx, { eventId: ev.event_id, reason: 'REVIEW_ON_SCHEDULE', points: this.config.xp.reviewOnSchedule })).awarded;
      await this._questProgress(ctx, 'DUE_REVIEW', 1);
    }
    if (ev.kc_id) {
      if (ev.kc_type === 'VOCAB' && ev.mastery >= 0.9) await this.repo.addMasteredKc(ctx.userId, ev.kc_id);
      if (typeof ev.mastery === 'number' && ev.mastery < 0.6) {
        await this.repo.setWeakKc(ctx.userId, ev.kc_id, { name: ev.kc_name ?? null, mastery: ev.mastery });
      } else if (typeof ev.mastery === 'number') {
        await this.repo.deleteWeakKc(ctx.userId, ev.kc_id);
      }
    }
    if (Array.isArray(ev.weak_phonemes)) await this.repo.setWeakPhonemes(ctx.userId, ev.weak_phonemes);
    await this._afterActivity(ctx);
    return { awarded };
  }

  // ---- chat.answered: +1 mỗi lần hỏi chatbot, tối đa 5 lần/ngày ----
  async _onChatAnswered(ev) {
    if (!(await this.repo.markProcessed('chat.answered', ev.event_id))) return { duplicate: true };
    const ctx = await this._ctx(ev);
    const res = await this._award(ctx, {
      eventId: ev.event_id, reason: 'CHAT_ASK', points: this.config.xp.chatbotAsk, maxPerDay: this.config.xp.chatbotAskMaxPerDay,
    });
    await this._afterActivity(ctx);
    return { awarded: res.awarded };
  }

  // ---- pronunciation.scored: +5 XP mỗi mục đạt, combo, chống gian lận ----
  async _onPronunciationScored(ev) {
    if (!(await this.repo.markProcessed('pronunciation.scored', ev.event_id))) return { duplicate: true };
    const ctx = await this._ctx(ev);
    const cfg = this.config.pronunciation;

    // Chống gian lận: các lượt này bị bỏ qua hoàn toàn (không XP, không đổi combo)
    if (ev.audio_quality_ok === false) return { ignored: 'LOW_QUALITY' };
    if (ev.audio_hash && (await this.repo.hasAudioHash(ctx.userId, ev.audio_hash))) return { ignored: 'DUPLICATE_AUDIO' };
    const last = await this.repo.getPronLastAt(ctx.userId, ev.item_id);
    if (last !== null && Math.abs(ctx.at.getTime() - last) < cfg.rescoreWindowSeconds * 1000) return { ignored: 'RESCORE_TOO_SOON' };
    if (ev.audio_hash) await this.repo.addAudioHash(ctx.userId, ev.audio_hash);
    await this.repo.setPronLastAt(ctx.userId, ev.item_id, ctx.at.getTime());

    const state = await this.repo.getPronState(ctx.userId);
    const passed = isPassed(ev, cfg);
    let awarded = 0;
    if (passed) {
      state.combo += 1;
      state.passed += 1;
      state.maxCombo = Math.max(state.maxCombo, state.combo);
      awarded = (await this._award(ctx, { eventId: ev.event_id, reason: 'PRONUNCIATION_PASS', points: cfg.passXp, capGroup: 'pronunciation' })).awarded;
      await this._questProgress(ctx, 'PASS_PRONUNCIATION', 1);
      await this._questProgress(ctx, 'PHONEME_FOCUS', 1, { phonemes: ev.item_phonemes || [] });
    } else {
      state.combo = 0;
    }
    await this.repo.savePronState(ctx.userId, state);
    await this._afterActivity(ctx);
    return { passed, awarded, combo: state.combo };
  }

  // ---- result.adjusted: giáo viên hủy/sửa kết quả -> dòng bù trừ số âm + ZINCRBY ----
  async _onResultAdjusted(ev) {
    if (!(await this.repo.markProcessed('result.adjusted', ev.event_id))) return { duplicate: true };
    const ctx = await this._ctx(ev);
    const refs = ev.ref_event_ids || (ev.ref_event_id ? [ev.ref_event_id] : []);
    const rows = await this.ledger.reverse({ adjustmentEventId: ev.event_id, refEventIds: refs, userId: ctx.userId, occurredAt: ctx.at });
    for (const row of rows) {
      const rec = await this.leaderboard.recordWeekly({
        userId: ctx.userId, tenantId: row.tenantId, classId: row.classId, weekId: row.weekId, delta: row.points, at: ctx.at,
      });
      if ((await this.flags(row.tenantId)).leaderboard) this._after.push(() => this.leaderboard.pushRedis(rec));
    }
    return { reversed: rows.length, points: rows.reduce((s, r) => s + r.points, 0) };
  }

  // ---- Job ----
  // Chốt ngày (chạy lại nhiều lần vẫn cho cùng kết quả): áp freeze hoặc reset streak cho ngày đã kết thúc.
  async closeDay(userId, date) {
    return this.repo.transaction(async (txRepo) => {
      await txRepo.lockUser(userId);
      const st = (await txRepo.getStreak(userId)) || S.newStreak();
      const next = S.resolveThrough(st, date);
      if (next.lastDate !== st.lastDate || next.current !== st.current || next.freezeUsedWeek !== st.freezeUsedWeek) {
        await txRepo.saveStreak(userId, next);
      }
      return next;
    });
  }

  // Chạy mỗi giờ: chốt "hôm qua theo giờ địa phương" cho mọi người đang có streak
  async runDayClose(now) {
    let n = 0;
    for (const userId of await this.repo.listUsersWithStreak()) {
      const profile = await this.repo.getProfile(userId);
      await this.closeDay(userId, addDays(localDate(now, profile.tz), -1));
      n++;
    }
    return n;
  }

  // Chạy mỗi 15 phút: nhắc streak lúc 19:00 giờ địa phương, tối đa 1 thông báo/ngày,
  // không gửi cho người đã học trong ngày hoặc đã tắt thông báo.
  async runStreakReminders(now) {
    let created = 0;
    for (const userId of await this.repo.listUsersWithStreak()) {
      const profile = await this.repo.getProfile(userId);
      if (profile.streakReminder === false) continue;
      if (localHour(now, profile.tz) !== this.config.notifications.streakReminderHour) continue;
      const today = localDate(now, profile.tz);
      const act = await this.repo.getDailyActivity(userId, today);
      if (act.xp > 0 || act.sessions > 0) continue;
      const v = S.view((await this.repo.getStreak(userId)) || S.newStreak(), today);
      if (v.current <= 0 || v.activeToday) continue;
      if (await this.repo.insertNotificationOnce({ userId, localDate: today, type: 'STREAK_REMINDER', payload: { streak: v.current } })) created++;
    }
    return created;
  }

  // Worker phát sự kiện đi (ít nhất một lần; consumer phía nhận chống trùng theo event_id)
  async publishOutbox(publish, limit = 100) {
    const rows = await this.repo.claimOutbox(limit);
    for (const row of rows) {
      await publish(row.payload);
      await this.repo.markOutboxPublished(row.id);
    }
    return rows.length;
  }

  // ---- Đọc dữ liệu cho API ----
  async getProgress(userId, now = new Date()) {
    const profile = await this.repo.getProfile(userId);
    const today = localDate(now, profile.tz);
    const total = Math.max(0, await this.repo.sumLedgerTotal(userId));
    const act = await this.repo.getDailyActivity(userId, today);
    const pron = await this.repo.getPronState(userId);
    return {
      total_xp: total,
      ...levelProgress(total, this.config),
      today: { date: today, xp: Math.max(0, act.xp), sessions: act.sessions, daily_cap: this.config.xp.dailyCap },
      streak: S.view((await this.repo.getStreak(userId)) || S.newStreak(), today),
      badges: await this.repo.listBadges(userId),
      pronunciation: { combo: pron.combo, max_combo: pron.maxCombo, passed: pron.passed },
    };
  }

  async getLeaderboard({ auth, scope, limit, now = new Date() }) {
    return this.leaderboard.read({ auth, scope, limit, now });
  }

  async getQuests(userId, now = new Date()) {
    const profile = await this.repo.getProfile(userId);
    const date = localDate(now, profile.tz);
    const quests = await this.quests.ensureDaily(userId, date);
    return { date, quests: quests.map((q) => ({ id: q.id, type: q.type, text: q.text, target: q.target, progress: q.progress, reward: q.reward, completed: !!q.completedAt })) };
  }
}

module.exports = { GamificationService };
