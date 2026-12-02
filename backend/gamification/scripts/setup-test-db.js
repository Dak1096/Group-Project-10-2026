'use strict';
// Tạo schema trên Postgres thật cho bộ test tích hợp (GAMIF_BACKEND=psql). Không dùng cho production.
process.env.GAMIF_BACKEND = process.env.GAMIF_BACKEND || 'psql';
const { applySchema } = require('../test/helpers');

applySchema()
  .then(() => { console.log('Đã tạo schema test'); process.exit(0); })
  .catch((e) => { console.error(e.message); process.exit(1); });
