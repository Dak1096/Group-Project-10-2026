'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { env, graded, at, T0 } = require('./helpers');

const NOW = new Date('2026-12-02T05:00:00Z');
const authOf = (userId, tenantId, classId) => ({ userId, tenantId, classId });

test('bảng xếp hạng cập nhật ngay sau khi nộp bài và xếp theo XP', async () => {
  const { svc } = await env();
  await svc.answerGraded(graded({ user_id: 'u1', question_id: 'a' }));
  await svc.answerGraded(graded({ user_id: 'u2', question_id: 'b' }));
  await svc.answerGraded(graded({ user_id: 'u2', question_id: 'c' }));
  const t0 = Date.now();
  const board = await svc.getLeaderboard({ auth: authOf('u1', 't1', 'c1'), scope: 'class', limit: 10, now: NOW });
  assert.ok(Date.now() - t0 < 2000);
  assert.deepEqual(board.entries.map((e) => [e.rank, e.xp]), [[1, 4], [2, 2]]);
  assert.deepEqual(board.me, { rank: 2, xp: 2 });
  assert.equal(board.entries[1].is_me, true);
});

test('hòa điểm: ai đạt mốc điểm sớm hơn xếp trên', async () => {
  const { svc } = await env();
  await svc.answerGraded(graded({ user_id: 'late', question_id: 'a', occurred_at: at(T0, 3600) }));
  await svc.answerGraded(graded({ user_id: 'early', question_id: 'b', occurred_at: T0 }));
  const board = await svc.getLeaderboard({ auth: authOf('early', 't1', 'c1'), scope: 'class', limit: 10, now: NOW });
  assert.deepEqual(board.entries.map((e) => e.xp), [2, 2]);
  assert.equal(board.entries[0].is_me, true);
  assert.equal(board.me.rank, 1);
});

test('reset thứ Hai 00:00 giờ Việt Nam: XP trước mốc nằm ở tuần cũ', async () => {
  const { svc } = await env();
  await svc.answerGraded(graded({ question_id: 'a', occurred_at: '2026-11-29T16:59:59Z' })); // Chủ nhật VN
  await svc.answerGraded(graded({ question_id: 'b', occurred_at: '2026-11-29T17:00:00Z' })); // thứ Hai VN
  const auth = authOf('u1', 't1', 'c1');
  const newWeek = await svc.getLeaderboard({ auth, scope: 'global', limit: 10, now: new Date('2026-11-30T01:00:00Z') });
  const oldWeek = await svc.getLeaderboard({ auth, scope: 'global', limit: 10, now: new Date('2026-11-29T10:00:00Z') });
  assert.equal(newWeek.week_id, '2026-11-30');
  assert.equal(newWeek.entries[0].xp, 2);
  assert.equal(oldWeek.week_id, '2026-11-23');
  assert.equal(oldWeek.entries[0].xp, 2);
});

test('phạm vi lớp, trung tâm, toàn hệ thống', async () => {
  const { svc } = await env();
  await svc.answerGraded(graded({ user_id: 'u1', tenant_id: 't1', class_id: 'c1', question_id: 'a' }));
  await svc.answerGraded(graded({ user_id: 'u2', tenant_id: 't1', class_id: 'c2', question_id: 'b' }));
  await svc.answerGraded(graded({ user_id: 'u3', tenant_id: 't2', class_id: 'c3', question_id: 'c' }));
  const auth = authOf('u1', 't1', 'c1');
  const size = async (scope) => (await svc.getLeaderboard({ auth, scope, limit: 10, now: NOW })).entries.length;
  assert.equal(await size('class'), 1);
  assert.equal(await size('center'), 2);
  assert.equal(await size('global'), 3);
});

test('API: phạm vi lớp lấy từ phiên đăng nhập, không tin scopeId từ query', async () => {
  const { svc, handlers } = await env();
  await svc.answerGraded(graded({ user_id: 'u1', class_id: 'c1', question_id: 'a' }));
  await svc.answerGraded(graded({ user_id: 'u2', class_id: 'c2', question_id: 'b' }));
  await svc.answerGraded(graded({ user_id: 'u2', class_id: 'c2', question_id: 'c' }));
  const res = await handlers.leaderboard(authOf('u1', 't1', 'c1'), { scope: 'class', scopeId: 'c2' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.entries.map((e) => e.xp), [2]);
  assert.equal((await handlers.leaderboard(authOf('u1', 't1', 'c1'), { scope: 'zzz' })).status, 400);
  assert.equal((await handlers.leaderboard(authOf('u1', 't1', null), { scope: 'class' })).status, 400);
});

test('ẩn khỏi bảng: không hiện trong top/hạng, hiện lại khi bỏ ẩn; nickname thay tên', async () => {
  const { svc, handlers, redis } = await env();
  await svc.answerGraded(graded({ user_id: 'u1', question_id: 'a' }));
  await svc.answerGraded(graded({ user_id: 'u2', question_id: 'b' }));
  const a1 = authOf('u1', 't1', 'c1');
  assert.equal((await handlers.privacy(a1, {}, { hidden: true })).status, 200);
  let board = await svc.getLeaderboard({ auth: a1, scope: 'class', limit: 10, now: NOW });
  assert.equal(board.entries.length, 1);
  assert.equal(board.me, null);

  await svc.answerGraded(graded({ user_id: 'u1', question_id: 'c' })); // vẫn tích XP nhưng không vào Redis
  assert.equal(await redis.zscore('lb:2026-11-30:class:c1', 'u1'), null);

  await handlers.privacy(a1, {}, { hidden: false, nickname: 'Mai Anh' });
  board = await svc.getLeaderboard({ auth: a1, scope: 'class', limit: 10, now: NOW });
  assert.equal(board.entries.length, 2);
  assert.equal(board.entries[0].display_name, 'Mai Anh');
  assert.equal(board.entries[0].xp, 4);
  assert.match(board.entries[1].display_name, /^Learner-/);
  assert.equal((await handlers.privacy(a1, {}, { nickname: '<script>' })).status, 400);
});

test('reconcile dựng lại sorted set từ bản sao Postgres', async () => {
  const { svc, redis } = await env();
  await svc.answerGraded(graded({ user_id: 'u1', question_id: 'a' }));
  await svc.answerGraded(graded({ user_id: 'u2', question_id: 'b' }));
  await svc.answerGraded(graded({ user_id: 'u2', question_id: 'c' }));
  await redis.flushall(); // Redis mất dữ liệu
  assert.equal(await svc.leaderboard.reconcile('2026-11-30'), 2);
  const board = await svc.getLeaderboard({ auth: authOf('u1', 't1', 'c1'), scope: 'global', limit: 10, now: NOW });
  assert.deepEqual(board.entries.map((e) => e.xp), [4, 2]);
});
