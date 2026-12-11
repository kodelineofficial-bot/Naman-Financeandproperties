import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Card, Empty, ErrorBox, Loading, PageHeader, PrintButton, Progress, SearchInput, Stat, StatusBadge, Tabs } from '../../components/ui.jsx';
import { downloadCSV, fmtDate, money, sum, toNum, todayStr } from '../../lib/format.js';
import { useLoad } from '../../lib/hooks.js';
import { FREQ, freqOf } from '../../lib/loanMath.js';
import { q, supabase } from '../../lib/supabase.js';

const SORTS = {
  recent: { label: 'Newest', fn: (a, b) => b.loan_no - a.loan_no },
  overdue: { label: 'Most overdue', fn: (a, b) => b.overdue - a.overdue },
  outstanding: { label: 'Highest balance', fn: (a, b) => b.outstanding - a.outstanding },
  name: { label: 'Name A–Z', fn: (a, b) => a.borrower_name.localeCompare(b.borrower_name) },
  ending: { label: 'Ending soon', fn: (a, b) => String(a.expected_end_date).localeCompare(String(b.expected_end_date)) },
};

const OPEN = ['active', 'defaulted'];
const round2 = (n) => Math.round(toNum(n) * 100) / 100;

/**
 * Daily loan that should pay today (same rule as Daily Collection): running, started, and
 * everything due up to today (today's installment + any overdue carried forward) is more than
 * what came before today. dueToday = that amount; paid today shown beside it.
 */
function withToday(l, today) {
  const paidToday = toNum(l.paid_today);
  // Old defaulters are not on the daily sheet. Due = expected till today − collected before today.
  const due = (l.frequency || 'daily') === 'daily' && OPEN.includes(l.status) && !l.old_defaulter && l.collection_start_date <= today
    ? Math.max(0, round2(Math.min(
      toNum(l.outstanding) + paidToday,
      toNum(l.expected_till_today) - toNum(l.collected_total) + paidToday,
    )))
    : 0;
  return { ...l, dueToday: due, paidTodayAmt: paidToday, leftToday: Math.max(0, round2(due - paidToday)) };
}

