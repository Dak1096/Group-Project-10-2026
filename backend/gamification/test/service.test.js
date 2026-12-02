'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { env, eid, base, graded, submitted, pron, at, T0 } = require('./helpers');

const NOW = new Date('2026-12-02T04:00:00Z');

test('phát lại cùng chuỗi sự kiện hai lần cho kết quả XP/huy hiệu giống hệt', async () => {
  const { svc, repo } = await env();
  const q2 = 'q-fix';
  const seq = [
    ['answer.graded', graded({ question_id: 'q1' })], // +2
    ['answer.graded', graded({ question_id: q2, correct: false })], // 0
    ['answer.graded', graded({ question_id: q2, correct: true })], // +2 +5
    ['attempt.submitted', submitted()], // +20 +10
    ['mastery.updated', base({ kc_id: 'v1', kc_type: 'VOCAB', mastery: 0.5, is_due_review: true })], // +3
    ['pronunciation.scored', pron()], // +5
  ];
  for (const [t, e] of seq) await svc.dispatch(t, e);
  const first = await svc.getProgress('u1', NOW);
  // 2 + 7 (sửa câu sai) + 30 (phiên + đúng 100%) + 3 (ôn đúng lịch) + 5 (phát âm) + 10 (thưởng nhiệm vụ "hoàn thành 1 phiên")
  assert.equal(first.total_xp, 2 + 7 + 30 + 3 + 5 + 10);
  const rows = (await repo.listLedgerAll()).length;

  for (const [t, e] of seq) {
    const r = await svc.dispatch(t, e);
    assert.equal(r.duplicate, true);
  }
  const second = await svc.getProgress('u1', NOW);
  assert.deepEqual(second, first);
  assert.equal((await repo.listLedgerAll()).length, rows);
});

test('UNIQUE(event_id, reason) chặn ghi đôi ngay cả khi lớp processed_events bị bỏ qua', async () => {
  const { svc, repo } = await env();
  const ev = graded({ question_id: 'q1' });
  await svc.answerGraded(ev);
  await repo.testClearProcessed(); // giả lập mất dấu sự kiện đã xử lý
  await svc.answerGraded(ev);
  assert.equal(await repo.sumLedgerTotal('u1'), 2);
});

test('sửa được câu từng sai: +5 chỉ một lần; dùng cờ previously_wrong nếu có', async () => {
  const { svc } = await env();
  await svc.answerGraded(graded({ question_id: 'qa', correct: false }));
  assert.equal((await svc.answerGraded(graded({ question_id: 'qa', correct: true }))).awarded, 7);
  assert.equal((await svc.answerGraded(graded({ question_id: 'qa', correct: true }))).awarded, 2);
  assert.equal((await svc.answerGraded(graded({ question_id: 'qb', correct: true, previously_wrong: true }))).awarded, 7);
});

test('ôn từ vựng đúng lịch: cờ is_due_review hoặc reason_code DUE_REVIEW, không thưởng khi sai', async () => {
  const { svc } = await env();
  assert.equal((await svc.masteryUpdated(base({ kc_id: 'a', mastery: 0.4, is_due_review: true }))).awarded, 3);
  assert.equal((await svc.masteryUpdated(base({ kc_id: 'b', mastery: 0.4, reason_code: 'DUE_REVIEW' }))).awarded, 3);
  assert.equal((await svc.masteryUpdated(base({ kc_id: 'c', mastery: 0.4, is_due_review: true, correct: false }))).awarded, 0);
  assert.equal((await svc.masteryUpdated(base({ kc_id: 'd', mastery: 0.4, reason_code: 'WEAK_KC' }))).awarded, 0);
});

test('phiên 10 câu: +20, đúng 100% thêm +10; phiên thiếu câu hoặc sai chế độ không có XP', async () => {
  const { svc } = await env();
  assert.equal((await svc.attemptSubmitted(submitted({ correct_count: 8 }))).awarded, 20);
  assert.equal((await svc.attemptSubmitted(submitted())).awarded, 30);
  assert.equal((await svc.attemptSubmitted(submitted({ total_questions: 5, correct_count: 5 }))).awarded, 0);
  assert.equal((await svc.attemptSubmitted(submitted({ mode: 'PLACEMENT' }))).ignored, 'MODE');
});

