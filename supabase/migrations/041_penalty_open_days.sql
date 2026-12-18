-- =====================================================================
--  041 — Penalty counts unpaid days that are not in a row
--
--  034 charged only days in a row with no payment. VIKRAM ANDA #403 left
--  a day unpaid every 2–3 days and on the other days paid only that day's
--  ₹150, never the old ones: 6 unpaid days by 12 Dec, ₹700 overdue, ₹0
--  penalty, because no 3 unpaid days were in a row.
--
--  Now (daily loans): count the installments still unpaid (a half-paid
--  one counts), in a row or not. The day 3 are unpaid (Settings "Penalty
--  starts on day"), that day and the 2 before it are charged = ₹90 at
--  ₹30/day; then ₹30 every day while 3 or more stay unpaid, even if he pays
--  that day's installment. It stops when he pays the old ones too and
--  fewer than 3 are left unpaid. Penalty already charged stays (036/037).
--  The 034 rule still applies too (it is part of this one), and weekly /
--  monthly loans keep only the 034 rule.
--
--  From when: settings.penalty_open_from (18 Dec 2026, the day it was
--  asked for) — earlier penalty is not changed. A loan can start it
--  earlier with loans.penalty_open_from: #403 from its first day.
--
--  New:     settings.penalty_open_from, loans.penalty_open_from
--  Changed: penalty_late_days_at (same columns)
-- =====================================================================

begin;

alter table public.settings add column if not exists penalty_open_from date;
alter table public.loans    add column if not exists penalty_open_from date;

update public.settings set penalty_open_from = date '2026-12-18' where id = 1 and penalty_open_from is null;
update public.loans set penalty_open_from = collection_start_date where loan_no = 403 and penalty_open_from is null;

create or replace function public.penalty_late_days_at(p_loan uuid, p_at timestamptz)
returns table (loan_id uuid, d date, from_d date, grace int, is_late boolean)
language sql
stable
as $$
with s as (
  select penalty_enabled, penalty_per_day, penalty_grace_days, penalty_from, penalty_open_from
  from public.settings where id = 1
),
base as (
  select l.*,
         (l.penalty_opening_date is not null
          and (l.penalty_reset_at is null
               or l.penalty_opening_date >= (l.penalty_reset_at at time zone 'Asia/Kolkata')::date)) as has_opening
  from public.loans l
  where (p_loan is null or l.id = p_loan)
    and (p_at is null or l.created_at < p_at)
),
lp as (
  select l.id as loan_id,
         l.frequency as freq,
         l.daily_installment as daily,
         l.total_repayable - l.advance_amount as to_collect,
         l.advance_amount as adv,
         l.collection_start_date as start_d,
         greatest(l.collection_start_date,
                  case when l.has_opening then l.penalty_opening_date + 1 else s.penalty_from end,
                  coalesce((l.penalty_reset_at at time zone 'Asia/Kolkata')::date, l.collection_start_date),
                  (l.created_at at time zone 'Asia/Kolkata')::date) as from_d,
         least(case when l.status = 'active' then public.today_ist()
                    when l.status = 'defaulted' then least(public.today_ist(), coalesce(l.defaulted_on, public.today_ist())) - 1
                    when l.status in ('closed', 'renewed') then least(public.today_ist() - 1, l.closed_on - 1)
               end,
               coalesce((p_at at time zone 'Asia/Kolkata')::date, public.today_ist())) as to_d,
         s.penalty_grace_days as grace,
         coalesce(l.penalty_open_from, s.penalty_open_from) as open_from,
         (not l.penalty_off
          and coalesce(l.penalty_per_day, s.penalty_per_day) > 0
          and (s.penalty_enabled or l.penalty_per_day is not null)) as on_
  from base l cross join s
),
paid_day as (
  select r.loan_id, r.paid_on, sum(r.amount) as amt
  from public.loan_repayments r
  where (p_loan is null or r.loan_id = p_loan)
    and (p_at is null or r.created_at < p_at)
  group by r.loan_id, r.paid_on
),
pre as (
  select lp.loan_id, sum(p.amt) as amt
  from lp join paid_day p on p.loan_id = lp.loan_id and p.paid_on < lp.start_d
  group by lp.loan_id
),
days as (
  select lp.loan_id, g.d::date as d, lp.from_d, lp.open_from, lp.freq, lp.daily, lp.to_collect, lp.adv, lp.start_d, lp.grace,
         coalesce(pd.amt, 0) as paid_today,
         coalesce(pre.amt, 0)
           + sum(coalesce(pd.amt, 0)) over (partition by lp.loan_id order by g.d) as upto
  from lp
  cross join lateral generate_series(lp.start_d, lp.to_d, interval '1 day') g(d)
  left join paid_day pd on pd.loan_id = lp.loan_id and pd.paid_on = g.d::date
  left join pre on pre.loan_id = lp.loan_id
  where lp.on_ and lp.to_d >= lp.from_d
),
m as (
  select *,
         least(to_collect, public.periods_due(freq, start_d, d) * daily - adv) - upto as behind_amt,
         -- unpaid installments still open at the end of day d (a half-paid one counts),
         -- only those due from the penalty start day on
         case when daily > 0 then
           least(ceil((least(to_collect, public.periods_due(freq, start_d, d) * daily - adv) - upto) / daily - 0.001),
                 public.periods_due(freq, start_d, d) - public.periods_due(freq, start_d, from_d - 1))
         else 0 end as open_inst
  from days
),
m2 as (
  select *,
         (d >= from_d and paid_today <= 0 and behind_amt > 0.001) as missed,
         (d >= from_d and open_inst >= grace + 2) as hit
  from m
),
runs as (
  select *,
         d - (row_number() over (partition by loan_id, missed order by d))::int as run_id,
         min(d) filter (where hit) over (partition by loan_id order by d
                                         rows between current row and unbounded following) as next_hit
  from m2
)
select loan_id, d, from_d, grace,
       -- days in a row with no payment (034), as before
       (missed and count(*) over (partition by loan_id, missed, run_id) >= grace + 2)
       -- daily loans, from open_from: unpaid installments, in a row or not.
       -- The day the count reaches the start day (3), that day and the 2
       -- before it are charged (₹90); then every day while 3+ stay unpaid.
       or (freq = 'daily' and open_from is not null and next_hit >= open_from
           and d >= from_d and next_hit - d <= grace + 1) as is_late
from runs
$$;

commit;