export default function LoansList() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const status = params.get('status') || 'open';
  const sort = params.get('sort') || 'recent';
  const type = params.get('type') || 'all';
  const [search, setSearch] = useState('');

  const { data, loading, error } = useLoad(() => q(supabase.from('loan_summary').select('*').order('loan_no', { ascending: false })), []);

  const set = (k, v) => {
    const p = new URLSearchParams(params);
    p.set(k, v);
    setParams(p, { replace: true });
  };

  const today = todayStr();
  const all = useMemo(() => (data || []).map((l) => withToday(l, today)), [data, today]);
  const isToday = status === 'today';
  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return all
      .filter((l) => {
        if (status === 'today') {
          if (l.dueToday <= 0) return false;
        } else {
          if (type !== 'all' && (l.frequency || 'daily') !== type) return false;
          if (status === 'open' && !OPEN.includes(l.status)) return false;
          if (status !== 'open' && status !== 'all' && l.status !== status) return false;
        }
        if (s && !`${l.borrower_name} ${l.borrower_phone || ''} ${l.loan_no} ${l.borrower_occupation || ''}`.toLowerCase().includes(s)) return false;
        return true;
      })
      .map((l) => ({ ...l, overdue: toNum(l.overdue), outstanding: toNum(l.outstanding) }))
      .sort(SORTS[sort]?.fn || SORTS.recent.fn);
  }, [all, status, sort, search, type]);

  const count = (st) => all.filter((l) => (st === 'today' ? l.dueToday > 0 : st === 'open' ? OPEN.includes(l.status) : st === 'all' || l.status === st)).length;
  const todayPaid = rows.filter((l) => l.paidTodayAmt > 0 && l.leftToday <= 0).length;

  function exportCsv() {
    if (isToday) {
      downloadCSV(`due-today-${today}.csv`, rows, [
        { key: 'loan_no', label: 'Loan #' },
        { key: 'borrower_name', label: 'Full name' },
        { key: 'borrower_phone', label: 'Phone' },
        { key: 'borrower_occupation', label: 'Work' },
        { key: 'borrower_address', label: 'Address' },
        { key: 'daily_installment', label: 'Daily installment' },
        { key: 'dueToday', label: 'Due today (incl. overdue)' },
        { key: 'overdue', label: 'Overdue now' },
        { key: 'paidTodayAmt', label: 'Paid today' },
        { key: 'leftToday', label: 'Still to pay today' },
        { label: 'Penalty due', value: (l) => toNum(l.penalty_due) },
        { key: 'outstanding', label: 'Balance' },
        { key: 'paid_till', label: 'Paid till' },
        { key: 'status', label: 'Status' },
      ]);
      return;
    }
    downloadCSV(`loans-${todayStr()}.csv`, rows, [
      { key: 'loan_no', label: 'Loan #' },
      { key: 'borrower_name', label: 'Full name' },
      { key: 'borrower_phone', label: 'Phone' },
      { key: 'borrower_occupation', label: 'Work' },
      { key: 'loan_date', label: 'Loan date' },
      { key: 'principal', label: 'Principal' },
      { key: 'interest_amount', label: 'Interest cut' },
      { key: 'advance_amount', label: 'Advance kept' },
      { key: 'net_disbursable', label: 'Net to give' },
      { key: 'disbursed', label: 'Given' },
      { label: 'Type', value: (l) => freqOf(l).label },
      { key: 'daily_installment', label: 'Installment' },
      { key: 'total_repayable', label: 'Total repayable' },
      { key: 'collected_total', label: 'Collected (incl. advance)' },
      { key: 'outstanding', label: 'Balance' },
      { key: 'overdue', label: 'Overdue' },
      { label: 'Penalty due', value: (l) => toNum(l.penalty_due) },
      { key: 'paid_till', label: 'Paid till' },
      { key: 'expected_end_date', label: 'Expected end' },
      { key: 'status', label: 'Status' },
    ]);
  }

  return (
    <>
      <PageHeader title="Loans" hindi="उधारी खाता" subtitle="Every loan with live balance, overdue and progress">
        <button className="btn" onClick={exportCsv} disabled={!rows.length} title="Download this list (with the filters) as an Excel file">
          ⬇ Export Excel{isToday ? ' · due today' : ''}
        </button>
        <PrintButton />
        <Link to="/loans/deleted" className="btn">Deleted loans</Link>
        <Link to="/loans/new" className="btn btn-primary">+ New loan</Link>
      </PageHeader>

      {isToday ? (
        <div className="stats">
          <Stat label="People to pay today · आज देने वाले" value={rows.length} hint={`${todayPaid} paid · ${rows.length - todayPaid} left`} />
          <Stat label="Due today (incl. overdue)" value={money(sum(rows, 'dueToday'))} />
          <Stat label="Paid today" value={money(sum(rows, 'paidTodayAmt'))} tone="green" />
          <Stat label="Still to pay today" value={money(sum(rows, 'leftToday'))} tone={sum(rows, 'leftToday') > 0 ? 'red' : undefined} />
        </div>
      ) : (
      <div className="stats">
        <Stat label="Principal (shown)" value={money(sum(rows, 'principal'))} hint={`${rows.length} loans`} />
        <Stat label="Collected (shown)" value={money(sum(rows, 'collected_total'))} tone="green" />
        <Stat label="Balance (shown)" value={money(sum(rows, 'outstanding'))} />
        <Stat label="Overdue (shown)" value={money(sum(rows, 'overdue'))} tone={sum(rows, 'overdue') > 0 ? 'red' : undefined} />
      </div>
      )}

      <Card
        flush
        title={
          <Tabs
            value={status}
            onChange={(v) => set('status', v)}
            options={[
              { value: 'today', label: 'Due today · आज', count: count('today') },
              { value: 'open', label: 'Running', count: count('open') },
              { value: 'closed', label: 'Closed', count: count('closed') },
              { value: 'renewed', label: 'Renewed', count: count('renewed') },
              { value: 'defaulted', label: 'Defaulted', count: count('defaulted') },
              { value: 'cancelled', label: 'Cancelled', count: count('cancelled') },
              { value: 'all', label: 'All', count: count('all') },
            ]}
          />
        }
        actions={
          <>
            <SearchInput value={search} onChange={setSearch} placeholder="Name / phone / loan # / work" />
            {!isToday && <select value={type} onChange={(e) => set('type', e.target.value)} aria-label="Loan type">
              <option value="all">Daily + monthly</option>
              {Object.entries(FREQ).map(([k, v]) => (
                <option key={k} value={k}>{v.label} only</option>
              ))}
            </select>}
            <select value={sort} onChange={(e) => set('sort', e.target.value)}>
              {Object.entries(SORTS).map(([k, v]) => (
                <option key={k} value={k}>{v.label}</option>
              ))}
            </select>
          </>
        }
      >
        <ErrorBox error={error} />
        {loading && !data ? (
          <Loading />
        ) : rows.length === 0 ? (
          <Empty>{isToday ? 'Nobody has to pay today.' : <>No loans found. <Link to="/loans/new">Create the first loan →</Link></>}</Empty>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Borrower</th>
                  <th>Date</th>
                  <th className="num">Principal</th>
                  <th className="num">Installment</th>
                  <th className="num">Total</th>
                  <th style={{ minWidth: 140 }}>Collected</th>
                  <th className="num">Balance</th>
                  <th className="num">Overdue</th>
                  {isToday && <th className="num">Today</th>}
                  <th>Paid till / Ends</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((l) => (
                  <tr key={l.id} className="clickable" onClick={() => navigate(`/loans/${l.id}`)}>
                    <td className="muted">{l.loan_no}</td>
                    <td>
                      <strong>{l.borrower_name}</strong>
                      <div className="muted small">{[l.borrower_occupation, l.borrower_phone].filter(Boolean).join(' · ') || '—'}</div>
                      {toNum(l.pending_disbursement) > 0 && (
                        <div className="small amt-warn">To give: {money(l.pending_disbursement)}</div>
                      )}
                    </td>
                    <td className="nowrap">{fmtDate(l.loan_date)}</td>
                    <td className="num">{money(l.principal)}</td>
                    <td className="num nowrap">{money(l.daily_installment)}<span className="muted small">{freqOf(l).per}</span></td>
                    <td className="num">{money(l.total_repayable)}</td>
                    <td>
                      <div className="small">{money(l.collected_total)} · {l.progress_pct}%</div>
                      <Progress pct={l.progress_pct} />
                    </td>
                    <td className="num"><strong>{money(l.outstanding)}</strong></td>
                    <td className={`num ${l.overdue > 0 ? 'amt-out' : 'muted'}`}>{money(l.overdue)}</td>
                    {isToday && (
                      <td className="num nowrap">
                        <div>Due <strong>{money(l.dueToday)}</strong></div>
                        {l.paidTodayAmt > 0
                          ? <div className={`small ${l.leftToday > 0 ? 'amt-warn' : 'amt-in'}`}>Paid {money(l.paidTodayAmt)}{l.leftToday > 0 ? ` · ${money(l.leftToday)} left` : ' ✓'}</div>
                          : <div className="small amt-out">Not paid yet</div>}
                      </td>
                    )}
                    <td className="nowrap">
                      <div className="small">Paid till: <strong>{l.paid_till ? fmtDate(l.paid_till) : '—'}</strong></div>
                      <div className="small muted">Ends: {fmtDate(l.expected_end_date)}</div>
                    </td>
                    <td><StatusBadge status={l.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
