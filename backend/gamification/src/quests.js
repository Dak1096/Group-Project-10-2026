'use strict';

// 3 nhiệm vụ mỗi ngày, chọn theo KC yếu và âm yếu lấy từ sự kiện mastery.updated của Adaptive.
// Tạo một lần cho mỗi (người dùng, ngày): gọi lại trả đúng bộ cũ.
class Quests {
  constructor({ repo, config }) {
    this.repo = repo;
    this.config = config;
  }

  _make(userId, localDate, slot, type, params = {}) {
    const t = this.config.quests.templates[type];
    const text = t.text
      .replace('{target}', t.target)
      .replace('{kc_name}', params.kc_name || '')
      .replace('{phoneme}', params.phoneme || '');
    return {
      id: `${userId}:${localDate}:${slot}`, userId, localDate, slot, type, params, text,
      target: t.target, progress: 0, reward: t.reward, completedAt: null, rewardedAt: null,
    };
  }

  async ensureDaily(userId, localDate) {
    const existing = await this.repo.findQuestsForDate(userId, localDate);
    if (existing.length) return existing;

    const picks = [];
    const weakKc = (await this.repo.listWeakKc(userId))[0];
    if (weakKc) picks.push(['ANSWER_KC', { kc_id: weakKc.kcId, kc_name: weakKc.name || weakKc.kcId }]);
    const weakPhoneme = (await this.repo.getWeakPhonemes(userId))[0];
    if (weakPhoneme) picks.push(['PHONEME_FOCUS', { phoneme: weakPhoneme }]);
    for (const type of ['COMPLETE_SESSION', 'DUE_REVIEW', 'PASS_PRONUNCIATION']) {
      if (picks.length < this.config.quests.perDay && !picks.some(([t]) => t === type)) picks.push([type, {}]);
    }
    const rows = picks.slice(0, this.config.quests.perDay).map(([type, params], i) => this._make(userId, localDate, i + 1, type, params));
    await this.repo.insertQuests(rows); // trùng (user, ngày, slot) thì bỏ qua, nên đọc lại bộ đã lưu
    return this.repo.findQuestsForDate(userId, localDate);
  }

  // Cộng tiến độ cho các nhiệm vụ khớp; trả về danh sách nhiệm vụ vừa hoàn thành (để service cộng thưởng).
  async progress(userId, localDate, type, amount = 1, match = {}) {
    const quests = await this.ensureDaily(userId, localDate);
    const done = [];
    for (const q of quests) {
      if (q.type !== type || q.completedAt) continue;
      if (type === 'ANSWER_KC' && !(match.kcIds || []).includes(q.params.kc_id)) continue;
      if (type === 'PHONEME_FOCUS' && !(match.phonemes || []).includes(q.params.phoneme)) continue;
      const progress = Math.min(q.target, q.progress + amount);
      const completed = progress >= q.target;
      const updated = await this.repo.updateQuest(q.id, { progress, completedAt: completed ? match.at : null });
      if (completed) done.push(updated);
    }
    return done;
  }
}

module.exports = { Quests };
