'use strict';

// Cách hiểu công thức "XP cần cho level n = 100 × n^1.5":
// bắt đầu ở level 1 với 0 XP; muốn lên level n+1 cần tổng XP tích lũy >= 100 × n^1.5.
// (level 2 ở 100 XP, level 3 ở 283 XP, level 4 ở 520 XP...). Nhóm có thể đổi cách hiểu ở đây.
function xpForLevel(n, cfg) {
  return Math.round(cfg.level.base * Math.pow(n, cfg.level.exponent));
}

function levelFor(totalXp, cfg) {
  const xp = Math.max(0, totalXp);
  let n = 1;
  while (xp >= xpForLevel(n, cfg)) n++;
  return n;
}

function levelProgress(totalXp, cfg) {
  const xp = Math.max(0, totalXp);
  const level = levelFor(xp, cfg);
  const floor = level === 1 ? 0 : xpForLevel(level - 1, cfg);
  const next = xpForLevel(level, cfg);
  return { level, xp_into_level: xp - floor, xp_for_next_level: next - floor, next_level_at: next };
}

module.exports = { xpForLevel, levelFor, levelProgress };
