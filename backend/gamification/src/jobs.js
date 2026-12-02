'use strict';

// Chạy các job định kỳ trong MỘT tiến trình worker (docker compose --profile worker).
// Giả định chỉ có một bản worker; nếu chạy nhiều bản thì các job vẫn an toàn (idempotent) nhưng tốn công lặp.
//   - outbox:    phát xp.awarded / badge.unlocked đi, mỗi vài giây
//   - reminders: nhắc streak 19:00 giờ địa phương (chạy mỗi 15 phút, mỗi người tối đa 1 thông báo/ngày)
//   - dayClose:  chốt streak cho "hôm qua", mỗi giờ
function startJobs({ service, publish, intervalsMs = {}, logger = console, now = () => new Date() }) {
  const iv = { outbox: 2000, reminders: 15 * 60 * 1000, dayClose: 60 * 60 * 1000, ...intervalsMs };
  const timers = [];
  const guard = (name, fn) => {
    let busy = false;
    return async () => {
      if (busy) return;
      busy = true;
      try {
        await fn();
      } catch (e) {
        logger.error(`[gamification] job ${name} lỗi: ${e.message}`);
      } finally {
        busy = false;
      }
    };
  };
  if (publish) timers.push(setInterval(guard('outbox', () => service.publishOutbox(publish)), iv.outbox));
  timers.push(setInterval(guard('reminders', () => service.runStreakReminders(now())), iv.reminders));
  timers.push(setInterval(guard('dayClose', () => service.runDayClose(now())), iv.dayClose));
  timers.forEach((t) => t.unref && t.unref());
  return () => timers.forEach(clearInterval);
}

module.exports = { startJobs };
