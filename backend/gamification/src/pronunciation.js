'use strict';

function colorOf(word, cfg) {
  if (word.color) return word.color;
  if (word.score < cfg.redBelow) return 'red';
  return word.score >= cfg.greenFrom ? 'green' : 'yellow';
}

// Quy tắc «đạt» ở mục 6.4: điểm câu >= 85, không có từ đỏ, không có lỗi CHẮC CHẮN trên âm mục tiêu.
// Lỗi dưới ngưỡng tin cậy (confident=false) chỉ là «không chắc», không làm trượt và không cắt combo.
function isPassed(ev, cfg) {
  if (typeof ev.sentence_score !== 'number' || ev.sentence_score < cfg.passScore) return false;
  if ((ev.words || []).some((w) => colorOf(w, cfg) === 'red')) return false;
  if ((ev.errors || []).some((e) => e.confident && e.on_target_sound)) return false;
  return true;
}

module.exports = { isPassed, colorOf };
