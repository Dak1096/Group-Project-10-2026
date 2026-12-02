'use strict';

// Sổ cái XP bất biến (append-only): chỉ INSERT, không UPDATE/DELETE.
// Tổng XP = tổng cột points. UNIQUE (event_id, reason) là lớp chống ghi đôi cuối cùng ở tầng DB.
class Ledger {
  constructor({ repo, config }) {
    this.repo = repo;
    this.config = config;
  }

  async award({ userId, tenantId, classId, eventId, reason, points, occurredAt, localDate, weekId, capGroup = 'general', maxPerDay = null }) {
    const existing = await this.repo.findLedger(eventId, reason);
    if (existing) return { duplicate: true, awarded: 0, requested: points, row: existing };

    // Trần 300 XP/ngày (tính theo ngày địa phương của người dùng, trên tổng ròng đã gồm các dòng bù trừ)
    const dayTotal = await this.repo.sumLedger(userId, { localDate });
    let allowed = Math.min(points, Math.max(0, this.config.xp.dailyCap - dayTotal));

    if (capGroup === 'pronunciation') {
      const used = await this.repo.sumLedger(userId, { localDate, baseReason: 'PRONUNCIATION_PASS' });
      allowed = Math.min(allowed, Math.max(0, this.config.pronunciation.dailyCap - used));
    }
    if (maxPerDay !== null) {
      const n = await this.repo.countLedger(userId, { localDate, reason });
      if (n >= maxPerDay) allowed = 0;
    }

    // Vẫn ghi dòng 0 điểm khi bị chặn trần để có dấu vết kiểm toán và phát lại không cộng bù muộn
    let row;
    try {
      row = await this.repo.insertLedger({
        userId, tenantId, classId: classId ?? null, eventId, reason, points: allowed,
        refEventId: null, localDate, weekId, occurredAt, meta: { requested: points },
      });
    } catch (e) {
      if (e && e.code === 'UNIQUE') return { duplicate: true, awarded: 0, requested: points, row: null };
      throw e;
    }
    if (allowed > 0) await this.repo.addDailyActivity(userId, localDate, { xp: allowed });
    return { duplicate: false, awarded: allowed, requested: points, capped: allowed < points, row };
  }

  // Giáo viên hủy/sửa kết quả: KHÔNG sửa hay xóa dòng cũ, chỉ ghi thêm dòng bù trừ mang số âm,
  // kèm ref_event_id trỏ về sự kiện gốc. Mỗi dòng gốc chỉ được bù trừ một lần.
  async reverse({ adjustmentEventId, refEventIds, userId, occurredAt }) {
    const created = [];
    for (const ref of refEventIds) {
      const rows = (await this.repo.listLedgerByEvent(ref)).filter(
        (r) => r.userId === userId && r.points > 0 && !r.reason.startsWith('ADJUST:'),
      );
      for (const r of rows) {
        if (await this.repo.findCompensation(r.eventId, r.reason)) continue;
        try {
          const row = await this.repo.insertLedger({
            userId, tenantId: r.tenantId, classId: r.classId,
            eventId: `${adjustmentEventId}#${r.id}`, reason: `ADJUST:${r.reason}`,
            points: -r.points, refEventId: r.eventId,
            localDate: r.localDate, weekId: r.weekId, occurredAt, meta: { adjusts_row: r.id },
          });
          await this.repo.addDailyActivity(userId, r.localDate, { xp: -r.points });
          created.push(row);
        } catch (e) {
          if (!(e && e.code === 'UNIQUE')) throw e;
        }
      }
    }
    return created;
  }
}

module.exports = { Ledger };
