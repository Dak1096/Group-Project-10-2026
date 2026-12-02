'use strict';

const METRICS = [
  'streak_current', 'streak_longest', 'xp_total', 'level', 'sessions_completed',
  'perfect_sessions', 'mastered_vocab', 'pron_max_combo', 'pron_passed',
];
const OPS = {
  '>=': (a, b) => a >= b,
  '>': (a, b) => a > b,
  '==': (a, b) => a === b,
  '<=': (a, b) => a <= b,
  '<': (a, b) => a < b,
};

// Mỗi huy hiệu là một luật JSON (config/badges.json): các điều kiện được AND với nhau.
// Thêm huy hiệu mới chỉ cần thêm JSON, không sửa code.
class Badges {
  constructor({ repo, defs }) {
    this.repo = repo;
    this.defs = defs;
    for (const d of defs) {
      if (!d.id || !Array.isArray(d.conditions) || d.conditions.length === 0) throw new Error(`Huy hiệu không hợp lệ: ${d.id}`);
      for (const c of d.conditions) {
        if (!METRICS.includes(c.metric) || !OPS[c.op] || typeof c.value !== 'number') {
          throw new Error(`Điều kiện huy hiệu không hợp lệ (${d.id}): ${JSON.stringify(c)}`);
        }
      }
    }
  }

  // Mở khóa idempotent: unlockBadge trả false nếu đã có (UNIQUE user_id + badge_id), nên chỉ phát badge.unlocked một lần.
  async evaluate(userId, metrics, at) {
    const unlocked = [];
    for (const def of this.defs) {
      if (await this.repo.hasBadge(userId, def.id)) continue;
      const ok = def.conditions.every((c) => OPS[c.op](metrics[c.metric] ?? 0, c.value));
      if (ok && (await this.repo.unlockBadge(userId, def.id, at))) unlocked.push(def);
    }
    return unlocked;
  }
}

module.exports = { Badges, METRICS };
