'use strict';
const fs = require('fs');
const path = require('path');

function deepMerge(a, b) {
  if (b === undefined) return a;
  if (a && typeof a === 'object' && !Array.isArray(a) && b && typeof b === 'object' && !Array.isArray(b)) {
    const out = { ...a };
    for (const k of Object.keys(b)) out[k] = deepMerge(a[k], b[k]);
    return out;
  }
  return b;
}

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    Object.values(o).forEach(deepFreeze);
  }
  return o;
}

function assertPositive(cfg, keys) {
  for (const k of keys) {
    const v = k.split('.').reduce((o, p) => (o == null ? o : o[p]), cfg);
    if (typeof v !== 'number' || !(v > 0)) throw new Error(`Config không hợp lệ: ${k} phải là số dương`);
  }
}

// Mọi con số (XP, trần, ngưỡng...) nằm ở file JSON; chỉnh theo dữ liệu thật không cần sửa code.
function loadConfig(overrides = {}) {
  const file = path.join(__dirname, '..', 'config', 'gamification.config.json');
  const cfg = deepMerge(JSON.parse(fs.readFileSync(file, 'utf8')), overrides);
  assertPositive(cfg, [
    'xp.dailyCap', 'xp.chatbotAskMaxPerDay', 'level.base', 'level.exponent',
    'streak.minXpForDay', 'pronunciation.dailyCap', 'pronunciation.passXp',
    'pronunciation.rescoreWindowSeconds', 'quests.perDay', 'sessions.minQuestions',
  ]);
  return deepFreeze(cfg);
}

function loadBadges(file) {
  const p = file || path.join(__dirname, '..', 'config', 'badges.json');
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

module.exports = { loadConfig, loadBadges, deepMerge };