test('hỏi chatbot +1, tối đa 5 lần/ngày', async () => {
  const { svc } = await env();
  let total = 0;
  for (let i = 0; i < 8; i++) total += (await svc.chatAnswered(base())).awarded;
  assert.equal(total, 5);
});

test('trần 300 XP/ngày và dòng bù trừ trả lại hạn mức', async () => {
  const { svc, repo } = await env();
  const ids = [];
  for (let i = 0; i < 160; i++) {
    const e = graded({ question_id: `q${i}` }); // 160 x 2 = 320 > 300
    ids.push(e.event_id);
    await svc.answerGraded(e);
  }
  assert.equal(await repo.sumLedgerTotal('u1'), 300);
  await svc.resultAdjusted(base({ user_id: 'u1', ref_event_ids: ids.slice(0, 10) })); // trừ 20
  assert.equal(await repo.sumLedgerTotal('u1'), 280);
  assert.equal((await svc.answerGraded(graded({ question_id: 'qx' }))).awarded, 2);
  assert.equal(await repo.sumLedgerTotal('u1'), 282);
});

test('giáo viên hủy kết quả: dòng âm có ref_event_id, ZINCRBY, không bù trừ hai lần', async () => {
  const { svc, repo, redis } = await env();
  const ev = graded({ question_id: 'q1' });
  await svc.answerGraded(ev);
  const key = 'lb:2026-11-30:global';
  assert.equal(Math.floor(Number(await redis.zscore(key, 'u1'))), 2);

  const adj = base({ ref_event_id: ev.event_id });
  assert.deepEqual(await svc.resultAdjusted(adj), { reversed: 1, points: -2 });
  const ledger = await repo.listLedgerAll();
  const neg = ledger.find((r) => r.points < 0);
  assert.equal(neg.refEventId, ev.event_id);
  assert.equal(neg.reason, 'ADJUST:CORRECT_ANSWER');
  assert.equal(ledger.filter((r) => r.eventId === ev.event_id).length, 1); // dòng gốc còn nguyên
  assert.equal(await repo.sumLedgerTotal('u1'), 0);
  assert.equal(Math.floor(Number(await redis.zscore(key, 'u1'))), 0);
  assert.equal((await repo.getWeeklyRow('2026-11-30', 'u1')).xp, 0);

  assert.equal((await svc.resultAdjusted(adj)).duplicate, true); // cùng sự kiện điều chỉnh
  assert.deepEqual(await svc.resultAdjusted(base({ ref_event_id: ev.event_id })), { reversed: 0, points: 0 }); // sự kiện khác, cùng dòng gốc
  assert.equal(await repo.sumLedgerTotal('u1'), 0);
});

test('streak qua nửa đêm giờ Việt Nam: 23:59 và 00:01 là hai ngày khác nhau', async () => {
  const { svc, repo } = await env();
  await svc.attemptSubmitted(submitted({ occurred_at: '2026-12-01T16:59:00Z' }));
  await svc.attemptSubmitted(submitted({ occurred_at: '2026-12-01T17:01:00Z' }));
  assert.equal((await repo.getStreak('u1')).current, 2);
});

test('streak khi đổi múi giờ: không cộng đôi, không bị phá', async () => {
  const { svc, repo } = await env();
  await svc.attemptSubmitted(submitted({ occurred_at: '2026-12-01T17:30:00Z' })); // VN 12-02 00:30
  assert.equal((await repo.getStreak('u1')).current, 1);
  await repo.setProfile('u1', { tz: 'America/New_York' });
  await svc.attemptSubmitted(submitted({ occurred_at: '2026-12-02T01:00:00Z' })); // NY 12-01 20:00 (<= lastDate)
  assert.equal((await repo.getStreak('u1')).current, 1);
  await svc.attemptSubmitted(submitted({ occurred_at: '2026-12-03T06:00:00Z' })); // NY 12-03 01:00
  assert.equal((await repo.getStreak('u1')).current, 2);
});

