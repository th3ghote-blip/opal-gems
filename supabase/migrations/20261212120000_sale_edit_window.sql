-- Sale edit window (spec agreed with Andrew 2026-12-12).
-- Whoever recorded a sale may edit it for 24 h (seller, discount, payment
-- method, customer, notes, date). Owner can always edit. Enforced in
-- PATCH /api/sales/[id]; these columns give it the data it needs.
-- Run by hand in the Supabase SQL editor (project foypszldhyslqknpjilc).

-- Who typed the sale in (may differ from the seller, staff_id).
-- NULL on every sale recorded before this migration -> those stay owner-only.
alter table public.sales
  add column if not exists recorded_by uuid references public.profiles(id) on delete set null;

-- Who asked for a discount (so an approved sale knows its recorder), and,
-- for a discount raised while editing an existing sale, which sale.
alter table public.discount_requests
  add column if not exists requested_by uuid references public.profiles(id) on delete set null;
alter table public.discount_requests
  add column if not exists edit_sale_id uuid references public.sales(id) on delete cascade;

-- The recorder must still see the sale after moving it to another seller,
-- otherwise they could not undo a wrong reassignment inside the window.
drop policy if exists sales_read on public.sales;
create policy sales_read on public.sales for select to authenticated
  using (
    public.is_owner()
    or (
      (select role from public.profiles where id = auth.uid()) = 'manager'
      and shop_id in (select public.current_user_shop_ids())
    )
    or staff_id = auth.uid()
    or recorded_by = auth.uid()
  );
