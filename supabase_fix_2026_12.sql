-- =====================================================================================
-- KADAL database fix, December 2026
-- Run once in the Supabase SQL editor. Safe to run more than once. No data is changed.
--
-- 1. The Proforma Invoice table made by supabase_finance.sql accepts only ACTIVE, CANCELLED
--    and PAID. The app also saves DRAFT, APPROVED, BILLED and others, so the database refused
--    those PIs. (Older versions hid this and kept such a PI only on the PC that made it.)
-- 2. Stock history made by older set-up scripts may refuse TRANSFER (warehouse transfer).
-- =====================================================================================

do $$
declare
  c record;
begin
  -- 1. PI status
  if to_regclass('public.proforma_invoices') is not null then
    for c in
      select con.conname
        from pg_constraint con
        join pg_attribute a on a.attrelid = con.conrelid and a.attnum = any (con.conkey)
       where con.conrelid = 'public.proforma_invoices'::regclass and con.contype = 'c' and a.attname = 'status'
    loop
      execute format('alter table public.proforma_invoices drop constraint %I', c.conname);
    end loop;
    alter table public.proforma_invoices add constraint proforma_invoices_status_check
      check (status in ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'IN_PRODUCTION', 'PARTIALLY_DELIVERED',
                        'DELIVERED', 'BILLED', 'ACTIVE', 'CANCELLED', 'PAID')) not valid;
  end if;

  -- 2. Stock history type
  if to_regclass('public.stock_transactions') is not null then
    for c in
      select con.conname
        from pg_constraint con
        join pg_attribute a on a.attrelid = con.conrelid and a.attnum = any (con.conkey)
       where con.conrelid = 'public.stock_transactions'::regclass and con.contype = 'c' and a.attname = 'type'
    loop
      execute format('alter table public.stock_transactions drop constraint %I', c.conname);
    end loop;
    alter table public.stock_transactions add constraint stock_transactions_type_check
      check (type in ('IN', 'OUT', 'ADJUSTMENT', 'TRANSFER')) not valid;
  end if;
end $$;

notify pgrst, 'reload schema';
