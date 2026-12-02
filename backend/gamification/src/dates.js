'use strict';
// Ngày luôn là chuỗi 'YYYY-MM-DD' và được cộng/trừ theo lịch, không theo 24 giờ,
// nên ngày chuyển giờ (DST) không làm lệch streak.

const dateFmt = new Map();
const hourFmt = new Map();
const VN_OFFSET_MS = 7 * 3600 * 1000;
const DAY_MS = 86400000;
const WEEK_MS = 7 * DAY_MS;

function localDate(date, tz) {
  let f = dateFmt.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
    dateFmt.set(tz, f);
  }
  return f.format(date);
}

function localHour(date, tz) {
  let f = hourFmt.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' });
    hourFmt.set(tz, f);
  }
  return Number(f.format(date)) % 24;
}

function addDays(ds, n) {
  const [y, m, d] = ds.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

function daysBetween(a, b) {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY_MS);
}

// Thứ Hai của tuần chứa ngày ds
function weekStart(ds) {
  const dow = (new Date(ds + 'T00:00:00Z').getUTCDay() + 6) % 7;
  return addDays(ds, -dow);
}

// Tuần của bảng xếp hạng luôn theo giờ Việt Nam (UTC+7, không có DST), reset thứ Hai 00:00
function vnWeekId(date) {
  const ds = new Date(date.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
  return weekStart(ds);
}

function weekStartMs(weekId) {
  return Date.parse(weekId + 'T00:00:00+07:00');
}

module.exports = { localDate, localHour, addDays, daysBetween, weekStart, vnWeekId, weekStartMs, WEEK_MS };
