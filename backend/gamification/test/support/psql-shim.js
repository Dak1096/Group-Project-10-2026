'use strict';
// CHỈ DÙNG CHO TEST trong môi trường không cài được Prisma: mô phỏng phần $queryRaw / $executeRaw / $transaction
// của Prisma Client bằng một phiên `psql` duy nhất tới Postgres thật. Kiểm chứng được SQL, giao dịch, rollback,
// ràng buộc UNIQUE, ON CONFLICT, khóa advisory. KHÔNG kiểm chứng phần gắn kết Prisma (kiểu trả về BigInt/Date...);
// phần đó cần chạy bộ test với GAMIF_BACKEND=prisma trên máy nhóm.
const { spawn } = require('node:child_process');

const MARK = '@@END@@';

function literal(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number' || typeof v === 'bigint') return String(v);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (v instanceof Date) return `'${v.toISOString()}'`;
  return `'${String(v).replace(/'/g, "''")}'`;
}

class PsqlClient {
  // GAMIF_PSQL_DIRECT=1: gọi thẳng `psql` với biến PGHOST/PGUSER/PGPASSWORD (dùng cho CI có service container)
  constructor({ database, runAs = process.env.GAMIF_PSQL_DIRECT ? null : 'postgres' }) {
    const args = ['-X', '-q', '-A', '-t', '-d', database];
    const cmd = runAs ? ['runuser', ['-u', runAs, '--', 'psql', ...args]] : ['psql', args];
    this.proc = spawn(cmd[0], cmd[1], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.out = '';
    this.err = '';
    this.waiter = null;
    this.chain = Promise.resolve();
    this.proc.stdout.on('data', (d) => { this.out += d; this._check(); });
    this.proc.stderr.on('data', (d) => { this.err += d; this._check(); });
  }

  _check() {
    if (this.waiter && this.out.includes(MARK) && this.err.includes(MARK)) {
      const { resolve } = this.waiter;
      this.waiter = null;
      const out = this.out.split(MARK)[0].trim();
      const err = this.err.split(MARK)[0].trim();
      this.out = '';
      this.err = '';
      resolve({ out, err });
    }
  }

  // Chạy một câu lệnh, trả về { out, err }; lỗi SQL được ném ra như Prisma
  exec(sql) {
    const run = () => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('psql timeout')), 15000);
      this.waiter = { resolve: (r) => { clearTimeout(timer); resolve(r); } };
      this.proc.stdin.write(`${sql.trim().replace(/;+\s*$/, '')};\n\\echo ${MARK}\n\\warn ${MARK}\n`);
    }).then(({ out, err }) => {
      if (/ERROR:/.test(err)) throw Object.assign(new Error(err), { code: 'P2010' });
      return out;
    });
    this.chain = this.chain.then(run, run);
    return this.chain;
  }

  _build(strings, values) {
    return strings.reduce((acc, s, i) => acc + s + (i < values.length ? literal(values[i]) : ''), '');
  }

  async $queryRaw(strings, ...values) {
    const sql = this._build(strings, values);
    const out = await this.exec(`WITH q AS (${sql.trim().replace(/;+\s*$/, '')}) SELECT COALESCE(jsonb_agg(to_jsonb(q)), '[]'::jsonb) FROM q`);
    return JSON.parse(out);
  }

  async $executeRaw(strings, ...values) {
    const sql = this._build(strings, values).trim().replace(/;+\s*$/, '');
    if (/^select/i.test(sql)) return (await this.$queryRaw(strings, ...values)).length;
    const out = await this.exec(`WITH q AS (${sql} RETURNING 1) SELECT count(*)::int FROM q`);
    return Number(out);
  }

  async $executeRawUnsafe(sql) {
    await this.exec(sql);
  }

  async $transaction(fn) {
    await this.exec('BEGIN');
    const tx = { $queryRaw: (...a) => this.$queryRaw(...a), $executeRaw: (...a) => this.$executeRaw(...a) };
    try {
      const res = await fn(tx);
      await this.exec('COMMIT');
      return res;
    } catch (e) {
      await this.exec('ROLLBACK').catch(() => {});
      throw e;
    }
  }

  close() {
    this.proc.stdin.end();
  }
}

module.exports = { PsqlClient };
