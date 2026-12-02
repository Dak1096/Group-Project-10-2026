'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { registerRoutes } = require('../src');
const { env, graded } = require('./helpers');

function fakeApp() {
  const routes = {};
  const add = (method) => (path, ...fns) => { routes[`${method} ${path}`] = fns; };
  return { routes, get: add('GET'), patch: add('PATCH') };
}

test('route nằm dưới /api (Caddy không cắt tiền tố) và truyền req.auth vào handler', async () => {
  const { handlers, svc } = await env();
  await svc.answerGraded(graded({ question_id: 'q1' }));
  const app = fakeApp();
  const requireAuth = () => {};
  registerRoutes(app, handlers, requireAuth);
  assert.deepEqual(Object.keys(app.routes).sort(), [
    'GET /api/leaderboard', 'GET /api/me/progress', 'GET /api/quests', 'PATCH /api/me/leaderboard-privacy',
  ]);
  const [mw, handler] = app.routes['GET /api/me/progress'];
  assert.equal(mw, requireAuth);
  let sent;
  await handler({ auth: { userId: 'u1', tenantId: 't1', classId: 'c1' }, query: {}, body: {} }, { status: (s) => ({ json: (b) => { sent = [s, b]; } }) }, () => {});
  assert.equal(sent[0], 200);
  assert.equal(sent[1].total_xp, 2);
});

test('lỗi không mong đợi được chuyển cho middleware lỗi (next), không treo request', async () => {
  const app = fakeApp();
  registerRoutes(app, { progress: async () => { throw new Error('boom'); } }, () => {}, '/v1');
  const handler = app.routes['GET /v1/me/progress'][1];
  let err;
  await handler({ auth: {} }, {}, (e) => { err = e; });
  assert.equal(err.message, 'boom');
});

test('bảng xếp hạng trả 503 gọn gàng khi Redis đọc lỗi', async () => {
  const { handlers } = await env({
    redis: (r) => new Proxy(r, { get: (t, p) => (p === 'zrevrange' ? async () => { throw new Error('ECONNREFUSED'); } : (typeof t[p] === 'function' ? t[p].bind(t) : t[p])) }),
  });
  const res = await handlers.leaderboard({ userId: 'u1', tenantId: 't1', classId: 'c1' }, { scope: 'global' });
  assert.equal(res.status, 503);
  assert.equal(res.body.error.code, 'LEADERBOARD_UNAVAILABLE');
});
