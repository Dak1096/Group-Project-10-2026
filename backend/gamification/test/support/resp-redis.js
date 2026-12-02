'use strict';
// CHỈ DÙNG CHO TEST: client Redis tối giản nói giao thức RESP, có đúng các lệnh sorted set mà module dùng,
// cùng chữ ký và kiểu trả về như ioredis. Dùng để chạy bộ test trên Redis thật khi không cài được ioredis.
const net = require('node:net');

class RespRedis {
  constructor({ host = '127.0.0.1', port = 6379, password } = {}) {
    this.queue = [];
    this.buf = Buffer.alloc(0);
    this.sock = net.createConnection({ host, port });
    this.sock.on('data', (d) => { this.buf = Buffer.concat([this.buf, d]); this._drain(); });
    this.ready = password ? this.cmd('AUTH', password) : Promise.resolve();
  }

  _parse(buf, pos) {
    if (pos >= buf.length) return null;
    const type = String.fromCharCode(buf[pos]);
    const eol = buf.indexOf('\r\n', pos);
    if (eol === -1) return null;
    const line = buf.toString('utf8', pos + 1, eol);
    const next = eol + 2;
    if (type === '+') return { value: line, pos: next };
    if (type === '-') return { value: new Error(line), pos: next };
    if (type === ':') return { value: Number(line), pos: next };
    if (type === '$') {
      const len = Number(line);
      if (len === -1) return { value: null, pos: next };
      if (buf.length < next + len + 2) return null;
      return { value: buf.toString('utf8', next, next + len), pos: next + len + 2 };
    }
    if (type === '*') {
      const n = Number(line);
      const arr = [];
      let p = next;
      for (let i = 0; i < n; i++) {
        const r = this._parse(buf, p);
        if (!r) return null;
        arr.push(r.value);
        p = r.pos;
      }
      return { value: arr, pos: p };
    }
    throw new Error(`RESP không hỗ trợ: ${type}`);
  }

  _drain() {
    while (this.queue.length) {
      const r = this._parse(this.buf, 0);
      if (!r) return;
      this.buf = this.buf.subarray(r.pos);
      const { resolve, reject } = this.queue.shift();
      if (r.value instanceof Error) reject(r.value);
      else resolve(r.value);
    }
  }

  cmd(...args) {
    const parts = args.map((a) => { const s = String(a); return `$${Buffer.byteLength(s)}\r\n${s}\r\n`; });
    return new Promise((resolve, reject) => {
      this.queue.push({ resolve, reject });
      this.sock.write(`*${args.length}\r\n${parts.join('')}`);
    });
  }

  async zadd(k, score, m) { await this.ready; return this.cmd('ZADD', k, score, m); }
  async zincrby(k, inc, m) { await this.ready; return this.cmd('ZINCRBY', k, inc, m); }
  async zscore(k, m) { await this.ready; return this.cmd('ZSCORE', k, m); }
  async zrem(k, m) { await this.ready; return this.cmd('ZREM', k, m); }
  async zrevrange(k, a, b, ws) { await this.ready; return ws ? this.cmd('ZREVRANGE', k, a, b, ws) : this.cmd('ZREVRANGE', k, a, b); }
  async zrevrank(k, m) { await this.ready; return this.cmd('ZREVRANK', k, m); }
  async zcard(k) { await this.ready; return this.cmd('ZCARD', k); }
  async expire(k, s) { await this.ready; return this.cmd('EXPIRE', k, s); }
  async keys(p) { await this.ready; return this.cmd('KEYS', p); }
  async flushall() { await this.ready; return this.cmd('FLUSHALL'); }
  quit() { this.sock.end(); }
}

module.exports = { RespRedis };
