'use strict';
const { addDays, weekStart } = require('./dates');

// Trạng thái streak: { current, longest, lastDate, freezeUsedWeek }
// lastDate = ngày cuối cùng đã được xử lý (có học, hoặc được streak freeze che).
// Toàn bộ là hàm thuần: cùng đầu vào luôn cho cùng đầu ra, nên job chốt ngày chạy lại không sao.

function newStreak() {
  return { current: 0, longest: 0, lastDate: null, freezeUsedWeek: null };
}

// Xử lý các ngày KHÔNG có hoạt động từ sau lastDate đến throughDate.
// Mỗi tuần (thứ Hai-Chủ nhật, theo ngày bị lỡ) có 1 lần freeze; hết freeze thì streak về 0.
function resolveThrough(state, throughDate) {
  const s = { ...state };
  if (s.lastDate === null || s.lastDate >= throughDate) return s;
  if (s.current === 0) {
    s.lastDate = throughDate;
    return s;
  }
  let d = s.lastDate;
  while (d < throughDate) {
    const day = addDays(d, 1);
    const wk = weekStart(day);
    if (s.freezeUsedWeek === wk) {
      s.current = 0;
      s.lastDate = throughDate;
      return s;
    }
    s.freezeUsedWeek = wk; // ngày này được freeze che: giữ streak, không cộng
    d = day;
    s.lastDate = day;
  }
  return s;
}

// Ghi nhận ngày `date` đã đủ điều kiện (>= 1 phiên hoặc >= 20 XP).
// Sự kiện trễ có ngày <= lastDate không sửa được streak (không cộng đôi, cũng không phá streak).
function registerActive(state, date) {
  if (state.lastDate !== null && date <= state.lastDate) return { state, changed: false };
  const s = state.lastDate === null ? { ...state } : resolveThrough(state, addDays(date, -1));
  s.current = s.current > 0 ? s.current + 1 : 1;
  s.longest = Math.max(s.longest, s.current);
  s.lastDate = date;
  return { state: s, changed: true };
}

// Streak hiển thị cho người dùng vào ngày `today` (không ghi DB).
function view(state, today) {
  if (state.lastDate === null) {
    return { current: 0, longest: state.longest, activeToday: false, freezeAvailable: true };
  }
  const resolved = resolveThrough(state, addDays(today, -1));
  return {
    current: resolved.current,
    longest: state.longest,
    activeToday: state.lastDate === today,
    freezeAvailable: resolved.freezeUsedWeek !== weekStart(today),
  };
}

module.exports = { newStreak, resolveThrough, registerActive, view };
