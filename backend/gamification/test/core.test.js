'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadConfig } = require('../src/config');
const { xpForLevel, levelFor, levelProgress } = require('../src/xp');
const { localDate, localHour, addDays, weekStart, vnWeekId } = require('../src/dates');
const S = require('../src/streak');

const cfg = loadConfig();

test('level: 100 x n^1.5, bắt đầu level 1 ở 0 XP', () => {
  assert.equal(xpForLevel(1, cfg), 100);
  assert.equal(xpForLevel(4, cfg), 800);
  assert.equal(levelFor(0, cfg), 1);
  assert.equal(levelFor(99, cfg), 1);
  assert.equal(levelFor(100, cfg), 2);
  assert.equal(levelFor(-50, cfg), 1);
  const p = levelProgress(150, cfg);
  assert.equal(p.level, 2);
  assert.equal(p.xp_into_level, 50);
  assert.equal(p.next_level_at, xpForLevel(2, cfg));
});

test('ngày địa phương: ranh giới nửa đêm Việt Nam và DST Mỹ', () => {
  assert.equal(localDate(new Date('2026-12-01T16:59:00Z'), 'Asia/Ho_Chi_Minh'), '2026-12-01');
  assert.equal(localDate(new Date('2026-12-01T17:01:00Z'), 'Asia/Ho_Chi_Minh'), '2026-12-02');
  // New York chuyển giờ mùa hè ngày 2026-03-08
  assert.equal(localDate(new Date('2026-03-09T03:59:00Z'), 'America/New_York'), '2026-03-08');
  assert.equal(localDate(new Date('2026-03-09T04:00:00Z'), 'America/New_York'), '2026-03-09');
  assert.equal(localHour(new Date('2026-12-02T12:00:00Z'), 'Asia/Ho_Chi_Minh'), 19);
  assert.equal(localHour(new Date('2026-12-01T17:00:00Z'), 'Asia/Ho_Chi_Minh'), 0);
});

test('tuần bảng xếp hạng reset thứ Hai 00:00 giờ Việt Nam', () => {
  assert.equal(weekStart('2026-12-02'), '2026-11-30');
  assert.equal(weekStart('2026-11-30'), '2026-11-30');
  assert.equal(weekStart('2026-12-06'), '2026-11-30');
  assert.equal(vnWeekId(new Date('2026-11-29T16:59:59Z')), '2026-11-23'); // Chủ nhật 23:59:59 VN
  assert.equal(vnWeekId(new Date('2026-11-29T17:00:00Z')), '2026-11-30'); // thứ Hai 00:00:00 VN
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
});

function run(dates, start = S.newStreak()) {
  return dates.reduce((st, d) => S.registerActive(st, d).state, start);
}

test('streak: các ngày liên tiếp cộng dồn, cùng ngày không cộng đôi', () => {
  assert.equal(run(['2026-12-01', '2026-12-02', '2026-12-03']).current, 3);
  assert.equal(run(['2026-12-01', '2026-12-01', '2026-12-01']).current, 1);
});

test('streak: DST không làm lệch (ngày tính theo lịch)', () => {
  const dates = [
    new Date('2026-03-07T20:00:00Z'), new Date('2026-03-08T20:00:00Z'), new Date('2026-03-09T20:00:00Z'),
  ].map((d) => localDate(d, 'America/New_York'));
  assert.deepEqual(dates, ['2026-03-07', '2026-03-08', '2026-03-09']);
  assert.equal(run(dates).current, 3);
});

test('streak: lỡ một ngày được freeze che, lỡ lần hai trong tuần thì về 1', () => {
  // 12-01 (Thứ Ba) -> lỡ 12-02 (freeze) -> 12-03
  let st = run(['2026-12-01', '2026-12-03']);
  assert.equal(st.current, 2);
  // lỡ tiếp 12-04 trong cùng tuần: hết freeze
  st = run(['2026-12-05'], st);
  assert.equal(st.current, 1);
});

test('streak: lỡ hai ngày liên tiếp thì mất streak', () => {
  assert.equal(run(['2026-12-01', '2026-12-04']).current, 1);
});

test('streak: freeze được làm mới mỗi tuần', () => {
  // Tuần 11-23: lỡ 11-26 (freeze). Học đều đến 12-01. Tuần 11-30: lỡ 12-02 (freeze mới) rồi học 12-03.
  const st = run(['2026-11-25', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-03']);
  assert.equal(st.current, 7);
});

test('streak: view hiển thị đúng khi chưa học hôm nay và khi đã mất', () => {
  const st = run(['2026-12-01', '2026-12-02']);
  assert.deepEqual(S.view(st, '2026-12-02'), { current: 2, longest: 2, activeToday: true, freezeAvailable: true });
  assert.equal(S.view(st, '2026-12-03').current, 2); // chưa học hôm nay nhưng chưa mất
  assert.equal(S.view(st, '2026-12-04').current, 2); // được freeze che 12-03
  assert.equal(S.view(st, '2026-12-05').current, 0); // lỡ 12-03 và 12-04
});

test('streak: sự kiện trễ (ngày <= lastDate) không đổi gì', () => {
  const st = run(['2026-12-03']);
  const r = S.registerActive(st, '2026-12-02');
  assert.equal(r.changed, false);
});
