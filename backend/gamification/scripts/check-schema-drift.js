'use strict';
// So khớp prisma/gamification.prisma với prisma/gamification.sql: cùng tập bảng, cùng tập cột, cùng cột nullable.
// Chạy: node scripts/check-schema-drift.js  (thoát mã 1 nếu lệch)
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '..', 'prisma');
const prisma = fs.readFileSync(path.join(dir, 'gamification.prisma'), 'utf8');
const sql = fs.readFileSync(path.join(dir, 'gamification.sql'), 'utf8');

const fromPrisma = {};
for (const m of prisma.matchAll(/model\s+\w+\s*\{([\s\S]*?)\n\}/g)) {
  const body = m[1];
  const table = (body.match(/@@map\("([^"]+)"\)/) || [])[1];
  const cols = {};
  for (const line of body.split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('//') || t.startsWith('@@')) continue;
    const f = t.match(/^(\w+)\s+(\w+)(\?)?(\[\])?/);
    if (!f) continue;
    const name = (t.match(/@map\("([^"]+)"\)/) || [])[1] || f[1];
    cols[name] = !!f[3];
  }
  fromPrisma[table] = cols;
}

const fromSql = {};
for (const m of sql.matchAll(/CREATE TABLE (\w+) \(([\s\S]*?)\n\);/g)) {
  const cols = {};
  for (const line of m[2].split('\n')) {
    const t = line.trim().replace(/,$/, '');
    if (!t || t.startsWith('PRIMARY KEY')) continue;
    const f = t.match(/^"?(\w+)"?\s+(.*)$/);
    cols[f[1]] = !/NOT NULL|PRIMARY KEY/.test(f[2]);
  }
  fromSql[m[1]] = cols;
}

const problems = [];
for (const t of new Set([...Object.keys(fromPrisma), ...Object.keys(fromSql)])) {
  if (!fromPrisma[t]) { problems.push(`bảng ${t} chỉ có trong .sql`); continue; }
  if (!fromSql[t]) { problems.push(`bảng ${t} chỉ có trong .prisma`); continue; }
  for (const c of new Set([...Object.keys(fromPrisma[t]), ...Object.keys(fromSql[t])])) {
    if (!(c in fromPrisma[t])) problems.push(`${t}.${c} chỉ có trong .sql`);
    else if (!(c in fromSql[t])) problems.push(`${t}.${c} chỉ có trong .prisma`);
    else if (fromPrisma[t][c] !== fromSql[t][c]) problems.push(`${t}.${c} khác nullable (prisma=${fromPrisma[t][c]}, sql=${fromSql[t][c]})`);
  }
}
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`Khớp: ${Object.keys(fromPrisma).length} bảng`);
