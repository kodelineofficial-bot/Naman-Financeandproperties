import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLoanCalendar } from '../src/lib/loanMath.js';

const loan = { daily_installment: 150, total_repayable: 1500, advance_amount: 0, frequency: 'daily', collection_start_date: '2026-12-01' };
const st = (cal, d) => cal.days.find((x) => x.date === d)?.state;

test("only today's ₹150 paid: today green, old missed days stay unpaid", () => {
  // missed 2nd and 4th, paid 150 on the other days up to the 6th
  const reps = ['2026-12-01', '2026-12-03', '2026-12-05', '2026-12-06'].map((paid_on) => ({ paid_on, amount: 150 }));
  const cal = buildLoanCalendar(loan, reps, '2026-12-06');
  assert.equal(st(cal, '2026-12-02'), 'missed');
  assert.equal(st(cal, '2026-12-04'), 'missed');
  assert.equal(st(cal, '2026-12-05'), 'paid');
  assert.equal(st(cal, '2026-12-06'), 'paid');
  assert.equal(cal.counts.missed, 2);
  assert.equal(cal.paidTill, '2026-12-04'); // by amount: 4 installments
});

test('extra cash fills the oldest missed days', () => {
  const reps = [{ paid_on: '2026-12-01', amount: 150 }, { paid_on: '2026-12-04', amount: 450 }];
  const cal = buildLoanCalendar(loan, reps, '2026-12-04');
  assert.equal(st(cal, '2026-12-02'), 'paid');
  assert.equal(st(cal, '2026-12-03'), 'paid');
  assert.equal(st(cal, '2026-12-04'), 'paid');
  assert.equal(cal.counts.missed, 0);
});

test('half paid today stays half; nothing moves to old days', () => {
  const reps = [{ paid_on: '2026-12-03', amount: 50 }];
  const cal = buildLoanCalendar(loan, reps, '2026-12-03');
  assert.equal(st(cal, '2026-12-01'), 'missed');
  assert.equal(st(cal, '2026-12-03'), 'partial');
});