test('streak: đạt 20 XP trong ngày cũng được tính dù chưa có phiên nào', async () => {
  const { svc, repo } = await env();
  for (let i = 0; i < 9; i++) await svc.answerGraded(graded({ question_id: `q${i}` })); // 18 XP
  assert.equal(await repo.getStreak('u1'), null);
  await svc.answerGraded(graded({ question_id: 'q99' })); // 20 XP
  assert.equal((await repo.getStreak('u1')).current, 1);
});

test('streak qua ngày bỏ lỡ: closeDay idempotent', async () => {
  const { svc, repo } = await env();
  await svc.attemptSubmitted(submitted({ occurred_at: '2026-12-01T03:00:00Z' }));
  const a = await svc.closeDay('u1', '2026-12-02'); // lỡ 12-02: freeze
  assert.equal(a.current, 1);
  const b = await svc.closeDay('u1', '2026-12-02');
  assert.deepEqual(b, a);
  const c = await svc.closeDay('u1', '2026-12-03'); // lỡ tiếp: hết freeze
  assert.equal(c.current, 0);
  assert.equal((await repo.getStreak('u1')).current, 0);
});

test('huy hiệu mở khóa một lần và phát badge.unlocked một lần', async () => {
  const { svc, repo } = await env();
  const unlockedCount = async () => (await repo.listOutbox()).filter((e) => e.type === 'badge.unlocked' && e.badge_id === 'perfect_10').length;
  for (let i = 0; i < 10; i++) {
    await svc.attemptSubmitted(submitted({ occurred_at: at(T0, i * 3600) }));
  }
  assert.equal(await unlockedCount(), 1);
  await svc.attemptSubmitted(submitted());
  assert.equal(await unlockedCount(), 1);
});

test('100 từ vựng mastery >= 0.9 mở huy hiệu', async () => {
  const { svc, repo } = await env();
  for (let i = 0; i < 100; i++) await svc.masteryUpdated(base({ kc_id: `v${i}`, kc_type: 'VOCAB', mastery: 0.95 }));
  assert.equal(await repo.hasBadge('u1', 'vocab_master_100'), true);
});

test('nhiệm vụ: 3 nhiệm vụ/ngày cố định, chọn theo KC yếu, thưởng đúng một lần', async () => {
  const { svc, repo } = await env();
  await svc.masteryUpdated(base({ kc_id: 'k9', kc_name: 'Present perfect', mastery: 0.3 }));
  const q1 = await svc.getQuests('u1', NOW);
  const q2 = await svc.getQuests('u1', NOW);
  assert.equal(q1.quests.length, 3);
  assert.deepEqual(q1, q2);
  const kcQuest = q1.quests.find((q) => q.type === 'ANSWER_KC');
  assert.match(kcQuest.text, /Present perfect/);

  const answers = [];
  for (let i = 0; i < 5; i++) answers.push(graded({ question_id: `z${i}`, kc_ids: ['k9'] }));
  for (const a of answers) await svc.answerGraded(a);
  assert.equal(await repo.sumLedgerTotal('u1'), 5 * 2 + 15);
  for (const a of answers) await svc.answerGraded(a); // phát lại
  assert.equal(await repo.sumLedgerTotal('u1'), 5 * 2 + 15);
  const after = await svc.getQuests('u1', NOW);
  assert.equal(after.quests.find((q) => q.type === 'ANSWER_KC').completed, true);
});

