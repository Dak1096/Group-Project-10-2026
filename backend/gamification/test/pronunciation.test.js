'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { env, pron, at, T0 } = require('./helpers');

test('mục đạt: +5 XP, combo tăng; trượt thì combo về 0', async () => {
  const { svc } = await env();
  assert.deepEqual(await svc.pronunciationScored(pron()), { passed: true, awarded: 5, combo: 1 });
  assert.deepEqual(await svc.pronunciationScored(pron({ sentence_score: 70 })), { passed: false, awarded: 0, combo: 0 });
});

test('quy tắc đạt: từ đỏ, lỗi chắc chắn trên âm mục tiêu chặn; lỗi không chắc thì vẫn đạt', async () => {
  const { svc } = await env();
  const redWord = pron({ sentence_score: 95, words: [{ word: 'a', score: 59 }, { word: 'b', score: 100 }] });
  assert.equal((await svc.pronunciationScored(redWord)).passed, false);
  const targetErr = pron({ sentence_score: 95, errors: [{ type: 'DELETION', confident: true, on_target_sound: true }] });
  assert.equal((await svc.pronunciationScored(targetErr)).passed, false);
  const unsure = pron({ sentence_score: 95, errors: [{ type: 'DELETION', confident: false, on_target_sound: true }] });
  assert.equal((await svc.pronunciationScored(unsure)).passed, true);
  const nonTarget = pron({ sentence_score: 95, errors: [{ type: 'SUBSTITUTION', confident: true, on_target_sound: false }] });
  assert.equal((await svc.pronunciationScored(nonTarget)).passed, true);
});

test('chống gian lận: audio kém, audio trùng hash, chấm lại trong 1 phút bị bỏ qua và không cắt combo', async () => {
  const { svc } = await env();
  const first = pron({ item_id: 'i1', audio_hash: 'hA' });
  await svc.pronunciationScored(first);
  const lowQ = await svc.pronunciationScored(pron({ audio_quality_ok: false, sentence_score: 10 }));
  assert.equal(lowQ.ignored, 'LOW_QUALITY');
  const dup = await svc.pronunciationScored(pron({ audio_hash: 'hA' }));
  assert.equal(dup.ignored, 'DUPLICATE_AUDIO');
  const soon = await svc.pronunciationScored(pron({ item_id: 'i1', audio_hash: 'hB', occurred_at: at(T0, 59), sentence_score: 10 }));
  assert.equal(soon.ignored, 'RESCORE_TOO_SOON');
  const later = await svc.pronunciationScored(pron({ item_id: 'i1', audio_hash: 'hC', occurred_at: at(T0, 61) }));
  assert.deepEqual(later, { passed: true, awarded: 5, combo: 2 }); // combo vẫn còn nguyên
});

test('huy hiệu combo 5 và combo 10', async () => {
  const { svc, repo } = await env();
  for (let i = 0; i < 4; i++) await svc.pronunciationScored(pron());
  assert.equal(await repo.hasBadge('u1', 'combo_5'), false);
  await svc.pronunciationScored(pron());
  assert.equal(await repo.hasBadge('u1', 'combo_5'), true);
  assert.equal(await repo.hasBadge('u1', 'combo_10'), false);
  for (let i = 0; i < 5; i++) await svc.pronunciationScored(pron());
  assert.equal(await repo.hasBadge('u1', 'combo_10'), true);
});

test('trần 100 XP phát âm mỗi ngày: vượt trần vẫn tính đạt và nối combo nhưng không thêm XP', async () => {
  const { svc, repo } = await env();
  let last;
  for (let i = 0; i < 25; i++) last = await svc.pronunciationScored(pron());
  assert.equal(await repo.sumLedger('u1', { baseReason: 'PRONUNCIATION_PASS' }), 100);
  assert.deepEqual(last, { passed: true, awarded: 0, combo: 25 });
});

test('phát lại cùng chuỗi sự kiện phát âm hai lần cho kết quả giống hệt', async () => {
  const { svc, repo } = await env();
  const seq = [pron(), pron(), pron({ sentence_score: 50 }), pron()];
  for (const e of seq) await svc.pronunciationScored(e);
  const snapshot = async () => JSON.stringify([await repo.getPronState('u1'), (await repo.listLedgerAll()).map((r) => [r.eventId, r.points])]);
  const snap = await snapshot();
  for (const e of seq) await svc.pronunciationScored(e);
  assert.equal(await snapshot(), snap);
});

test('nhiệm vụ luyện âm yếu nhận tiến độ từ item_phonemes', async () => {
  const { svc, repo } = await env();
  await svc.masteryUpdated({ event_id: 'm1', user_id: 'u1', tenant_id: 't1', occurred_at: T0, weak_phonemes: ['/θ/'] });
  const { quests } = await svc.getQuests('u1', new Date(T0));
  assert.ok(quests.some((q) => q.type === 'PHONEME_FOCUS'));
  for (let i = 0; i < 3; i++) await svc.pronunciationScored(pron({ item_phonemes: ['/θ/', '/s/'] }));
  assert.equal(await repo.sumLedger('u1', { baseReason: 'QUEST_REWARD' }), 15 + 0); // PHONEME_FOCUS +15
});
