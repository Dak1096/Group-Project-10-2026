-- Ép xp_ledger bất biến ở tầng DB: chặn UPDATE và DELETE (chỉ cho INSERT).
-- Chưa chạy thử trên Postgres thật; thêm vào một migration Prisma (migration.sql) sau khi tạo bảng.
CREATE OR REPLACE FUNCTION xp_ledger_block_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'xp_ledger là append-only: dùng dòng bù trừ (points âm, ref_event_id) thay vì sửa/xóa';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER xp_ledger_no_update
  BEFORE UPDATE ON xp_ledger
  FOR EACH ROW EXECUTE FUNCTION xp_ledger_block_mutation();

CREATE TRIGGER xp_ledger_no_delete
  BEFORE DELETE ON xp_ledger
  FOR EACH ROW EXECUTE FUNCTION xp_ledger_block_mutation();
