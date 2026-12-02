'use strict';

const SCOPES = ['class', 'center', 'global'];
const NICKNAME_RE = /^[\p{L}\p{N}_ .-]{2,24}$/u;

const ok = (body) => ({ status: 200, body });
const err = (status, code, message) => ({ status, body: { error: { code, message } } });

// Handler không phụ thuộc framework. `auth` do middleware xác thực của Người 3 cung cấp:
// { userId, tenantId, classId, role }. Mọi phạm vi dữ liệu lấy từ auth, KHÔNG lấy từ query,
// để học viên không đọc được bảng xếp hạng lớp/trung tâm khác (cách ly tenant).
function createHandlers(svc) {
  return {
    async progress(auth) {
      return ok(await svc.getProgress(auth.userId));
    },

    async leaderboard(auth, query = {}) {
      const scope = query.scope || 'class';
      if (!SCOPES.includes(scope)) return err(400, 'INVALID_SCOPE', 'scope phải là class, center hoặc global');
      if ((await svc.flags(auth.tenantId)).leaderboard === false) return err(404, 'FEATURE_DISABLED', 'Bảng xếp hạng đang tắt');
      if (scope === 'class' && !auth.classId) return err(400, 'NO_CLASS', 'Bạn chưa thuộc lớp nào');
      if (scope === 'center' && !auth.tenantId) return err(400, 'NO_CENTER', 'Bạn chưa thuộc trung tâm nào');
      const max = svc.config.leaderboard.maxLimit;
      const limit = Math.min(max, Math.max(1, parseInt(query.limit, 10) || svc.config.leaderboard.defaultLimit));
      try {
        return ok(await svc.getLeaderboard({ auth, scope, limit }));
      } catch (e) {
        svc.logger.error(`[gamification] đọc bảng xếp hạng lỗi: ${e.message}`);
        return err(503, 'LEADERBOARD_UNAVAILABLE', 'Bảng xếp hạng tạm thời không khả dụng');
      }
    },

    async quests(auth) {
      if ((await svc.flags(auth.tenantId)).quests === false) return err(404, 'FEATURE_DISABLED', 'Nhiệm vụ đang tắt');
      return ok(await svc.getQuests(auth.userId));
    },

    // Học viên đặt nickname hoặc ẩn khỏi bảng xếp hạng
    async privacy(auth, _query, body = {}) {
      const patch = {};
      if (body.nickname !== undefined) {
        const nick = String(body.nickname).trim();
        if (!NICKNAME_RE.test(nick)) return err(400, 'INVALID_NICKNAME', 'Nickname 2-24 ký tự gồm chữ, số, khoảng trắng, _ . -');
        patch.nickname = nick;
      }
      if (body.hidden !== undefined && typeof body.hidden !== 'boolean') return err(400, 'INVALID_HIDDEN', 'hidden phải là true/false');
      if (Object.keys(patch).length) await svc.repo.setProfile(auth.userId, patch);
      if (body.hidden !== undefined) {
        await svc.leaderboard.setHidden({ userId: auth.userId, tenantId: auth.tenantId, classId: auth.classId, hidden: body.hidden, now: new Date() });
      }
      return ok({ updated: true });
    },
  };
}

// Gắn vào Express (hoặc router tương tự). requireAuth phải gán req.auth.
// Caddy chỉ chuyển /api/* sang backend và không cắt tiền tố, nên mặc định các đường dẫn nằm dưới /api.
function registerRoutes(app, handlers, requireAuth, prefix = '/api') {
  const wrap = (fn) => async (req, res, next) => {
    try {
      const r = await fn(req.auth, req.query, req.body);
      res.status(r.status).json(r.body);
    } catch (e) {
      next(e);
    }
  };
  app.get(`${prefix}/me/progress`, requireAuth, wrap(handlers.progress));
  app.get(`${prefix}/leaderboard`, requireAuth, wrap(handlers.leaderboard));
  app.get(`${prefix}/quests`, requireAuth, wrap(handlers.quests));
  app.patch(`${prefix}/me/leaderboard-privacy`, requireAuth, wrap(handlers.privacy));
}

module.exports = { createHandlers, registerRoutes };