test('nhắc streak 19:00: 1 thông báo/ngày, bỏ qua người đã học, đã tắt hoặc chưa có streak', async () => {
  const { svc, repo } = await env();
  const ymd = '2026-12-01';
  const mk = async (u, current = 3) => repo.saveStreak(u, { current, longest: current, lastDate: ymd, freezeUsedWeek: null });
  await mk('a');
  await mk('b');
  await mk('c');
  await mk('d', 0);
  await repo.setProfile('b', { streakReminder: false });
  await repo.addDailyActivity('c', '2026-12-02', { xp: 4 }); // đã học hôm nay
  const at19 = new Date('2026-12-02T12:00:00Z');
  assert.equal(await svc.runStreakReminders(new Date('2026-12-02T11:00:00Z')), 0); // 18:00
  assert.equal(await svc.runStreakReminders(at19), 1); // chỉ 'a'
  assert.equal(await svc.runStreakReminders(at19), 0); // chạy lại không gửi thêm
  assert.deepEqual((await repo.listNotificationsAll()).map((n) => `${n.userId}|${n.localDate}`), ['a|2026-12-02']);
});

test('cờ tính năng theo tenant: tắt leaderboard thì không ghi Redis nhưng vẫn lưu bản sao Postgres', async () => {
  const { svc, repo, redis, handlers } = await env({ flags: async (t) => ({ leaderboard: t !== 't1', quests: false }) });
  await svc.answerGraded(graded({ question_id: 'q1' }));
  assert.equal((await redis.keys('lb:*')).length, 0);
  assert.equal((await repo.getWeeklyRow('2026-11-30', 'u1')).xp, 2);
  const auth = { userId: 'u1', tenantId: 't1', classId: 'c1' };
  assert.equal((await handlers.leaderboard(auth, {})).status, 404);
  assert.equal((await handlers.quests(auth)).status, 404);
  // sự kiện không còn thưởng nhiệm vụ khi quests tắt
  await svc.answerGraded(graded({ question_id: 'q2' }));
  assert.equal((await repo.listQuestsAll()).length, 0);
});

test('xp.awarded được phát cho mỗi lần cộng điểm thật', async () => {
  const { svc, repo } = await env();
  await svc.answerGraded(graded({ question_id: 'q1' }));
  const e = (await repo.listOutbox()).find((x) => x.type === 'xp.awarded');
  assert.equal(e.points, 2);
  assert.equal(e.reason, 'CORRECT_ANSWER');
});

// ---- Giao dịch, Redis, học viên cá nhân, outbox, job ----

test('lỗi giữa chừng thì rollback toàn bộ (kể cả dấu đã xử lý) và giao lại sẽ chạy đúng một lần', async () => {
  const { svc, repo } = await env();
  const ev = graded({ question_id: 'q1' });
  const proto = Object.getPrototypeOf(repo);
  const original = proto.insertOutbox;
  proto.insertOutbox = async () => { throw new Error('outbox lỗi'); };
  try {
    await assert.rejects(() => svc.answerGraded(ev), /outbox lỗi/);
  } finally {
    proto.insertOutbox = original;
  }
  assert.equal((await repo.listLedgerAll()).length, 0);
  assert.equal(await repo.markProcessed('answer.graded', ev.event_id), true); // chưa bị đánh dấu
  await repo.testClearProcessed();
  assert.equal((await svc.answerGraded(ev)).awarded, 2);
  assert.equal(await repo.sumLedgerTotal('u1'), 2);
  assert.equal((await svc.answerGraded(ev)).duplicate, true);
});

test('Redis lỗi không làm hỏng việc cộng XP; reconcile dựng lại bảng từ Postgres', async () => {
  let failing = true;
  const { svc, repo } = await env({
    redis: (r) => new Proxy(r, {
      get(t, p) {
        if (p === 'zadd' && failing) return async () => { throw new Error('OOM command not allowed when used memory > maxmemory'); };
        const v = t[p];
        return typeof v === 'function' ? v.bind(t) : v;
      },
    }),
  });
  assert.equal((await svc.answerGraded(graded({ question_id: 'q1' }))).awarded, 2);
  assert.equal(await repo.sumLedgerTotal('u1'), 2);
  assert.equal((await repo.getWeeklyRow('2026-11-30', 'u1')).xp, 2);
  const auth = { userId: 'u1', tenantId: 't1', classId: 'c1' };
  const empty = await svc.getLeaderboard({ auth, scope: 'global', limit: 10, now: new Date('2026-12-02T05:00:00Z') });
  assert.equal(empty.entries.length, 0);
  failing = false;
  assert.equal(await svc.leaderboard.reconcile('2026-11-30'), 1);
  const board = await svc.getLeaderboard({ auth, scope: 'global', limit: 10, now: new Date('2026-12-02T05:00:00Z') });
  assert.equal(board.entries[0].xp, 2);
});

