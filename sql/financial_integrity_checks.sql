-- Read-only smoke checks for the financial ledger. Run against Supabase SQL.
select count(*) as balance_mismatches
from public.outstanding_balances b
join public.shops s on s.id = b.shop_id
where b.outstanding_amount <> greatest(0::numeric,
  coalesce((select sum(total_amount) from public.sales x where x.shop_id=s.id and x.voided_at is null),0)
  - coalesce((select sum(total_loss) from public.returns x where x.shop_id=s.id and x.voided_at is null),0)
  - coalesce((select sum(amount) from public.payments x where x.shop_id=s.id and x.voided_at is null),0)
  - coalesce((select sum(settled_amount) from public.outstanding_settlements x where x.shop_id=s.id),0));

select 'duplicate_product_category_fk' as check_name, count(*) as violations
from pg_constraint
where conrelid='public.products'::regclass and conname='fk_product_category';

select 'duplicate_financial_local_id' as check_name, count(*) as violations
from (
  select session_id, local_id from public.sales where local_id is not null group by 1,2 having count(*) > 1
  union all
  select session_id, local_id from public.payments where local_id is not null group by 1,2 having count(*) > 1
  union all
  select session_id, local_id from public.returns where local_id is not null group by 1,2 having count(*) > 1
  union all
  select session_id, local_id from public.expenses where local_id is not null group by 1,2 having count(*) > 1
) duplicates;
