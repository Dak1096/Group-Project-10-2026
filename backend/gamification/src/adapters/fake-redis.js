'use strict';

// Redis giả cho test, mô phỏng đúng kiểu trả về của ioredis cho các lệnh sorted set mà module dùng
// (điểm trả về dạng chuỗi, hạng bắt đầu từ 0, cùng điểm thì xếp theo member).
class FakeRedis {
  constructor() {
    this.sets = new Map();
    this.ttls = new Map();
  }
  _set(key) {
    if (!this.sets.has(key)) this.sets.set(key, new Map());
    return this.sets.get(key);
  }
  async zadd(key, score, member) {
    const s = this._set(key);
    const added = s.has(member) ? 0 : 1;
    s.set(member, Number(score));
    return added;
  }
  async zincrby(key, inc, member) {
    const s = this._set(key);
    const v = (s.get(member) || 0) + Number(inc);
    s.set(member, v);
    return String(v);
  }
  async zscore(key, member) {
    const s = this.sets.get(key);
    return s && s.has(member) ? String(s.get(member)) : null;
  }
  async zrem(key, member) {
    const s = this.sets.get(key);
    return s && s.delete(member) ? 1 : 0;
  }
  _sorted(key) {
    const s = this.sets.get(key) || new Map();
    return [...s.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? 1 : -1));
  }
  async zrevrange(key, start, stop, withScores) {
    const all = this._sorted(key);
    const end = stop < 0 ? all.length + stop : stop;
    const out = [];
    for (const [m, sc] of all.slice(start, end + 1)) {
      out.push(m);
      if (withScores === 'WITHSCORES') out.push(String(sc));
    }
    return out;
  }
  async zrevrank(key, member) {
    const i = this._sorted(key).findIndex(([m]) => m === member);
    return i === -1 ? null : i;
  }
  async zcard(key) {
    return (this.sets.get(key) || new Map()).size;
  }
  async keys(pattern) {
    const prefix = pattern.replace(/\*$/, '');
    return [...this.sets.keys()].filter((k) => k.startsWith(prefix));
  }
  async flushall() {
    this.sets.clear();
    this.ttls.clear();
    return 'OK';
  }
  async expire(key, seconds) {
    this.ttls.set(key, seconds);
    return 1;
  }
}

module.exports = { FakeRedis };