test('học viên cá nhân chưa thuộc trung tâm/lớp: vẫn tích XP và có mặt ở bảng toàn hệ thống', async () => {
  const { svc, repo, handlers } = await env();
  await svc.answerGraded(graded({ user_id: 'solo', tenant_id: null, class_id: null, question_id: 'q1' }));
  const rows = await repo.listLedgerAll();
  assert.equal(rows[0].tenantId, null);
  assert.equal(rows[0].classId, null);
  const auth = { userId: 'solo', tenantId: null, classId: null };
  const res = await handlers.leaderboard(auth, { scope: 'global' });
  assert.equal(res.status, 200);
  assert.equal(res.body.me.xp, 2);
  assert.equal((await handlers.leaderboard(auth, { scope: 'center' })).body.error.code, 'NO_CENTER');
  assert.equal((await handlers.leaderboard(auth, { scope: 'class' })).body.error.code, 'NO_CLASS');
});

test('múi giờ lấy từ sự kiện (user_tz) khi hợp lệ, bỏ qua khi sai', async () => {
  const { svc, repo } = await env();
  await svc.attemptSubmitted(submitted({ occurred_at: '2026-12-02T01:00:00Z', user_tz: 'America/New_York' })); // NY 12-01 20:00
  assert.equal((await repo.getProfile('u1')).tz, 'America/New_York');
  assert.equal((await repo.getStreak('u1')).lastDate, '2026-12-01');
  await svc.attemptSubmitted(submitted({ occurred_at: '2026-12-03T10:00:00Z', user_tz: 'Not/AZone' }));
  assert.equal((await repo.getProfile('u1')).tz, 'America/New_York');
});

test('outbox: mỗi sự kiện phát đi đúng một lần và có event_id duy nhất', async () => {
  const { svc } = await env();
  await svc.answerGraded(graded({ question_id: 'q1' }));
  await svc.answerGraded(graded({ question_id: 'q2' }));
  const sent = [];
  assert.equal(await svc.publishOutbox(async (e) => sent.push(e)), 2);
  assert.equal(await svc.publishOutbox(async (e) => sent.push(e)), 0);
  assert.equal(new Set(sent.map((e) => e.event_id)).size, 2);
  assert.ok(sent.every((e) => e.type === 'xp.awarded' && e.points === 2));
});

test('publish lỗi giữa chừng: sự kiện chưa gửi vẫn nằm trong outbox để gửi lại', async () => {
  const { svc } = await env();
  await svc.answerGraded(graded({ question_id: 'q1' }));
  await assert.rejects(() => svc.publishOutbox(async () => { throw new Error('Redis Streams lỗi'); }), /Streams/);
  const sent = [];
  assert.equal(await svc.publishOutbox(async (e) => sent.push(e)), 1);
});

test('runDayClose chốt "hôm qua theo giờ địa phương" và chạy lại không đổi kết quả', async () => {
  const { svc, repo } = await env();
  await repo.saveStreak('u1', { current: 3, longest: 3, lastDate: '2026-12-01', freezeUsedWeek: null });
  const now = new Date('2026-12-03T01:00:00Z'); // VN 08:00 ngày 12-03, hôm qua = 12-02 (đã lỡ)
  assert.equal(await svc.runDayClose(now), 1);
  const a = await repo.getStreak('u1');
  assert.deepEqual([a.current, a.lastDate, a.freezeUsedWeek], [3, '2026-12-02', '2026-11-30']);
  await svc.runDayClose(now);
  assert.deepEqual(await repo.getStreak('u1'), a);
});
