import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useToast } from '../../components/Toast.jsx';
import { Card, Empty, ErrorBox, ExportButton, Field, Loading, Modal, ModeSelect, PageHeader, PrintButton, Progress, Stat, StatusBadge } from '../../components/ui.jsx';
import KhataCalendar from '../../components/KhataCalendar.jsx';
import WhatsAppButton from '../../components/WhatsAppButton.jsx';
import { useSettings } from '../../context/SettingsContext.jsx';
import {
  addDays, fmtDate, fmtDateLong, fmtDateShort, modeLabel, money, round2, sum, toNum, todayStr,
} from '../../lib/format.js';
import { FREQ, buildLoanCalendar, freqOf, periodDate, periodsText } from '../../lib/loanMath.js';
import { entryCashNote } from '../../lib/loanDelete.js';
import DeleteLoanModal from './DeleteLoanModal.jsx';
import { useAction, useLoad } from '../../lib/hooks.js';
import { q, supabase } from '../../lib/supabase.js';
import { DefaulterPayModal, OldDefaulterModal, addedOn } from '../Defaulters.jsx';
import { DuesCutPicker, duesCutErrors, duesCutRows, saveDuesCuts } from './DuesCut.jsx';

/** Cut another loan's dues (any borrower) from the money still to give on this loan (migration 027). */
function DuesCutModal({ loan, pending, onClose }) {
  const toast = useToast();
  const [busy, run] = useAction(toast);
  const [picks, setPicks] = useState([]);
  const [date, setDate] = useState(todayStr());
  const rows = duesCutRows(picks);
  const total = round2(rows.reduce((t, r) => t + r.total, 0));
  const errors = duesCutErrors(rows);
  if (total > pending + 0.001) errors.push(`Dues ${money(total)} are more than the money still to give ${money(pending)}.`);

  async function submit(e) {
    e.preventDefault();
    if (total <= 0) return toast.error('Pick a loan and enter an amount to cut.');
    if (errors.length) return toast.error(errors[0]);
    if (date > todayStr()) return toast.error('Date cannot be in the future · aage ki tareekh nahi');
    const ok = await run(() => saveDuesCuts(loan.id, rows, date), `${money(total)} dues cut · still to give ${money(round2(pending - total))}`);
    if (ok) onClose();
  }

  return (
    <Modal title={`Cut someone's dues · बकाया काटें — ${loan.borrower_name}`} onClose={onClose} wide>
      <form onSubmit={submit}>
        <p className="muted small">
          Still to give on this loan: <strong>{money(pending)}</strong>. Pick the loan whose overdue / penalty {loan.borrower_name} is paying (or close it fully) —
          it is cut from the money you still have to hand over.
        </p>
        <div className="form-grid">
          <Field label="Date">
            <input type="date" required max={todayStr()} value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </div>
        <DuesCutPicker picks={picks} onChange={setPicks} excludeLoanId={loan.id} />
        {total > 0 && (
          <p className="good-note">
            Cut {money(total)} · then still to give <strong>{money(Math.max(0, round2(pending - total)))}</strong>
          </p>
        )}
        {errors.length > 0 && <div className="alert alert-error small">{errors.map((er) => <div key={er}>{er}</div>)}</div>}
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy || total <= 0 || errors.length > 0}>{busy ? 'Saving…' : 'Cut dues'}</button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * One of the borrower's other running loans in Give money: how much of this money goes on it
 * (installments / overdue / advance days, and penalty).
 */
function OtherLoanCut({ loan: l, row, onChange }) {
  const F = freqOf(l);
  const inst = l.old_defaulter ? 0 : toNum(l.daily_installment);
  const outstanding = round2(toNum(l.outstanding));
  const penaltyDue = round2(toNum(l.penalty_due));
  const quick = l.frequency === 'monthly' ? [1, 2, 3, 6] : [1, 2, 3, 5, 7, 10, 15, 30];
  const daysFor = (amount) => {
    const n = inst > 0 ? toNum(amount) / inst : 0;
    return n > 0 && Math.abs(n - Math.round(n)) < 1e-9 ? String(Math.round(n)) : '';
  };
  const amountFor = (days) => (toNum(days) > 0 ? String(round2(Math.min(toNum(days) * inst, outstanding))) : '');
  const set = (patch) => onChange({ ...row, ...patch });
  const setAmount = (a) => set({ amount: a, days: daysFor(a) });
  const full = inst > 0 && toNum(row.amount) > 0 ? Math.floor((toNum(l.collected_total) + round2(row.amount)) / inst + 1e-9) : 0;

  return (
    <div className={`help-box ${row.on ? 'renew-box' : ''}`} style={{ marginTop: 10 }}>
      <label className="check">
        <input type="checkbox" checked={row.on} onChange={(e) => set({ on: e.target.checked })} />
        <strong>Loan #{l.loan_no}</strong>
        <span className="muted small">
          {inst > 0 && <> · {money(inst)}{F.per}</>} · balance {money(outstanding)}
          {toNum(l.overdue) > 0 ? <> · overdue <span className="amt-out">{money(l.overdue)}</span></> : ' · nothing overdue'}
          {penaltyDue > 0 && <> · penalty <span className="amt-out">{money(penaltyDue)}</span></>}
          {l.status === 'defaulted' && ' · defaulted'}
        </span>
      </label>
      {row.on && (
        <div className="form-grid three" style={{ marginTop: 8 }}>
          <Field label="Cut for installments (₹) · किश्त" hint={inst > 0 ? periodsText(row.amount, inst, l.frequency) : `Max ${money(outstanding)}`}>
            <input type="number" inputMode="decimal" min="0" step="any" placeholder="0" value={row.amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          {inst > 0 && (
            <Field label={`${F.units[0].toUpperCase()}${F.units.slice(1)} · कितने ${F.unitHi}`} hint={`× ${money(inst)} = amount`}>
              <input type="number" inputMode="numeric" min="0" step="1" placeholder="0" value={row.days} onChange={(e) => set({ days: e.target.value, amount: amountFor(e.target.value) })} />
            </Field>
          )}
          <Field label="Penalty cut (₹) · जुर्माना" hint={penaltyDue > 0 ? `Penalty due ${money(penaltyDue)}` : 'No penalty due'}>
            <input type="number" inputMode="decimal" min="0" step="any" placeholder="0" value={row.penalty} onChange={(e) => set({ penalty: e.target.value })} disabled={penaltyDue <= 0 && !toNum(row.penalty)} />
          </Field>
          <div className="span-3 quick-days">
            <div className="btn-row">
              {inst > 0 && quick.map((n) => (
                <button
                  type="button" key={n}
                  className={`btn btn-sm ${round2(row.amount) === round2(Math.min(n * inst, outstanding)) ? 'btn-primary' : ''}`}
                  onClick={() => setAmount(amountFor(n))}
                >
                  {n} {n === 1 ? F.unit : F.units}
                </button>
              ))}
              {toNum(l.overdue) > 0 && (
                <button type="button" className="btn btn-sm" onClick={() => setAmount(String(round2(Math.min(toNum(l.overdue), outstanding))))}>
                  Overdue {money(l.overdue)}
                </button>
              )}
              {outstanding > 0 && (
                <button type="button" className="btn btn-sm" onClick={() => setAmount(String(outstanding))}>Full balance {money(outstanding)}</button>
              )}
              {penaltyDue > 0 && (
                <button type="button" className="btn btn-sm" onClick={() => set({ penalty: String(penaltyDue) })}>Full penalty {money(penaltyDue)}</button>
              )}
            </div>
            {full >= 1 && (
              <div className="good-note">Paid till · यहाँ तक जमा: <strong>{fmtDateLong(periodDate(l.frequency, l.collection_start_date, full))}</strong></div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Give money (a part of the loan's cash), keeping some of it as advance installments if the
 * borrower asks (migration 028), and/or cutting it for the same borrower's other running loans
 * (migration 031). Still to give ₹3,000, keep ₹500 advance + ₹600 for loan #10 → hand over ₹1,900;
 * Day Book: ₹3,000 loan given, ₹500 advance kept, ₹600 collection on #10.
 */
function GiveMoneyModal({ loan, pending, defaultDays, onClose }) {
  const F = freqOf(loan);
  const inst = toNum(loan.daily_installment);
  const balance = round2(toNum(loan.outstanding));
  const canAdvance = inst > 0 && balance > 0 && !loan.old_defaulter;
  const toast = useToast();
  const [busy, run] = useAction(toast);
  // Days ↔ advance, never more than the money given or the loan balance.
  const advanceFor = (days, amount) => (toNum(days) > 0 ? String(round2(Math.min(toNum(days) * inst, balance, Math.max(0, toNum(amount))))) : '');
  const daysFor = (adv) => {
    const n = inst > 0 ? toNum(adv) / inst : 0;
    return n > 0 && Math.abs(n - Math.round(n)) < 1e-9 ? String(Math.round(n)) : '';
  };
  const startAmount = pending > 0 ? String(round2(pending)) : '';
  const [f, setF] = useState({
    paid_on: todayStr(), amount: startAmount, mode: 'cash', note: '',
    keep: canAdvance && defaultDays > 0, days: String(defaultDays || ''), advance: advanceFor(defaultDays, startAmount),
  });
  // The borrower's other running loans: part of this money can be cut for them too.
  const others = useLoad(
    () => q(
      supabase.from('loan_summary')
        .select('id,loan_no,borrower_name,frequency,daily_installment,outstanding,overdue,penalty_due,collected_total,collection_start_date,old_defaulter,status')
        .eq('borrower_id', loan.borrower_id)
        .neq('id', loan.id)
        .in('status', ['active', 'defaulted'])
        .order('loan_no'),
    ),
    [loan.borrower_id, loan.id],
  );
  const otherLoans = (others.data || []).filter((l) => toNum(l.outstanding) > 0 || toNum(l.penalty_due) > 0);
  const [cutRows, setCutRows] = useState({});
  const rowOf = (id) => cutRows[id] || { on: false, amount: '', days: '', penalty: '' };
  const cuts = otherLoans
    .filter((l) => rowOf(l.id).on)
    .map((l) => ({ loan: l, cut: round2(rowOf(l.id).amount), pen: round2(rowOf(l.id).penalty) }))
    .filter((c) => c.cut !== 0 || c.pen !== 0);
  const cutTotal = round2(cuts.reduce((t, c) => t + c.cut + c.pen, 0));

  const amount = round2(f.amount);
  const advance = f.keep ? round2(f.advance) : 0;
  const cash = round2(amount - advance - cutTotal);
  const errors = [];
  if (advance < 0) errors.push('Advance cannot be negative.');
  if (advance > balance + 0.001) errors.push(`Advance ${money(advance)} is more than the loan balance ${money(balance)}.`);
  for (const c of cuts) {
    if (c.cut < 0 || c.pen < 0) errors.push(`Loan #${c.loan.loan_no}: cut cannot be negative.`);
    if (c.cut > round2(toNum(c.loan.outstanding)) + 0.001) errors.push(`Loan #${c.loan.loan_no}: cut ${money(c.cut)} is more than its balance ${money(c.loan.outstanding)}.`);
    if (c.pen > round2(toNum(c.loan.penalty_due)) + 0.001) errors.push(`Loan #${c.loan.loan_no}: penalty cut is more than its penalty due ${money(c.loan.penalty_due)}.`);
  }
  if (cutTotal > pending + 0.001) errors.push(`Cuts for other loans ${money(cutTotal)} are more than the money still to give ${money(pending)}.`);
  if (cash < -0.001) errors.push(`Advance + cuts ${money(round2(advance + cutTotal))} are more than the money given ${money(amount)}.`);
  const paidTill = advance > 0 ? Math.floor((toNum(loan.collected_total) + advance) / inst + 1e-9) : 0;
  // This loan's own overdue / penalty, shown like the other loans' (advance kept covers the overdue first).
  const ownOverdue = round2(toNum(loan.overdue));
  const ownPenalty = round2(toNum(loan.penalty_due));
  const ownOverdueCut = round2(Math.min(ownOverdue, balance, Math.max(0, amount)));

  const setDays = (days) => {
    const d = days === '' ? '' : String(Math.max(0, Math.floor(toNum(days))));
    setF({ ...f, days: d, advance: advanceFor(d, f.amount) });
  };

  async function submit(e) {
    e.preventDefault();
    if (amount <= 0) return toast.error('Enter an amount.');
    if (errors.length) return toast.error(errors[0]);
    if (f.paid_on > todayStr()) return toast.error('Date cannot be in the future · aage ki tareekh nahi');
    if (amount > pending + 0.001 && !window.confirm(`This is more than the remaining ${money(pending)}. Save anyway?`)) return;
    const ok = await run(
      () => q(supabase.rpc('give_loan_money_cuts', {
        p_loan: loan.id, p_date: f.paid_on, p_amount: amount, p_advance: advance, p_mode: f.mode, p_note: f.note.trim() || null,
        p_cuts: cuts.map((c) => ({ loan: c.loan.id, amount: c.cut, penalty: c.pen })),
      })),
      advance > 0 || cutTotal > 0
        ? `${money(amount)} given · ${[advance > 0 && `${money(advance)} advance kept`, cutTotal > 0 && `${money(cutTotal)} cut for other loans`].filter(Boolean).join(' · ')} · ${money(cash)} handed over`
        : `${money(amount)} saved`,
    );
    if (ok) onClose();
  }

  return (
    <Modal title={`Give money · पैसे देना — ${loan.borrower_name}`} onClose={onClose} wide={otherLoans.length > 0}>
      <form onSubmit={submit}>
        <p className="muted small">Still to give on this loan: <strong>{money(pending)}</strong></p>
        <div className={`help-box ${ownOverdue > 0 || ownPenalty > 0 ? 'renew-box' : ''}`} style={{ marginBottom: 10 }}>
          <strong>This loan #{loan.loan_no} · यही लोन</strong>
          <span className="muted small">
            {inst > 0 && <> · {money(inst)}{F.per}</>} · balance {money(balance)}
            {ownOverdue > 0 ? <> · overdue <span className="amt-out">{money(ownOverdue)}</span></> : ' · nothing overdue'}
            {ownPenalty > 0 ? <> · penalty <span className="amt-out">{money(ownPenalty)}</span></> : ' · no penalty'}
            {loan.paid_till && <> · paid till {fmtDateShort(loan.paid_till)}</>}
          </span>
          {canAdvance && ownOverdue > 0 && (
            <div className="btn-row" style={{ marginTop: 6 }}>
              <button
                type="button"
                className={`btn btn-sm ${f.keep && round2(f.advance) === ownOverdueCut ? 'btn-primary' : ''}`}
                onClick={() => setF({ ...f, keep: true, advance: String(ownOverdueCut), days: daysFor(ownOverdueCut) })}
              >
                Keep overdue {money(ownOverdueCut)} as advance
              </button>
            </div>
          )}
          {ownPenalty > 0 && (
            <div className="muted small" style={{ marginTop: 4 }}>
              Penalty of this loan is not cut here — take it with <strong>+ Payment</strong> (Penalty taken box).
            </div>
          )}
        </div>
        <div className="form-grid">
          <Field label="Date">
            <input type="date" required max={todayStr()} value={f.paid_on} onChange={(e) => setF({ ...f, paid_on: e.target.value })} />
          </Field>
          <Field label="Money given this time (₹) · इस बार की रकम" hint={advance > 0 || cutTotal > 0 ? 'Before the advance / cuts are kept' : undefined}>
            <input
              className="input-big" type="number" inputMode="decimal" min="0" step="any" required autoFocus value={f.amount}
              onChange={(e) => setF({ ...f, amount: e.target.value, ...(f.days !== '' && { advance: advanceFor(f.days, e.target.value) }) })}
            />
          </Field>
          {canAdvance && (
            <div className="span-2">
              <label className="check">
                <input type="checkbox" checked={f.keep} onChange={(e) => setF({ ...f, keep: e.target.checked })} />
                Keep advance from this money · इसमें से एडवांस काटें
              </label>
            </div>
          )}
          {canAdvance && f.keep && (
            <>
              <Field label={`Advance ${F.units} · कितने ${F.unitHi}`} hint={`× ${money(inst)} = advance`}>
                <div className="amount-cell">
                  <button type="button" className="step-btn" onClick={() => setDays(toNum(f.days) - 1)} aria-label={`One ${F.unit} less`}>−</button>
                  <input type="number" min="0" step="1" inputMode="numeric" placeholder="0" value={f.days} onChange={(e) => setDays(e.target.value)} />
                  <button type="button" className="step-btn" onClick={() => setDays(toNum(f.days) + 1)} aria-label={`One ${F.unit} more`}>+</button>
                </div>
              </Field>
              <Field label="Advance amount (₹) · एडवांस" hint={`Balance ${money(balance)}`}>
                <input type="number" min="0" step="any" value={f.advance} onChange={(e) => setF({ ...f, advance: e.target.value, days: daysFor(e.target.value) })} />
              </Field>
            </>
          )}
          <Field label="Mode"><ModeSelect value={f.mode} onChange={(v) => setF({ ...f, mode: v })} /></Field>
          <Field label="Note"><input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        </div>
        <ErrorBox error={others.error} />
        {otherLoans.length > 0 && (
          <div style={{ marginTop: 12 }}>
            <strong>Cut for {loan.borrower_name}&apos;s other loans · दूसरे लोन में काटें</strong>
            <p className="muted small" style={{ margin: '2px 0 0' }}>
              Tick a loan and enter how much of this money goes on it. You can split it — e.g. half on one loan, half on another.
            </p>
            {otherLoans.map((l) => (
              <OtherLoanCut key={l.id} loan={l} row={rowOf(l.id)} onChange={(r) => setCutRows((x) => ({ ...x, [l.id]: r }))} />
            ))}
          </div>
        )}
        {amount > 0 && (advance > 0 || cutTotal > 0) && errors.length === 0 && (
          <div className="good-note">
            {money(amount)}
            {advance > 0 && <> − advance {money(advance)}</>}
            {cuts.map((c) => <span key={c.loan.id}> − #{c.loan.loan_no} {money(round2(c.cut + c.pen))}</span>)}
            {' '}= hand over <strong>{money(cash)}</strong> ({f.mode === 'upi' ? 'UPI' : modeLabel(f.mode)})
            {paidTill >= 1 && <> · this loan paid till · यहाँ तक जमा: <strong>{fmtDateLong(periodDate(loan.frequency, loan.collection_start_date, paidTill))}</strong></>}
            <div className="muted small">
              Day Book: {money(amount)} loan given ({money(cash)} handed over + {money(round2(advance + cutTotal))} kept, no cash)
              {advance > 0 && <>, {money(advance)} advance kept as income</>}
              {cuts.map((c) => (
                <span key={c.loan.id}>
                  , {money(c.cut)} collection on #{c.loan.loan_no}{c.pen > 0 ? ` + ${money(c.pen)} penalty income` : ''}
                </span>
              ))}
              . Cash in hand moves only by {money(cash)}.
            </div>
          </div>
        )}
        {errors.length > 0 && <div className="alert alert-error small">{errors.map((er) => <div key={er}>{er}</div>)}</div>}
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy || errors.length > 0}>
            {busy ? 'Saving…' : advance > 0 || cutTotal > 0 ? `Give · hand over ${money(cash)}` : 'Save'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// penaltyDue: shows a "Penalty taken" box, saved with the payment as penalty income.
function EntryModal({ title, table, loanId, defaultAmount, max, daily, freq = 'daily', collected, startDate, penaltyDue = 0, onClose }) {
  const F = FREQ[freq] || FREQ.daily;
  const quick = freq === 'monthly' ? [1, 2, 3, 6, 12] : [1, 2, 3, 4, 5, 7, 10, 15, 30];
  const toast = useToast();
  const [busy, run] = useAction(toast);
  // Days ↔ amount: typing days fills days × installment; typing an amount shows its days
  // when it is a whole number of installments.
  const daysFor = (amount) => {
    const n = daily > 0 ? toNum(amount) / daily : 0;
    return n > 0 && Math.abs(n - Math.round(n)) < 1e-9 ? String(Math.round(n)) : '';
  };
  const amountFor = (days) => (toNum(days) > 0 ? String(round2(Math.min(toNum(days) * daily, max ?? Infinity))) : '');
  const [f, setF] = useState({
    paid_on: todayStr(), amount: defaultAmount ? String(defaultAmount) : '', days: daysFor(defaultAmount), penalty: '', mode: 'cash', note: '',
  });

  async function submit(e) {
    e.preventDefault();
    const amount = round2(f.amount);
    const penalty = round2(f.penalty);
    if (amount < 0 || penalty < 0) return toast.error('Amount cannot be negative.');
    if (amount <= 0 && penalty <= 0) return toast.error('Enter an amount.');
    if (f.paid_on > todayStr()) return toast.error('Date cannot be in the future · aage ki tareekh nahi');
    if (max != null && amount > max + 0.001 && !window.confirm(`This is more than the remaining ${money(max)}. Save anyway?`)) return;
    if (penalty > penaltyDue + 0.001 && !window.confirm(`Penalty ${money(penalty)} is more than the penalty due (${money(penaltyDue)}). Save anyway?`)) return;
    const note = f.note.trim() || null;
    const ok = await run(async () => {
      const saved = amount > 0 ? await q(supabase.from(table).insert({ loan_id: loanId, paid_on: f.paid_on, amount, mode: f.mode, note }).select('id')) : [];
      try {
        if (penalty > 0) await q(supabase.from('loan_penalty_entries').insert({ loan_id: loanId, kind: 'paid', paid_on: f.paid_on, amount: penalty, mode: f.mode, note }));
      } catch (er) {
        // All-or-nothing: take the payment back out if the penalty could not be saved.
        if (saved.length) await q(supabase.from(table).delete().in('id', saved.map((r) => r.id)));
        throw er;
      }
    }, penalty > 0 ? `${money(amount + penalty)} saved · penalty ${money(penalty)}` : `${money(amount)} saved`);
    if (ok) onClose();
  }

  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={submit}>
        <div className="form-grid">
          <Field label="Date money came · पैसा किस दिन मिला" hint="Not the 'paid till' date — the days buttons below decide that">
            <input type="date" required max={todayStr()} value={f.paid_on} onChange={(e) => setF({ ...f, paid_on: e.target.value })} />
          </Field>
          <Field label="Amount (₹) · रकम" hint={daily ? periodsText(f.amount, daily, freq) : undefined}>
            <input className="input-big" type="number" inputMode="decimal" min="0" step="any" required={!(penaltyDue > 0)} autoFocus value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value, days: daysFor(e.target.value) })} />
          </Field>
          {daily > 0 && (
            <Field label={freq === 'monthly' ? 'Months · कितने महीने' : 'Days · कितने दिन'} hint={`× ${money(daily)} = amount`}>
              <input className="input-big" type="number" inputMode="numeric" min="0" step="1" placeholder="0" value={f.days} onChange={(e) => setF({ ...f, days: e.target.value, amount: amountFor(e.target.value) })} />
            </Field>
          )}
          {daily > 0 && (
            <div className="span-2 quick-days">
              <span className="field-label">{freq === 'monthly' ? 'How many months is this payment for? · कितने महीने का?' : 'How many days is this payment for? · कितने दिन का?'}</span>
              <div className="btn-row">
                {quick.map((n) => (
                  <button
                    type="button"
                    key={n}
                    className={`btn btn-sm ${round2(f.amount) === round2(n * daily) ? 'btn-primary' : ''}`}
                    onClick={() => setF({ ...f, amount: amountFor(n), days: daysFor(amountFor(n)) })}
                  >
                    {n} {n === 1 ? F.unit : F.units}
                  </button>
                ))}
                {max > 0 && (
                  <button type="button" className="btn btn-sm" onClick={() => setF({ ...f, amount: String(max), days: daysFor(max) })}>
                    Full balance {money(max)}
                  </button>
                )}
              </div>
              {toNum(f.amount) > 0 && (() => {
                const full = Math.floor((toNum(collected) + round2(f.amount)) / daily + 1e-9);
                return (
                  <div className="good-note">
                    {full >= 1 ? (
                      <>After saving, paid till · यहाँ तक जमा: <strong>{fmtDateLong(periodDate(freq, startDate, full))}</strong></>
                    ) : (
                      freq === 'monthly' ? 'Not a full month yet · अभी पूरा महीना नहीं' : 'Not a full day yet · अभी पूरा दिन नहीं'
                    )}
                  </div>
                );
              })()}
            </div>
          )}
          {penaltyDue > 0 && (
            <Field label="Penalty taken (₹) · जुर्माना" hint={`Penalty due ${money(penaltyDue)} · counted as penalty income`}>
              <div className="btn-row">
                <input type="number" inputMode="decimal" min="0" step="any" placeholder="0" value={f.penalty} onChange={(e) => setF({ ...f, penalty: e.target.value })} />
                <button type="button" className="btn btn-sm" onClick={() => setF({ ...f, penalty: String(penaltyDue) })}>Full penalty {money(penaltyDue)}</button>
              </div>
            </Field>
          )}
          <Field label="Mode"><ModeSelect value={f.mode} onChange={(v) => setF({ ...f, mode: v })} /></Field>
          <Field label="Note"><input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        </div>
        {round2(f.penalty) > 0 && (
          <div className="good-note">Total taken · कुल: <strong>{money(round2(f.amount) + round2(f.penalty))}</strong> = payment {money(round2(f.amount))} + penalty {money(round2(f.penalty))}</div>
        )}
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  );
}

function PenaltyModal({ kind, loanId, due, borrower, onClose }) {
  const toast = useToast();
  const [busy, run] = useAction(toast);
  const [f, setF] = useState({ paid_on: todayStr(), amount: due > 0 ? String(due) : '', mode: 'cash', note: '' });
  const paid = kind === 'paid';

  async function submit(e) {
    e.preventDefault();
    const amount = round2(f.amount);
    if (amount <= 0) return toast.error('Enter an amount.');
    if (f.paid_on > todayStr()) return toast.error('Date cannot be in the future · aage ki tareekh nahi');
    if (amount > due + 0.001 && !window.confirm(`This is more than the penalty due (${money(due)}). Save anyway?`)) return;
    const ok = await run(
      () =>
        q(
          supabase.from('loan_penalty_entries').insert({
            loan_id: loanId, kind, paid_on: f.paid_on, amount, mode: paid ? f.mode : 'waiver', note: f.note.trim() || null,
          }),
        ),
      paid ? `Penalty ${money(amount)} received` : `Penalty ${money(amount)} waived`,
    );
    if (ok) onClose();
  }

  return (
    <Modal title={`${paid ? 'Take penalty · जुर्माना लिया' : 'Waive penalty · माफ़ करें'} — ${borrower}`} onClose={onClose}>
      <form onSubmit={submit}>
        <div className="form-grid">
          <Field label={paid ? 'Date money came' : 'Date'}>
            <input type="date" max={todayStr()} value={f.paid_on} onChange={(e) => setF({ ...f, paid_on: e.target.value })} />
          </Field>
          <Field label="Amount (₹)" hint={`Penalty due: ${money(due)}`}>
            <input type="number" min="0" step="any" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} autoFocus />
          </Field>
          {paid && <Field label="Mode"><ModeSelect value={f.mode} onChange={(v) => setF({ ...f, mode: v })} /></Field>}
          <Field label="Note"><input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder={paid ? '' : 'Reason (optional)'} /></Field>
        </div>
        {!paid && <p className="muted small">A waiver is not cash — it only lowers the penalty due.</p>}
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Take less, forgive the rest (migration 032): ₹2,000 due, ₹1,800 paid → ₹1,800 received, ₹200 forgiven.
 * The money goes on the installments first, then the penalty. Forgiving the full balance closes the loan.
 */
function SettleLessModal({ loan: l, onClose }) {
  const toast = useToast();
  const [busy, run] = useAction(toast);
  const outstanding = round2(toNum(l.outstanding));
  const overdue = round2(Math.min(toNum(l.overdue), outstanding));
  const penaltyDue = round2(toNum(l.penalty_due));
  const [f, setF] = useState({
    what: overdue > 0 && overdue < outstanding ? 'overdue' : 'full',
    custom: '', penalty: penaltyDue > 0, received: '', paid_on: todayStr(), mode: 'cash', note: '',
  });
  const instDue = f.what === 'full' ? outstanding : f.what === 'overdue' ? overdue : round2(Math.min(toNum(f.custom), outstanding));
  const penDue = f.penalty ? penaltyDue : 0;
  const due = round2(instDue + penDue);
  const received = round2(f.received);
  const forgiven = round2(due - received);
  const instIn = Math.min(received, instDue);
  const closes = f.what === 'full' || instDue >= outstanding;
  const errors = [];
  if (due <= 0) errors.push('Nothing is due.');
  else if (received >= due) errors.push(`Received ${money(received)} is not less than the ${money(due)} due — use Take payment.`);

  async function submit(e) {
    e.preventDefault();
    if (errors.length) return toast.error(errors[0]);
    if (f.paid_on > todayStr()) return toast.error('Date cannot be in the future · aage ki tareekh nahi');
    if (!window.confirm(`Take ${money(received)} and forgive ${money(forgiven)} (छूट)?${closes ? `\n\nLoan #${l.loan_no} will be closed.` : ''}`)) return;
    const ok = await run(
      () => q(supabase.rpc('settle_with_discount', {
        p_loan: l.id, p_date: f.paid_on, p_inst_due: instDue, p_pen_due: penDue, p_received: received, p_mode: f.mode, p_note: f.note.trim() || null,
      })),
      `${money(received)} received · ${money(forgiven)} forgiven${closes ? ' · loan closed' : ''}`,
    );
    if (ok) onClose();
  }

  const opt = (what, label) => (
    <button type="button" className={`btn btn-sm ${f.what === what ? 'btn-primary' : ''}`} onClick={() => setF({ ...f, what })}>{label}</button>
  );

  return (
    <Modal title={`Take less · छूट देकर — ${l.borrower_name}`} onClose={onClose}>
      <form onSubmit={submit}>
        <div className="quick-days">
          <span className="field-label">What is due? · कितना बनता है?</span>
          <div className="btn-row">
            {overdue > 0 && overdue < outstanding && opt('overdue', `Overdue ${money(overdue)}`)}
            {opt('full', `Full balance ${money(outstanding)} · close loan`)}
            {opt('custom', 'Other amount')}
          </div>
        </div>
        <div className="form-grid">
          {f.what === 'custom' && (
            <Field label="Installments due (₹)" hint={`Balance ${money(outstanding)}`}>
              <input type="number" inputMode="decimal" min="0" step="any" value={f.custom} onChange={(e) => setF({ ...f, custom: e.target.value })} />
            </Field>
          )}
          {penaltyDue > 0 && (
            <label className="check span-2">
              <input type="checkbox" checked={f.penalty} onChange={(e) => setF({ ...f, penalty: e.target.checked })} />
              Include penalty due {money(penaltyDue)}
            </label>
          )}
          <Field label="Money received (₹) · कितना दिया" hint={`Due ${money(due)}`}>
            <input className="input-big" type="number" inputMode="decimal" min="0" step="any" required autoFocus value={f.received} onChange={(e) => setF({ ...f, received: e.target.value })} />
          </Field>
          <Field label="Date money came">
            <input type="date" required max={todayStr()} value={f.paid_on} onChange={(e) => setF({ ...f, paid_on: e.target.value })} />
          </Field>
          <Field label="Mode"><ModeSelect value={f.mode} onChange={(v) => setF({ ...f, mode: v })} /></Field>
          <Field label="Note"><input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="Reason (optional)" /></Field>
        </div>
        {due > 0 && received < due && (
          <div className="good-note">
            Due {money(due)} · received <strong>{money(received)}</strong> · forgiven (छूट) <strong className="amt-out">{money(forgiven)}</strong>
            <div className="muted small">
              Installments: {money(instIn)} received{instDue - instIn > 0 && <>, {money(round2(instDue - instIn))} forgiven</>}
              {penDue > 0 && <> · Penalty: {money(round2(received - instIn))} received{penDue - (received - instIn) > 0 && <>, {money(round2(penDue - (received - instIn)))} forgiven</>}</>}
              {closes ? ' · loan will be closed' : ` · balance after: ${money(round2(outstanding - instDue))}`}
            </div>
          </div>
        )}
        {errors.length > 0 && toNum(f.received) > 0 && <div className="alert alert-error small">{errors[0]}</div>}
        <p className="muted small">Only the money received goes in the Day Book. The forgiven part is not cash — it only lowers what is due.</p>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy || errors.length > 0}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Edit penalty (migration 025): type what the penalty due should be. Lower → a waiver for the
 * difference, higher → an 'added' entry for the difference. Neither is money.
 */
function PenaltyEditModal({ loanId, due, borrower, onClose }) {
  const toast = useToast();
  const [busy, run] = useAction(toast);
  const [f, setF] = useState({ amount: String(due), note: '' });
  const target = round2(f.amount);
  const diff = round2(target - due);

  async function submit(e) {
    e.preventDefault();
    if (f.amount === '' || target < 0) return toast.error('Enter the penalty amount (0 or more).');
    if (Math.abs(diff) < 0.005) return onClose();
    const ok = await run(
      () =>
        q(
          supabase.from('loan_penalty_entries').insert({
            loan_id: loanId, kind: diff > 0 ? 'added' : 'waived', paid_on: todayStr(), amount: Math.abs(diff),
            mode: diff > 0 ? 'adjustment' : 'waiver', note: f.note.trim() || 'Edited by hand',
          }),
        ),
      `Penalty set to ${money(target)}`,
    );
    if (ok) onClose();
  }

  return (
    <Modal title={`Edit penalty · पेनल्टी बदलें — ${borrower}`} onClose={onClose}>
      <form onSubmit={submit}>
        <div className="form-grid">
          <Field label="Penalty due (₹) · बकाया पेनल्टी" hint={`Now: ${money(due)} · 0 = no penalty`}>
            <input className="input-big" type="number" inputMode="decimal" min="0" step="any" autoFocus value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
          </Field>
          <Field label="Note"><input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="Reason (optional)" /></Field>
        </div>
        {f.amount !== '' && Math.abs(diff) >= 0.005 && (
          <p className="muted small">
            {diff > 0 ? `${money(diff)} will be added to the penalty.` : `${money(-diff)} will be waived (माफ़).`} Not cash. New days behind are still added on top.
          </p>
        )}
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Penalty up to a date, typed by hand (migration 015): for a loan that was behind before the
 * Settings "count from" date. The amount is added as it is; from the next day the system counts.
 */
function PenaltyOpeningModal({ loan, current, onClose }) {
  const toast = useToast();
  const [busy, run] = useAction(toast);
  const [f, setF] = useState({
    date: current.date || addDays(todayStr(), -1),
    amount: current.date ? String(toNum(current.amount)) : '',
  });

  async function save(values) {
    const ok = await run(
      () => q(supabase.from('loans').update(values).eq('id', loan.id)),
      values.penalty_opening_date ? 'Penalty set · पेनल्टी सेट' : 'Removed',
    );
    if (ok) onClose();
  }

  function submit(e) {
    e.preventDefault();
    if (!f.date) return toast.error('Pick a date.');
    if (f.date > todayStr()) return toast.error('Date cannot be in the future · aage ki tareekh nahi');
    const amount = round2(f.amount);
    if (amount < 0) return toast.error('Amount cannot be negative.');
    save({ penalty_opening_date: f.date, penalty_opening_amount: amount });
  }

  return (
    <Modal title={`Old penalty · पुरानी पेनल्टी — ${loan.borrower_name}`} onClose={onClose}>
      <form onSubmit={submit}>
        <div className="form-grid">
          <Field label="Penalty up to date · इस तारीख तक">
            <input type="date" required max={todayStr()} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} />
          </Field>
          <Field label="Penalty till then (₹) · तब तक की पेनल्टी" hint="0 = no penalty till then">
            <input className="input-big" type="number" inputMode="decimal" min="0" step="any" autoFocus value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
          </Field>
          {loan.paid_till && (
            <div className="span-2">
              <button type="button" className="btn btn-sm" onClick={() => setF({ date: loan.paid_till > todayStr() ? todayStr() : loan.paid_till, amount: '0' })}>
                Count from paid till ({fmtDateLong(loan.paid_till)})
              </button>
              <div className="muted small">The system counts every day behind after the date it was paid till.</div>
            </div>
          )}
        </div>
        {f.date && (
          <p className="good-note">
            Penalty = <strong>{money(round2(f.amount))}</strong> up to {fmtDateLong(f.date)}, then {money(loan.penalty_rate)} for every day behind
            from {fmtDateLong(addDays(f.date, 1))}. The Settings &quot;count from&quot; date does not apply to this loan.
          </p>
        )}
        <div className="form-actions">
          {current.date && (
            <button type="button" className="btn btn-danger" disabled={busy} onClick={() => save({ penalty_opening_date: null, penalty_opening_amount: 0 })}>
              Remove
            </button>
          )}
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  );
}

function TxnTable({ rows, onDelete, onUndoCut, empty, daily, freq, loanId }) {
  if (!rows.length) return <Empty>{empty}</Empty>;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr><th>Date</th><th className="num">Amount</th><th>Mode</th><th>Note</th><th /></tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="nowrap">{fmtDate(r.paid_on)}</td>
              <td className="num">
                <strong>{money(r.amount)}</strong>
                {daily > 0 && <div className="muted small">{periodsText(r.amount, daily, freq)}</div>}
              </td>
              <td>
                {r.mode === 'advance' ? <span className="badge">Advance kept · {modeLabel(r.payment_mode)}</span>
                  : r.mode === 'renewal' && loanId && (r.cut_from === loanId || r.adjusted_into === loanId) ? <span className="badge">Advance kept from payout</span>
                  : modeLabel(r.mode)}
              </td>
              <td className="muted">{r.note || ''}</td>
              <td className="num">
                {r.mode === 'advance' ? (
                  <span className="muted small" title="Kept at loan time — change it from Edit terms">🔒</span>
                ) : r.mode === 'renewal' ? (
                  r.cut_from && r.cut_from === loanId && onUndoCut ? (
                    <button className="btn btn-sm" title="Undo — the advance is taken off and the money still to give goes up" onClick={() => onUndoCut(r)}>↩ Undo</button>
                  ) : r.adjusted_into && r.adjusted_into === loanId ? (
                    <span className="muted small" title="Kept from a payout — undo it under Money given">🔒</span>
                  ) : r.cut_from && onUndoCut ? (
                    <span className="nowrap">
                      <Link className="muted small" to={`/loans/${r.cut_from}`} title="The loan whose dues were cut">loan ↗</Link>{' '}
                      <button className="btn btn-sm" title="Undo this cut — the dues go back on that loan" onClick={() => onUndoCut(r)}>↩ Undo</button>
                    </span>
                  ) : r.adjusted_into ? (
                    <Link className="muted small" to={`/loans/${r.adjusted_into}`} title="Cut from a new loan — delete that loan to undo">🔒 new loan</Link>
                  ) : (
                    <span className="muted small" title="Part of a renewal — cannot be deleted here">🔒</span>
                  )
                ) : r.mode === 'opening' ? (
                  <span className="muted small" title="Old loan amount — change it with Edit">🔒</span>
                ) : (
                  <button className="icon-btn danger" title="Delete" onClick={() => onDelete(r)}>🗑</button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ScheduleState({ r }) {
  if (r.byAdvance) return <span className="pill pill-blue">✓ Advance</span>;
  if (r.state === 'paid' || r.state === 'advance') return <span className="pill pill-green">✓ Paid</span>;
  if (r.state === 'partial') return <span className="pill pill-red">½ Part paid</span>;
  if (r.state === 'missed') return <span className="pill pill-red">✗ Not paid</span>;
  return <span className="muted small">Upcoming</span>;
}

export default function LoanDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const [busy, run] = useAction(toast);
  const [modal, setModal] = useState(null);
  const today = todayStr();
  const { settings } = useSettings();

  const { data, loading, error } = useLoad(async () => {
    const [loan, disb, reps, link, renewedInto, penalties] = await Promise.all([
      q(supabase.from('loan_summary').select('*').eq('id', id).maybeSingle()),
      q(supabase.from('loan_disbursements').select('*').eq('loan_id', id).order('paid_on', { ascending: false }).order('created_at', { ascending: false })),
      q(supabase.from('loan_repayments').select('*').eq('loan_id', id).order('paid_on', { ascending: false }).order('created_at', { ascending: false })),
      q(supabase.from('loans').select('*, from:renewed_from(loan_no)').eq('id', id).maybeSingle()),
      q(supabase.from('loans').select('id,loan_no,loan_date').eq('renewed_from', id).is('deleted_at', null)),
      q(supabase.from('loan_penalty_entries').select('*, cut:cut_disb_id(loan_id)').eq('loan_id', id).order('paid_on', { ascending: false }).order('created_at', { ascending: false })),
    ]);
    if (!loan) return { gone: true };
    return { loan, disb, reps, advanceMode: link.advance_mode, renewedFrom: link.renewed_from ? { id: link.renewed_from, loan_no: link.from?.loan_no } : null, renewedInto, penalties, ownPenaltyRate: link.penalty_per_day,
      penaltyOpening: { date: link.penalty_opening_date, amount: link.penalty_opening_amount } };
  }, [id]);

  if (loading && !data) return <Loading />;
  if (!data) return <ErrorBox error={error || new Error('Loan not found')} />;
  if (data.gone) {
    return (
      <>
        <PageHeader title="This loan was deleted" hindi="लोन हटाया गया" />
        <Card><Link className="btn" to="/loans/deleted">Open Deleted loans</Link></Card>
      </>
    );
  }

  const { loan: l, disb, reps, renewedFrom, renewedInto, penalties } = data;
  const renewAdjusted = sum(reps.filter((r) => r.mode === 'renewal' && !r.adjusted_into), 'amount');
  // Dues of other loans (own or another borrower's) cut from this loan's cash; those loans kept running (migrations 016, 027).
  const duesCut = disb.filter((x) => x.mode === 'renewal' && x.cut_from !== id && (x.cut_from || !renewedFrom));
  // Advance kept from a later payout (migration 028).
  const payoutAdvance = sum(disb.filter((x) => x.mode === 'renewal' && x.cut_from === id), 'amount');
  // This loan's own dues cut into someone's loan: deleting this loan takes them out of that loan too.
  const cutElsewhere = reps.filter((r) => r.cut_disb_id).length + penalties.filter((r) => r.cut_disb_id).length;
  const isRunning = l.status === 'active' || l.status === 'defaulted';
  const F = freqOf(l);
  const monthly = l.frequency === 'monthly';
  const inst = toNum(l.daily_installment);
  const defaulted = l.status === 'defaulted' && !!l.defaulted_on;
  // Old defaulter: dues from before the software, one balance, no schedule / penalty (migration 014).
  const old = !!l.old_defaulter;
  // A defaulted loan is frozen: nothing new falls due from the day it was defaulted.
  const cal = buildLoanCalendar(l, reps, defaulted && addDays(l.defaulted_on, -1) < today ? addDays(l.defaulted_on, -1) : today);
  // The advance kept at loan time is part of what the borrower paid, so it is shown in the
  // history too — dated with the first cash payout, the same day the cash book shows it.
  const firstPayout = disb
    .filter((x) => x.mode !== 'renewal')
    .sort((a, b) => (a.paid_on + a.created_at).localeCompare(b.paid_on + b.created_at))[0];
  const advanceRow = toNum(l.advance_amount) > 0
    ? {
        id: 'advance',
        paid_on: firstPayout?.paid_on || l.loan_date,
        created_at: '',
        amount: toNum(l.advance_amount),
        mode: 'advance',
        payment_mode: data.advanceMode || firstPayout?.mode || 'cash',
        note: `Advance kept at loan time (${l.advance_days} ${l.advance_days === 1 ? F.unit : F.units})`,
      }
    : null;
  const repRows = advanceRow ? [...reps, advanceRow] : reps;
  const missedDays = cal.counts.missed;
  const pendingDisb = toNum(l.pending_disbursement);
  const outstanding = toNum(l.outstanding);
  const penaltyDue = toNum(l.penalty_due);
  const forgiven = toNum(l.forgiven);
  const penaltyAdded = l.penalty_off ? 0 : penalties.filter((r) => r.kind === 'added').reduce((s, r) => s + toNum(r.amount), 0);
  // A penalty amount typed on the loan itself applies even when the Settings switch is off.
  const ownPenalty = data.ownPenaltyRate != null;
  const penaltyOn = settings?.penalty_enabled || (ownPenalty && toNum(data.ownPenaltyRate) > 0);
  const penaltyStartDay = toNum(settings?.penalty_grace_days) + 2;

  async function togglePenaltyOff() {
    const off = !l.penalty_off;
    if (!window.confirm(off ? 'Stop penalty for this loan? Penalty not yet received will not be shown.' : 'Start charging penalty on this loan again?')) return;
    await run(() => q(supabase.from('loans').update({ penalty_off: off }).eq('id', id)), off ? 'No penalty on this loan' : 'Penalty on for this loan');
  }

  async function del(table, row) {
    const direction = table === 'loan_disbursements' ? 'out' : 'in';
    const cash = table === 'loan_penalty_entries' && row.kind !== 'paid'
      ? 'No cash in this entry: cash in hand does not change.'
      : entryCashNote({ amount: row.amount, mode: row.mode, direction, date: row.paid_on });
    if (!window.confirm(`Delete ${money(row.amount)} entry of ${fmtDate(row.paid_on)}?\n\n${cash}`)) return;
    await run(() => q(supabase.from(table).delete().eq('id', row.id)), 'Entry deleted');
  }

  async function undoCut(row) {
    const own = row.cut_from === id;
    if (!window.confirm(own
      ? `Undo "${row.note}"?\n\nThe ${money(row.amount)} advance is taken off this loan and the money still to give goes up by ${money(row.amount)}.`
      : `Undo the ${money(row.amount)} cut "${row.note}"?\n\nThe dues go back on that loan and this loan's money still to give goes up by ${money(row.amount)}.`)) return;
    await run(() => q(supabase.from('loan_disbursements').delete().eq('id', row.id)), 'Cut undone');
  }

  async function setStatus(status) {
    const labels = {
      defaulted: `mark this loan as DEFAULTED?\n\nThe loan stops here: balance stays ${money(outstanding)}, no new installments fall due and no new penalty.` +
        (penaltyDue > 0 ? ` Penalty due ${money(penaltyDue)} will be waived (माफ़).` : '') +
        '\nLater: take the full balance to settle, or Resume to continue from where it stopped.',
      active: l.status === 'defaulted'
        ? `RESUME this loan?\n\nThe schedule moves forward by the ${l.defaulted_on ? Math.max(0, Math.round((new Date(today) - new Date(l.defaulted_on)) / 864e5)) : 0} day(s) it was defaulted — collection continues from the installment where it stopped.`
        : 're-open this loan?',
      cancelled: 'CANCEL this loan?',
      closed: 'close / settle this loan now?',
    };
    if (!window.confirm(`Are you sure you want to ${labels[status]}`)) return;
    await run(
      () => q(supabase.from('loans').update({ status, closed_on: status === 'closed' ? today : null }).eq('id', id)),
      'Status updated',
    );
  }

  return (
    <>
      <PageHeader
        title={`${l.borrower_name}`}
        hindi={`Loan #${l.loan_no}`}
        subtitle={`${[l.borrower_occupation, l.borrower_phone, l.borrower_address].filter(Boolean).join(' · ') || '—'}`}
      >
        <StatusBadge status={l.status} />
        {l.status === 'active' && (
          <button className="btn btn-primary btn-lg" onClick={() => setModal('rep')}>₹ Take payment · पैसे लिए</button>
        )}
        {l.status === 'defaulted' && old && (
          <button className="btn btn-primary btn-lg" onClick={() => setModal('old-pay')}>₹ Take payment · पैसे लिए</button>
        )}
        {isRunning && outstanding > 0 && (
          <button className="btn btn-lg" onClick={() => setModal('settle-less')}>Take less · छूट देकर</button>
        )}
        {l.status === 'defaulted' && !old && (
          <>
            <button className="btn btn-primary btn-lg" onClick={() => setModal('settle')}>₹ Settle · पूरा पैसा</button>
            <button className="btn btn-lg" disabled={busy} onClick={() => setStatus('active')}>▶ Resume · फिर से चालू</button>
          </>
        )}
        {!old && !l.penalty_off && (
          <button className="btn" onClick={() => setModal('pen-opening')}>Old penalty · पुरानी पेनल्टी</button>
        )}
        <WhatsAppButton loan={l} />
        {isRunning && (
          <Link className="btn" to={`/loans/new?renew=${id}`}>🔁 Renew · नया loan</Link>
        )}
        <Link className="btn" to={`/borrowers/${l.borrower_id}`}>Borrower</Link>
        {old ? (
          <button className="btn" onClick={() => setModal('old-edit')}>Edit balance</button>
        ) : (
          <Link className="btn" to={`/loans/${id}/edit`}>Edit terms</Link>
        )}
        <ExportButton
          filename={`loan-${l.loan_no}-${l.borrower_name}.csv`}
          rows={[
            ...disb.map((r) => ({ ...r, kind: 'Given (diya)' })),
            ...repRows.map((r) => ({ ...r, kind: r.mode === 'advance' ? 'Advance kept (liya)' : 'Received (liya)' })),
          ].sort((a, b) => (a.paid_on + a.created_at).localeCompare(b.paid_on + b.created_at))}
          columns={[
            { label: 'Date', key: 'paid_on' }, { label: 'Type', key: 'kind' }, { label: 'Amount', key: 'amount' },
            { label: monthly ? 'Months' : 'Days', value: (r) => (r.kind.startsWith('Given') ? '' : periodsText(r.amount, inst, l.frequency).split(' ·')[0]) },
            { label: 'Mode', value: (r) => r.mode === 'advance' ? `Advance kept · ${modeLabel(r.payment_mode)}` : modeLabel(r.mode) }, { label: 'Note', key: 'note' },
          ]}
        />
        <PrintButton />
      </PageHeader>
      <ErrorBox error={error} />

      {renewedInto.length > 0 && (
        <div className="help-box renew-box">
          🔁 <strong>This loan was renewed</strong> on {fmtDateLong(l.closed_on)} into{' '}
          {renewedInto.map((n, i) => (
            <span key={n.id}>{i > 0 && ', '}<Link to={`/loans/${n.id}`}><strong>Loan #{n.loan_no}</strong></Link></span>
          ))}
          . Balance adjusted: <strong>{money(renewAdjusted)}</strong>
          {l.status === 'renewed' && outstanding > 0 && <> · Discount given (छूट): <strong>{money(outstanding)}</strong></>}
        </div>
      )}
      {renewedFrom && (
        <div className="help-box renew-box">
          🔁 Renewed from <Link to={`/loans/${renewedFrom.id}`}><strong>Loan #{renewedFrom.loan_no}</strong></Link>.
          Old balance adjusted from this loan: <strong>{money(sum(disb.filter((d) => d.mode === 'renewal' && !d.cut_from), 'amount'))}</strong> (no cash).
        </div>
      )}
      {duesCut.length > 0 && (
        <div className="help-box renew-box">
          ✂ Dues cut from this loan (no cash): {duesCut.map((x, i) => (
            <span key={x.id}>{i > 0 && ' · '}{x.note} <strong>{money(x.amount)}</strong></span>
          ))}. Total <strong>{money(sum(duesCut, 'amount'))}</strong>.
        </div>
      )}

      {old && (
        <>
          <p className="note-box">
            <strong>Old defaulter</strong> — added on {fmtDate(addedOn(l))} with a balance of {money(l.total_repayable)}
            {l.loan_date && l.loan_date < addedOn(l) ? ` (old loan of ${fmtDate(l.loan_date)})` : ''}. Take whatever they pay; the balance goes down
            and the loan closes by itself at ₹0. This old loan is not in the cash book — only the payments are.
          </p>
          <div className="stats">
            <Stat label="Balance · बाकी" value={money(outstanding)} tone={outstanding > 0 ? 'red' : 'green'} hint={l.status === 'closed' ? `Cleared on ${fmtDate(l.closed_on)}` : 'Still to take'} />
            <Stat label="Received · जमा" value={money(toNum(l.collected_cash) - forgiven)} tone="green" hint={`${reps.length} payment(s) · last ${fmtDate(l.last_paid_on)}${forgiven > 0 ? ` · ${money(forgiven)} forgiven` : ''}`} />
            <Stat label="Balance when added" value={money(l.total_repayable)} hint={toNum(l.principal) !== toNum(l.total_repayable) ? `Original loan ${money(l.principal)}` : undefined} />
          </div>
          <Card>
            <div className="progress-line">
              <span>{money(l.collected_cash)} of {money(l.total_repayable)} received{forgiven > 0 && ` (incl. ${money(forgiven)} forgiven)`}</span>
              <strong>{l.progress_pct}%</strong>
            </div>
            <Progress pct={l.progress_pct} />
          </Card>
        </>
      )}
      {!old && defaulted && (
        <p className="note-box">
          <strong>Defaulted on {fmtDate(l.defaulted_on)}</strong> — loan is stopped: balance stays {money(outstanding)}, no new installments
          and no penalty. Take the full balance (<strong>Settle</strong>) or <strong>Resume</strong> to continue from where it stopped.
        </p>
      )}
      {toNum(l.paused_days) > 0 && !defaulted && (
        <p className="muted small">Schedule moved {l.paused_days} day(s) forward for the time this loan was defaulted.</p>
      )}
      {!old && (<>
      <div className="stats">
        <Stat label="Balance · बाकी" value={money(l.status === 'renewed' ? 0 : outstanding)} tone="gold" hint={l.status === 'renewed' ? 'Renewed — moved to new loan' : `${l.installments_left} installments left`} />
        <Stat label="Collected · जमा" value={money(l.collected_total)} tone="green" hint={`incl. ${money(l.advance_amount)} advance${forgiven > 0 ? ` · ${money(forgiven)} forgiven` : ''}`} />
        <Stat label="Overdue · बकाया" value={money(l.overdue)} tone={toNum(l.overdue) > 0 ? 'red' : undefined} hint={`${missedDays} missed ${missedDays === 1 ? F.unit : F.units}`} />
        <Stat label="To give · देना बाकी" value={money(pendingDisb)} tone={pendingDisb > 0 ? 'red' : undefined} hint={`Given ${money(l.disbursed)} of ${money(l.net_disbursable)}`} />
        <Stat
          label="Penalty · जुर्माना"
          value={money(penaltyDue)}
          tone={penaltyDue > 0 ? 'red' : undefined}
          hint={`${toNum(l.penalty_days)} penalty day(s) · ${l.penalty_off ? 'off for this loan' : penaltyOn ? `${money(l.penalty_rate)}/day once ${penaltyStartDay} days are unpaid` : 'off in Settings'}`}
          onClick={() => document.getElementById('penalty-card')?.scrollIntoView({ behavior: 'smooth' })}
        />
      </div>

      <Card>
        <div className="progress-line">
          <span>{money(l.collected_total)} of {money(l.total_repayable)}</span>
          <strong>{l.progress_pct}%</strong>
        </div>
        <Progress pct={l.progress_pct} />
        <div className="paid-till">
          {cal.paidTill ? (
            <>Paid till · यहाँ तक जमा: <strong>{fmtDateLong(cal.paidTill)}</strong></>
          ) : (
            <>No day paid yet · अभी कोई दिन जमा नहीं</>
          )}
          <span className="muted"> · Collection {fmtDateLong(l.collection_start_date)} → {fmtDateLong(l.expected_end_date)} ({cal.nDays} {F.units})</span>
        </div>
      </Card>

      {monthly ? (
        <Card
          title="Monthly schedule · मासिक किस्त"
          actions={<span className="muted small">{cal.nDays} months{toNum(l.advance_amount) > 0 ? ` · first ${Math.floor(toNum(l.advance_amount) / inst + 1e-9)} paid by advance` : ''}</span>}
          flush
        >
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr><th>#</th><th>Due date</th><th className="num">Installment</th><th className="num">Covered</th><th className="num">Short</th><th className="num">Cash received</th><th>Status</th></tr>
              </thead>
              <tbody>
                {cal.schedule.map((r) => {
                  const short = round2(r.due - r.covered);
                  return (
                    <tr key={r.n}>
                      <td className="muted">{r.n}</td>
                      <td className="nowrap">{fmtDateLong(r.date)}</td>
                      <td className="num">{money(r.due)}</td>
                      <td className="num">{money(r.covered)}</td>
                      <td className={`num ${short > 0 && r.date <= today ? 'amt-out' : 'muted'}`}>{short > 0 ? money(short) : '—'}</td>
                      <td className="num">{r.received ? money(r.received) : '—'}</td>
                      <td><ScheduleState r={r} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="card-sub muted small">Payments fill the months in order. Whatever is short is due with the next installment.</div>
        </Card>
      ) : (
        <Card title="Khata calendar · रोज़ का हिसाब" actions={<span className="muted small">{cal.nDays} days{toNum(l.advance_amount) > 0 ? ` · first ${Math.floor(toNum(l.advance_amount) / inst + 1e-9)} paid by advance` : ''}</span>}>
          <KhataCalendar cal={cal} today={today} />
        </Card>
      )}
      </>)}

      <div className="grid-2">
        <Card
          title={`Collections · जमा (${repRows.length})`}
          actions={
            <button className="btn btn-primary btn-sm" onClick={() => setModal(old ? 'old-pay' : 'rep')}>+ Add collection</button>
          }
          flush
        >
          <div className="card-sub muted small">
            Cash collected: <strong>{money(round2(toNum(l.collected_cash) - payoutAdvance))}</strong> · Advance: <strong>{money(l.advance_amount)}</strong>
            {payoutAdvance > 0 && <> + kept from payouts <strong>{money(payoutAdvance)}</strong></>}
          </div>
          <TxnTable rows={repRows} loanId={id} daily={old ? 0 : inst} freq={l.frequency} onDelete={(r) => del('loan_repayments', r)} empty="No collections yet." />
        </Card>
        <Card
          title={`Money given · दिया (${disb.length})`}
          actions={
            <>
              <button className="btn btn-sm" onClick={() => setModal('dues-cut')} disabled={pendingDisb <= 0 || ['cancelled', 'renewed'].includes(l.status)} title="Pay another borrower's overdue / penalty out of the money still to give">✂ Cut someone&apos;s dues</button>
              <button className="btn btn-sm" onClick={() => setModal('disb')} disabled={pendingDisb <= 0}>+ Give money</button>
            </>
          }
          flush
        >
          <div className="card-sub muted small">
            Given: <strong>{money(sum(disb, 'amount'))}</strong> · Still to give: <strong className={pendingDisb > 0 ? 'amt-out' : ''}>{money(pendingDisb)}</strong>
          </div>
          <TxnTable rows={disb} loanId={id} onDelete={(r) => del('loan_disbursements', r)} onUndoCut={undoCut} empty="Nothing given yet." />
        </Card>
      </div>

      {!old && <Card
        id="penalty-card"
        title="Penalty · जुर्माना"
        actions={
          <>
            <button className="btn btn-primary btn-sm" disabled={penaltyDue <= 0} onClick={() => setModal('pen-paid')}>₹ Take penalty</button>
            <button className="btn btn-sm" disabled={penaltyDue <= 0} onClick={() => setModal('pen-waived')}>Waive · माफ़</button>
            <button className="btn btn-sm" disabled={l.penalty_off} onClick={() => setModal('pen-edit')}>✎ Edit penalty</button>
            <button className="btn btn-sm" disabled={busy} onClick={togglePenaltyOff}>
              {l.penalty_off ? 'Turn penalty on' : 'No penalty for this loan'}
            </button>
          </>
        }
        flush
      >
        <div className="card-sub muted small">
          {l.penalty_off ? (
            <>Penalty is <strong>off</strong> for this loan. </>
          ) : !penaltyOn ? (
            <>Penalty is off in <Link to="/settings">Settings</Link>. </>
          ) : (
            <>{money(l.penalty_rate)} per day{ownPenalty ? ' (set on this loan)' : ''} when {penaltyStartDay} or more installments are unpaid, in a row or not (on that day {penaltyStartDay} days are charged, then every day until fewer than {penaltyStartDay} are unpaid) · </>
          )}
          {data.penaltyOpening.date && !l.penalty_off && (
            <>Set by hand: <strong>{money(data.penaltyOpening.amount)}</strong> up to {fmtDateLong(data.penaltyOpening.date)}, counted from the next day · </>
          )}
          Penalty days <strong>{toNum(l.penalty_days)}</strong>
          {penaltyAdded > 0 && <> + added by hand <strong>{money(penaltyAdded)}</strong></>}
          {' '}= <strong>{money(l.penalty_charged)}</strong>
          {' '}· Received <strong>{money(l.penalty_paid)}</strong>
          {toNum(l.penalty_waived) > 0 && <> · Waived <strong>{money(l.penalty_waived)}</strong></>}
          {' '}· Due <strong className={penaltyDue > 0 ? 'amt-out' : ''}>{money(penaltyDue)}</strong>
        </div>
        {penalties.length > 0 && (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr><th>Date</th><th>Type</th><th className="num">Amount</th><th>Mode</th><th>Note</th><th /></tr>
              </thead>
              <tbody>
                {penalties.map((r) => (
                  <tr key={r.id}>
                    <td className="nowrap">{fmtDate(r.paid_on)}</td>
                    <td>{r.kind === 'paid' ? 'Received' : r.kind === 'added' ? 'Added by hand' : 'Waived (माफ़)'}</td>
                    <td className="num"><strong>{money(r.amount)}</strong></td>
                    <td>{r.kind === 'paid' ? modeLabel(r.mode) : '—'}</td>
                    <td className="muted">{r.note || ''}</td>
                    <td className="num">
                      {r.cut_disb_id ? (
                        <Link className="muted small" to={`/loans/${r.cut?.loan_id}`} title="Cut from another loan — undo it on that loan">🔒 that loan</Link>
                      ) : (
                        <button className="icon-btn danger" title="Delete" onClick={() => del('loan_penalty_entries', r)}>🗑</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>}

      <div className="grid-2">
        {old ? (
          <Card title="Old defaulter · पुराना हिसाब">
            <div className="kv-list">
              <div><span>Original loan</span><strong>{money(l.principal)}</strong></div>
              <div><span>Old loan date</span><strong>{l.loan_date && l.loan_date < addedOn(l) ? fmtDate(l.loan_date) : '—'}</strong></div>
              <div><span>Added to software</span><strong>{fmtDate(addedOn(l))}</strong></div>
              <div><span>Balance when added</span><strong>{money(l.total_repayable)}</strong></div>
              <div><span>Received since</span><strong className="amt-in">{money(l.collected_cash)}</strong></div>
              <div className="kv-total"><span>Balance now · बाकी</span><strong>{money(outstanding)}</strong></div>
              <div><span>Last payment</span><strong>{fmtDate(l.last_paid_on)}</strong></div>
              {l.closed_on && <div><span>Cleared on</span><strong>{fmtDate(l.closed_on)}</strong></div>}
            </div>
            {l.notes && <p className="note-box">{l.notes}</p>}
          </Card>
        ) : (
        <Card title="Loan terms · शर्तें">
          <div className="kv-list">
            <div><span>Loan date</span><strong>{fmtDate(l.loan_date)}</strong></div>
            <div><span>Loan amount (principal)</span><strong>{money(l.principal)}</strong></div>
            <div><span>Interest cut upfront ({toNum(l.interest_pct)}%)</span><strong>{money(l.interest_amount)}</strong></div>
            <div><span>Loan given (cash out)</span><strong className="amt-out">{money(toNum(l.principal) - toNum(l.interest_amount))}</strong></div>
            <div><span>Advance kept ({l.advance_days} {F.units}) · {modeLabel(advanceRow?.payment_mode)} income</span><strong className="amt-in">{money(l.advance_amount)}</strong></div>
            <div className="kv-total"><span>Net cash to hand over</span><strong>{money(l.net_disbursable)}</strong></div>
            <div><span>Loan type</span><strong>{F.label} · {F.hi}</strong></div>
            <div><span>{F.label} installment</span><strong>{money(l.daily_installment)}{F.per}</strong></div>
            <div><span>Total repayable ({l.duration_days} {F.units})</span><strong>{money(l.total_repayable)}</strong></div>
            {l.next_due_date && isRunning && <div><span>Next installment</span><strong>{fmtDateLong(l.next_due_date)}</strong></div>}
            <div><span>Collection</span><strong>{fmtDateLong(l.collection_start_date)} → {fmtDateLong(l.expected_end_date)}</strong></div>
            <div><span>Expected by today</span><strong>{money(l.expected_till_today)}</strong></div>
            <div><span>Last payment</span><strong>{fmtDate(l.last_paid_on)}</strong></div>
            <div><span>Expected profit</span><strong className="amt-in">{money(l.expected_profit)}</strong></div>
            {l.closed_on && <div><span>Closed on</span><strong>{fmtDate(l.closed_on)}</strong></div>}
          </div>
          {l.notes && <p className="note-box">{l.notes}</p>}
        </Card>
        )}

        <Card title="Actions">
          <div className="btn-row">
            {isRunning && outstanding > 0 && <button className="btn" disabled={busy} onClick={() => setModal('settle-less')}>Take less, forgive the rest · छूट</button>}
            {l.status === 'active' && <button className="btn" disabled={busy} onClick={() => setStatus('closed')}>Settle / close now</button>}
            {l.status === 'active' && <button className="btn btn-danger-outline" disabled={busy} onClick={() => setStatus('defaulted')}>Mark defaulted</button>}
            {l.status === 'defaulted' && !old && <button className="btn" disabled={busy} onClick={() => setStatus('active')}>▶ Resume · फिर से चालू</button>}
            {l.status !== 'active' && l.status !== 'renewed' && l.status !== 'defaulted' && <button className="btn" disabled={busy} onClick={() => setStatus('active')}>Re-open as active</button>}
            {isRunning && <Link className="btn" to={`/loans/new?renew=${id}`}>🔁 Renew · नया loan</Link>}
            {l.status !== 'cancelled' && l.status !== 'renewed' && <button className="btn btn-danger-outline" disabled={busy} onClick={() => setStatus('cancelled')}>Cancel loan</button>}
            <button className="btn btn-danger" disabled={busy} onClick={() => setModal('delete')}>Delete loan</button>
          </div>
          <p className="muted small">Loans close automatically when the full amount is collected. Deleting lets you keep its money in the Day Book or undo it as a mistake, and you can restore it later.</p>
        </Card>
      </div>

      {modal === 'delete' && (
        <DeleteLoanModal
          loan={l}
          renewedFrom={renewedFrom}
          duesCut={duesCut}
          cutElsewhere={cutElsewhere}
          onClose={() => setModal(null)}
          onDeleted={() => navigate('/loans')}
        />
      )}

      {modal === 'rep' && (
        <EntryModal
          title={`Take payment · पैसे लिए — ${l.borrower_name}`}
          table="loan_repayments"
          loanId={id}
          // Due now = this installment + anything short from before (it carries forward).
          defaultAmount={Math.min(toNum(l.overdue) > 0 ? toNum(l.overdue) : inst, outstanding) || ''}
          max={outstanding}
          daily={inst}
          freq={l.frequency}
          collected={l.collected_total}
          startDate={l.collection_start_date}
          penaltyDue={penaltyDue}
          onClose={() => setModal(null)}
        />
      )}
      {modal === 'settle' && (
        <EntryModal
          title={`Settle · पूरा पैसा — ${l.borrower_name}`}
          table="loan_repayments"
          loanId={id}
          defaultAmount={outstanding || ''}
          max={outstanding}
          daily={inst}
          freq={l.frequency}
          collected={l.collected_total}
          startDate={l.collection_start_date}
          penaltyDue={penaltyDue}
          onClose={() => setModal(null)}
        />
      )}
      {modal === 'disb' && (
        <GiveMoneyModal
          loan={l}
          pending={pendingDisb}
          // Pre-filled advance: this loan's advance days, else the Settings default (1 month for monthly).
          defaultDays={toNum(l.advance_days) || (monthly ? 1 : toNum(settings?.default_advance_days ?? 10))}
          onClose={() => setModal(null)}
        />
      )}
      {modal === 'settle-less' && <SettleLessModal loan={l} onClose={() => setModal(null)} />}
      {modal === 'dues-cut' && <DuesCutModal loan={l} pending={pendingDisb} onClose={() => setModal(null)} />}
      {modal === 'old-pay' &&<DefaulterPayModal loan={l} onClose={() => setModal(null)} />}
      {modal === 'old-edit' && <OldDefaulterModal loan={l} onClose={() => setModal(null)} />}
      {modal === 'pen-opening' && (
        <PenaltyOpeningModal loan={l} current={data.penaltyOpening} onClose={() => setModal(null)} />
      )}
      {modal === 'pen-edit' && (
        <PenaltyEditModal loanId={id} due={penaltyDue} borrower={l.borrower_name} onClose={() => setModal(null)} />
      )}
      {(modal === 'pen-paid' || modal === 'pen-waived') && (
        <PenaltyModal
          kind={modal === 'pen-paid' ? 'paid' : 'waived'}
          loanId={id}
          due={penaltyDue}
          borrower={l.borrower_name}
          onClose={() => setModal(null)}
        />
      )}
      <div className="print-only muted small">Printed {fmtDateShort(today)}</div>
    </>
  );
}
