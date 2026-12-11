-- A loan whose installments are all paid (closed) or that was renewed can still
-- owe penalty. The New Loan form now offers to cut that leftover penalty from
-- the next loan, so cut_dues_into_loan accepts a closed/renewed loan as long as
-- only penalty is cut (p_amount = 0). Running loans work exactly as before.
create or replace function public.cut_dues_into_loan(p_old uuid, p_new uuid, p_amount numeric, p_penalty numeric, p_date date)
returns uuid
language plpgsql
set search_path to 'public'
as $function$
declare
  v_old     loans%rowtype;
  v_new     loans%rowtype;
  v_old_who text;
  v_new_who text;
  v_balance numeric;
  v_pen_due numeric;
  v_given   numeric;
  v_total   numeric;
  v_disb    uuid;
  v_label   text;
begin
  if p_old < p_new then
    perform 1 from loans where id = p_old for update;
    perform 1 from loans where id = p_new for update;
  else
    perform 1 from loans where id = p_new for update;
    perform 1 from loans where id = p_old for update;
  end if;
  select * into v_old from loans where id = p_old;
  if not found then raise exception 'Loan to cut from not found'; end if;
  select * into v_new from loans where id = p_new;
  if not found then raise exception 'Loan not found'; end if;
  if p_old = p_new then raise exception 'A loan cannot cut its own dues'; end if;

  p_amount  := round(greatest(coalesce(p_amount, 0), 0), 2);
  p_penalty := round(greatest(coalesce(p_penalty, 0), 0), 2);

  if v_old.status not in ('active', 'defaulted')
     and not (v_old.status in ('closed', 'renewed') and p_amount = 0) then
    raise exception 'Loan #% is not running (status: %) — only its leftover penalty can be cut', v_old.loan_no, v_old.status;
  end if;
  if v_new.status in ('cancelled', 'renewed') then
    raise exception 'Loan #% is %', v_new.loan_no, v_new.status;
  end if;

  v_total   := p_amount + p_penalty;
  if v_total <= 0 then raise exception 'Enter an amount to cut'; end if;

  select greatest(v_old.total_repayable - v_old.advance_amount - coalesce(sum(amount), 0), 0)
    into v_balance from loan_repayments where loan_id = p_old;
  if p_amount > v_balance + 0.001 then
    raise exception 'Cut ₹% is more than loan #% balance ₹%', p_amount, v_old.loan_no, v_balance;
  end if;

  select coalesce(penalty_due, 0) into v_pen_due from loan_penalty where loan_id = p_old;
  if p_penalty > coalesce(v_pen_due, 0) + 0.001 then
    raise exception 'Penalty cut ₹% is more than loan #% penalty due ₹%', p_penalty, v_old.loan_no, coalesce(v_pen_due, 0);
  end if;

  select coalesce(sum(amount), 0) into v_given from loan_disbursements where loan_id = p_new;
  if v_given + v_total > v_new.net_disbursable + 0.001 then
    raise exception 'Dues ₹% are more than loan #%''s money still to give ₹% — make the loan bigger or cut less',
      v_total, v_new.loan_no, greatest(v_new.net_disbursable - v_given, 0);
  end if;

  select name into v_old_who from borrowers where id = v_old.borrower_id;
  select name into v_new_who from borrowers where id = v_new.borrower_id;
  v_label := 'Loan #' || v_old.loan_no
          || case when v_old.borrower_id <> v_new.borrower_id then ' — ' || v_old_who else '' end;

  insert into loan_disbursements (loan_id, paid_on, amount, mode, note, cut_from)
  values (p_new, p_date, v_total, 'renewal',
          v_label || case when p_amount = 0 then ' penalty cut (₹' || p_penalty || ')'
                          else ' dues cut' || case when p_penalty > 0 then ' (overdue ₹' || p_amount || ' + penalty ₹' || p_penalty || ')' else '' end
                     end,
          p_old)
  returning id into v_disb;

  if p_amount > 0 then
    insert into loan_repayments (loan_id, paid_on, amount, mode, note, adjusted_into, cut_disb_id)
    values (p_old, p_date, p_amount, 'renewal',
            'Cut from loan #' || v_new.loan_no || ' — ' || v_new_who, p_new, v_disb);
  end if;
  if p_penalty > 0 then
    insert into loan_penalty_entries (loan_id, paid_on, kind, amount, mode, note, cut_disb_id)
    values (p_old, p_date, 'paid', p_penalty, 'renewal',
            'Cut from loan #' || v_new.loan_no || ' — ' || v_new_who, v_disb);
  end if;

  return v_disb;
end
$function$;

revoke execute on function public.cut_dues_into_loan(uuid, uuid, numeric, numeric, date) from public, anon;
grant execute on function public.cut_dues_into_loan(uuid, uuid, numeric, numeric, date) to authenticated;
