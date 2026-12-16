'use strict';
/* اختبارات عمليات «مبلغ فقط» والترحيل من الإصدار 1 — node --test tests/*.test.js */
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../app/src/main/assets/core.js');

const D = '2026-12-01';

function throwsCode(code, fn) {
  assert.throws(fn, (e) => {
    assert.equal(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`);
    assert.match(e.message, /[؀-ۿ]/, 'رسالة الخطأ يجب أن تكون عربية');
    return true;
  });
}

function rejectedAtomically(s, code, fn) {
  const before = JSON.stringify(s);
  throwsCode(code, fn);
  assert.equal(JSON.stringify(s), before, 'الحالة تغيرت رغم رفض العملية');
}

test('حالة إصدار 2، ودين باسم جديد ينشئ الزبون، ثم اسم موجود مطبَّع يطابقه، وقبض', () => {
  const s = C.createState({ date: D, shop: { name: 'بقالة الاختبار' } });
  assert.equal(s.version, 2);
  assert.deepEqual(s.manualEntries, []);
  assert.equal(s.counters.manual, 1);
  assert.equal(C.isEmpty(s), true);

  const e1 = C.recordManualDebt(s, { customerName: 'أحمد الحمادي', amount: 5000, note: 'رز وسكر', date: '2026-12-02' });
  assert.deepEqual(Object.keys(e1),
    ['id', 'seq', 'date', 'type', 'customerId', 'supplierId', 'amount', 'paid', 'note']);
  assert.equal(e1.type, 'debt');
  assert.equal(e1.paid, 0);
  assert.equal(e1.supplierId, null);
  assert.equal(s.customers.length, 1);
  assert.equal(s.customers[0].name, 'أحمد الحمادي');
  assert.equal(s.customers[0].phone, '');
  assert.equal(s.customers[0].openingBalance, 0);
  assert.equal(s.customers[0].creditLimit, null);
  assert.equal(C.customerBalance(s, e1.customerId), 5000);
  assert.equal(C.isEmpty(s), false);

  // همزة مهملة ومسافات زائدة: الزبون نفسه، لا زبون ثان
  const e2 = C.recordManualDebt(s, { customerName: '  احمد   الحمادي ', amount: 1500, date: '2026-12-03' });
  assert.equal(e2.customerId, e1.customerId);
  assert.equal(s.customers.length, 1);
  assert.equal(C.customerBalance(s, e1.customerId), 6500);
  // الدين بلا نقد
  assert.equal(C.cashFlow(s, { from: '2026-12-02', to: '2026-12-03' }).cashIn, 0);

  C.recordCustomerPayment(s, { customerId: e1.customerId, amount: 2000, date: '2026-12-04' });
  assert.equal(C.customerBalance(s, e1.customerId), 4500);
  assert.equal(C.cashFlow(s, { from: '2026-12-04', to: '2026-12-04' }).customerPayments, 2000);
  assert.match(C.reminderText(s, e1.customerId, { date: '2026-12-05' }), /4500 ريال يمني/);

  const st = C.customerStatement(s, e1.customerId);
  assert.deepEqual(st.entries.map((e) => e.type), ['manual_debt', 'manual_debt', 'payment']);
  assert.deepEqual(st.entries.map((e) => e.balanceAfter), [5000, 6500, 4500]);
  assert.match(st.entries[0].description, /دين بمبلغ فقط — رز وسكر/);
  assert.ok(st.entries.every((e) => !/MAN-\d+/.test(e.description)), 'المعرف الداخلي لا يظهر في الكشف');
  assert.equal(st.balance, 4500);
});

test('بيع نقدي بمبلغ فقط يدخل الصندوق مرة واحدة، والإغلاق دقيق مع دين وقبض وشراء ومصروف', () => {
  const s = C.createState({ date: D, shop: { name: 'محل' } });
  const cash = C.recordManualCashSale(s, { amount: 7000, note: 'مبيعات الصباح', date: '2026-12-02' });
  assert.equal(cash.type, 'cash_sale');
  assert.equal(cash.paid, 7000);
  assert.equal(cash.customerId, null);
  assert.equal(cash.supplierId, null);
  const debt = C.recordManualDebt(s, { customerName: 'أحمد', amount: 3000, date: '2026-12-02' });
  C.recordCustomerPayment(s, { customerId: debt.customerId, amount: 1000, date: '2026-12-02' });
  C.recordManualSupplierPurchase(s, { supplierName: 'تاجر الجملة', amount: 10000, paid: 4000, date: '2026-12-02' });
  C.addExpense(s, { category: 'مواصلات', amount: 500, date: '2026-12-02' });

  const flow = C.cashFlow(s, { from: '2026-12-02', to: '2026-12-02' });
  assert.equal(flow.cashFromSales, 7000);
  assert.equal(flow.customerPayments, 1000);
  assert.equal(flow.cashIn, 8000);
  assert.equal(flow.purchasePayments, 4000);
  assert.equal(flow.cashOut, 4500);
  assert.equal(flow.net, 3500);

  const closing = C.closeDay(s, { date: '2026-12-02', openingCash: 10000, countedCash: 13500 });
  assert.equal(closing.cashFromSales, 7000);
  assert.equal(closing.purchasePayments, 4000);
  assert.equal(closing.cashIn, 8000);
  assert.equal(closing.cashOut, 4500);
  assert.equal(closing.expectedCash, 13500);
  assert.equal(closing.difference, 0);
});

test('شراء مورد بمبلغ فقط جزئي الدفع: إنشاء بالاسم، مطابقة مطبَّعة، متبقٍ مستحق، ودفع', () => {
  const s = C.createState({ date: D, shop: { name: 'محل' } });
  const e1 = C.recordManualSupplierPurchase(s, {
    supplierName: 'مؤسسة الخير', amount: 20000, paid: 5000, note: 'طلبية أسبوعية', date: '2026-12-02'
  });
  assert.equal(e1.type, 'supplier_purchase');
  assert.equal(e1.customerId, null);
  assert.equal(s.suppliers.length, 1);
  assert.equal(C.supplierBalance(s, e1.supplierId), 15000);

  // ة/ه ومسافات: المورد نفسه، وشراء مدفوع كاملا لا يزيد المستحق
  const e2 = C.recordManualSupplierPurchase(s, { supplierName: 'مؤسسه  الخير', amount: 3000, paid: 3000, date: '2026-12-03' });
  assert.equal(e2.supplierId, e1.supplierId);
  assert.equal(s.suppliers.length, 1);
  assert.equal(C.supplierBalance(s, e1.supplierId), 15000);

  C.recordSupplierPayment(s, { supplierId: e1.supplierId, amount: 6000, date: '2026-12-04' });
  assert.equal(C.supplierBalance(s, e1.supplierId), 9000);
  rejectedAtomically(s, 'PAYMENT_EXCEEDS_DEBT',
    () => C.recordSupplierPayment(s, { supplierId: e1.supplierId, amount: 9001, date: '2026-12-05' }));

  const st = C.supplierStatement(s, e1.supplierId);
  assert.deepEqual(st.entries.map((e) => e.type), ['manual_purchase', 'manual_purchase', 'payment']);
  assert.deepEqual(st.entries.map((e) => e.balanceAfter), [15000, 15000, 9000]);
  assert.match(st.entries[0].description, /مشتريات بمبلغ فقط — طلبية أسبوعية/);
  assert.ok(st.entries.every((e) => !/MAN-\d+/.test(e.description)));

  const flow = C.cashFlow(s);
  assert.equal(flow.purchasePayments, 8000); // 5000 + 3000، لا المتبقي
  assert.equal(flow.supplierPayments, 6000);
  assert.equal(flow.cashOut, 14000);
});

test('رفض مبالغ فاسدة واسم مفقود ومرجع غير موجود ومدفوع زائد، دون أي تغيير', () => {
  const s = C.createState({ date: D, shop: { name: 'محل' } });
  C.addCustomer(s, { name: 'زبون', date: D });
  for (const amount of [0, -1, 10.5, '1000', NaN]) {
    rejectedAtomically(s, 'INVALID_AMOUNT', () => C.recordManualDebt(s, { customerName: 'زبون', amount, date: '2026-12-02' }));
    rejectedAtomically(s, 'INVALID_AMOUNT', () => C.recordManualCashSale(s, { amount, date: '2026-12-02' }));
    rejectedAtomically(s, 'INVALID_AMOUNT', () => C.recordManualSupplierPurchase(s, { supplierName: 'مورد', amount, date: '2026-12-02' }));
  }
  rejectedAtomically(s, 'INVALID_INPUT', () => C.recordManualDebt(s, { amount: 1000, date: '2026-12-02' }));
  rejectedAtomically(s, 'INVALID_INPUT', () => C.recordManualDebt(s, { customerName: '   ', amount: 1000, date: '2026-12-02' }));
  rejectedAtomically(s, 'INVALID_INPUT', () => C.recordManualSupplierPurchase(s, { amount: 1000, date: '2026-12-02' }));
  rejectedAtomically(s, 'NOT_FOUND', () => C.recordManualDebt(s, { customerId: 'CUS-9999', amount: 1000, date: '2026-12-02' }));
  rejectedAtomically(s, 'NOT_FOUND', () => C.recordManualSupplierPurchase(s, { supplierId: 'SUP-9999', amount: 1000, date: '2026-12-02' }));
  rejectedAtomically(s, 'INVALID_AMOUNT', () => C.recordManualSupplierPurchase(s, { supplierName: 'مورد جديد', amount: 1000, paid: 1001, date: '2026-12-02' }));
  rejectedAtomically(s, 'INVALID_AMOUNT', () => C.recordManualSupplierPurchase(s, { supplierName: 'مورد جديد', amount: 1000, paid: -1, date: '2026-12-02' }));
  rejectedAtomically(s, 'INVALID_AMOUNT', () => C.recordManualSupplierPurchase(s, { supplierName: 'مورد جديد', amount: 1000, paid: 10.5, date: '2026-12-02' }));
  rejectedAtomically(s, 'INVALID_DATE', () => C.recordManualCashSale(s, { amount: 1000, date: '2026-02-30' }));
  assert.equal(s.suppliers.length, 0, 'عملية مرفوضة أنشأت موردا');
  assert.equal(s.manualEntries.length, 0);
});

test('حد ائتمان مضبوط مسبقا يُحترم في دين المبلغ فقط، وما يبلغ الحد بالضبط يمر', () => {
  const s = C.createState({ date: D, shop: { name: 'محل' } });
  const c = C.addCustomer(s, { name: 'زبون محدود', openingBalance: 1000, creditLimit: 5000, date: D });
  rejectedAtomically(s, 'CREDIT_LIMIT_EXCEEDED',
    () => C.recordManualDebt(s, { customerName: 'زبون محدود', amount: 4001, date: '2026-12-02' }));
  C.recordManualDebt(s, { customerId: c.id, amount: 4000, date: '2026-12-02' });
  assert.equal(C.customerBalance(s, c.id), 5000);
  rejectedAtomically(s, 'CREDIT_LIMIT_EXCEEDED',
    () => C.recordManualDebt(s, { customerId: c.id, amount: 1, date: '2026-12-03' }));
});

test('اسم مطبَّع لأكثر من شخص: تُرفض العملية حتى يُختار بمعرفه', () => {
  const s = C.createState({ date: D, shop: { name: 'محل' } });
  const a = C.addCustomer(s, { name: 'محمد', phone: '771111111', date: D });
  C.addCustomer(s, { name: 'محمد', phone: '772222222', date: D });
  rejectedAtomically(s, 'INVALID_INPUT', () => C.recordManualDebt(s, { customerName: 'محمد', amount: 1000, date: '2026-12-02' }));
  C.recordManualDebt(s, { customerId: a.id, amount: 1000, date: '2026-12-02' });
  assert.equal(C.customerBalance(s, a.id), 1000);
});

test('فترة مغلقة: لا عملية مبلغ فقط فيها أو قبلها، ولا زبون/مورد يُنشأ من عملية مرفوضة', () => {
  const s = C.createState({ date: D, shop: { name: 'محل' } });
  C.recordManualCashSale(s, { amount: 1000, date: '2026-12-02' });
  C.closeDay(s, { date: '2026-12-02', countedCash: 1000 });
  rejectedAtomically(s, 'PERIOD_CLOSED', () => C.recordManualDebt(s, { customerName: 'زبون جديد', amount: 500, date: '2026-12-02' }));
  rejectedAtomically(s, 'PERIOD_CLOSED', () => C.recordManualCashSale(s, { amount: 500, date: '2026-12-01' }));
  rejectedAtomically(s, 'PERIOD_CLOSED', () => C.recordManualSupplierPurchase(s, { supplierName: 'مورد جديد', amount: 500, date: '2026-12-02' }));
  assert.equal(s.customers.length, 0);
  assert.equal(s.suppliers.length, 0);
  assert.equal(s.manualEntries.length, 1);
  C.recordManualDebt(s, { customerName: 'زبون جديد', amount: 500, date: '2026-12-03' });
  assert.equal(s.manualEntries.length, 2);
});

test('listManualEntries: الأحدث أولا، مرشحات، ونسخ عميقة', () => {
  const s = C.createState({ date: D, shop: { name: 'محل' } });
  const e1 = C.recordManualDebt(s, { customerName: 'أحمد', amount: 1000, date: '2026-12-02' });
  const e2 = C.recordManualCashSale(s, { amount: 2000, date: '2026-12-03' });
  const e3 = C.recordManualSupplierPurchase(s, { supplierName: 'مورد', amount: 3000, date: '2026-12-03' });
  const e4 = C.recordManualCashSale(s, { amount: 4000, date: '2026-12-04' });
  assert.deepEqual(C.listManualEntries(s).map((e) => e.id), [e4.id, e3.id, e2.id, e1.id]);
  assert.deepEqual(C.listManualEntries(s, { type: 'cash_sale' }).map((e) => e.id), [e4.id, e2.id]);
  assert.deepEqual(C.listManualEntries(s, { from: '2026-12-03', to: '2026-12-03' }).map((e) => e.id), [e3.id, e2.id]);
  assert.equal(C.listManualEntries(s, { type: 'debt' }).length, 1);
  throwsCode('INVALID_INPUT', () => C.listManualEntries(s, { type: 'غير معروف' }));
  throwsCode('INVALID_DATE', () => C.listManualEntries(s, { from: '2026-12-31', to: '2026-12-01' }));
  const out = C.listManualEntries(s);
  out[0].amount = 1;
  e1.amount = 1;
  assert.equal(C.listManualEntries(s)[0].amount, 4000);
  assert.equal(C.listManualEntries(s, { type: 'debt' })[0].amount, 1000);
});

test('تقارير: المبلغ فقط منفصل ولا يخترع ربحا، والديون والمستحقات في نهاية الفترة تشمله', () => {
  const s = C.createState({ date: D, shop: { name: 'محل' } });
  const c = C.addCustomer(s, { name: 'زبون', date: D });
  const sup = C.addSupplier(s, { name: 'مورد', date: D });
  const it = C.addItem(s, { name: 'صنف', unit: 'حبة', purchasePrice: 600, salePrice: 1000, quantity: 20, date: D });
  C.createPurchase(s, { supplierId: sup.id, date: '2026-12-02', paid: 1000, lines: [{ itemId: it.id, quantity: 5, unitCost: 600 }] });
  C.createSale(s, { type: 'cash', date: '2026-12-03', lines: [{ itemId: it.id, quantity: 10 }] }); // 10000، تكلفة 6000
  C.recordManualDebt(s, { customerId: c.id, amount: 4000, date: '2026-12-03' });
  C.recordManualCashSale(s, { amount: 2500, date: '2026-12-03' });
  C.recordManualSupplierPurchase(s, { supplierId: sup.id, amount: 8000, paid: 3000, date: '2026-12-03' });
  C.addExpense(s, { category: 'كهرباء', amount: 500, date: '2026-12-03' });

  const r = C.periodReport(s, { from: '2026-12-01', to: '2026-12-05' });
  assert.equal(r.salesTotal, 10000, 'مبيعات الأصناف فقط');
  assert.equal(r.cashSalesTotal, 10000);
  assert.equal(r.creditSalesTotal, 0);
  assert.equal(r.salesCount, 1);
  assert.equal(r.netSales, 10000);
  assert.equal(r.costOfGoodsSold, 6000);
  assert.equal(r.estimatedProfit, 3500, 'أصناف ناقص تكلفتها والمصروفات فقط: 10000-6000-500');
  assert.equal(r.purchasesTotal, 3000, 'مشتريات الأصناف فقط');
  assert.equal(r.manualDebtTotal, 4000);
  assert.equal(r.manualCashSalesTotal, 2500);
  assert.equal(r.manualSalesTotal, 6500);
  assert.equal(r.manualPurchasesTotal, 8000);
  assert.equal(r.manualEntriesCount, 3);
  assert.equal(r.cashFromSales, 12500); // نقد أصناف 10000 + مبلغ فقط 2500، مرة واحدة
  assert.equal(r.purchasePayments, 4000); // 1000 + 3000
  assert.equal(r.cashIn, 12500);
  assert.equal(r.cashOut, 4500);
  assert.equal(r.customerDebtsAtEnd, 4000);
  assert.equal(r.supplierDuesAtEnd, 7000); // أصناف 2000 + مبلغ فقط 5000
  assert.equal(r.topDebts[0].balance, 4000);
  assert.equal(r.supplierDues[0].balance, 7000);

  const d = C.dashboard(s, { date: '2026-12-03' });
  assert.equal(d.salesToday, 10000);
  assert.equal(d.estimatedProfitToday, 3500);
  assert.equal(d.manualDebtToday, 4000);
  assert.equal(d.manualCashSalesToday, 2500);
  assert.equal(d.manualSalesToday, 6500);
  assert.equal(d.cashInToday, 12500);
  assert.equal(d.cashOutToday, 3500);
  assert.equal(d.totalCustomerDebts, 4000);
  assert.equal(d.totalSupplierDues, 7000);

  // حركات لاحقة لا تغيّر ديون نهاية الفترة الأقدم
  C.recordCustomerPayment(s, { customerId: c.id, amount: 1500, date: '2026-12-20' });
  C.recordSupplierPayment(s, { supplierId: sup.id, amount: 2000, date: '2026-12-20' });
  assert.equal(C.periodReport(s, { from: '2026-12-01', to: '2026-12-05' }).customerDebtsAtEnd, 4000);
  assert.equal(C.periodReport(s, { from: '2026-12-01', to: '2026-12-05' }).supplierDuesAtEnd, 7000);
  const later = C.periodReport(s, { from: '2026-12-01', to: '2026-12-31' });
  assert.equal(later.customerDebtsAtEnd, 2500);
  assert.equal(later.supplierDuesAtEnd, 5000);
  assert.equal(later.estimatedProfit, 3500);
  assert.equal(later.manualSalesTotal, 6500);
});

test('فحص حالة يرفض عمليات مبلغ فقط معبوثا بها: مراجع وأنواع ومبالغ ومدفوع', () => {
  const s = C.createState({ date: D, shop: { name: 'محل' } });
  const debt = C.recordManualDebt(s, { customerName: 'أحمد', amount: 1000, date: '2026-12-02' });
  C.recordManualCashSale(s, { amount: 2000, date: '2026-12-02' });
  C.recordManualSupplierPurchase(s, { supplierName: 'مورد', amount: 3000, paid: 1000, date: '2026-12-02' });
  const tamper = (fn) => {
    const x = JSON.parse(JSON.stringify(s));
    fn(x);
    throwsCode('INVALID_STATE', () => C.validateState(x));
  };
  tamper((x) => { x.manualEntries[0].customerId = 'CUS-9999'; });
  tamper((x) => { x.manualEntries[2].supplierId = 'SUP-9999'; });
  tamper((x) => { x.manualEntries[0].type = 'هدية'; });
  tamper((x) => { x.manualEntries[0].amount = 0; });
  tamper((x) => { x.manualEntries[0].amount = 10.5; });
  tamper((x) => { x.manualEntries[0].paid = 1; }); // دين مدفوعه صفر
  tamper((x) => { x.manualEntries[1].paid = 1999; }); // نقدي غير كامل
  tamper((x) => { x.manualEntries[1].customerId = debt.customerId; });
  tamper((x) => { x.manualEntries[2].paid = 3001; });
  tamper((x) => { x.manualEntries[2].customerId = debt.customerId; });
  tamper((x) => { x.manualEntries[1].id = x.manualEntries[0].id; });
  tamper((x) => { delete x.counters.manual; });
  assert.equal(C.validateState(s), true);
});

test('تدقيق عربي بلا معرفات داخلية، وCSV يضم المبلغ فقط بالأعمدة نفسها', () => {
  const s = C.createState({ date: D, shop: { name: 'محل' } });
  const c = C.addCustomer(s, { name: 'محمد الحمادي', date: D });
  const sup = C.addSupplier(s, { name: 'مؤسسة الخير', date: D });
  const it = C.addItem(s, { name: 'أرز', unit: 'كجم', purchasePrice: 900, salePrice: 1100, quantity: 20, date: D });
  const sale = C.createSale(s, { type: 'cash', date: '2026-12-02', lines: [{ itemId: it.id, quantity: 2 }] });
  C.createReturn(s, { saleId: sale.id, date: '2026-12-02', lines: [{ itemId: it.id, quantity: 1 }] });
  const wrong = C.createSale(s, { type: 'cash', date: '2026-12-02', lines: [{ itemId: it.id, quantity: 1 }] });
  C.cancelSale(s, wrong.id, { date: '2026-12-02', reason: 'تسجيل خاطئ' });
  C.createPurchase(s, { supplierId: sup.id, date: '2026-12-02', lines: [{ itemId: it.id, quantity: 5 }] });
  C.recordManualDebt(s, { customerId: c.id, amount: 4000, note: 'حساب الأسبوع', date: '2026-12-03' });
  C.recordManualCashSale(s, { amount: 2500, date: '2026-12-03' });
  C.recordManualSupplierPurchase(s, { supplierId: sup.id, amount: 8000, paid: 3000, date: '2026-12-03' });

  const log = C.listAuditLog(s);
  for (const t of ['manual.debt', 'manual.cashSale', 'manual.supplierPurchase']) {
    assert.ok(log.some((a) => a.type === t), `التدقيق ينقصه ${t}`);
  }
  assert.ok(log.every((a) => /[؀-ۿ]/.test(a.summary)));
  assert.ok(log.every((a) => !/\b(SALE|RET|PUR|MAN|CUS|SUP|PAY|SPAY|EXP|ITM|ADJ|CLOSE|AUD)-\d+/.test(a.summary)),
    'وصف تدقيق فيه معرف داخلي: ' + log.map((a) => a.summary).join(' | '));

  const sales = C.exportCSV(s, 'sales');
  assert.match(sales, /آجل \(مبلغ فقط\),نشط,محمد الحمادي,مبلغ فقط — بلا أصناف,4000,0,4000,0,0,حساب الأسبوع/);
  assert.match(sales, /نقدي \(مبلغ فقط\),نشط,,مبلغ فقط — بلا أصناف,2500,0,2500,2500,0,/);
  assert.match(sales, /SALE-0001,2026-12-02,نقدي,نشط/); // صيغة الأصناف كما كانت
  assert.match(C.exportCSV(s, 'purchases'), /مؤسسة الخير,مبلغ فقط — بلا أصناف,8000,3000,/);
  assert.match(C.exportCSV(s, 'customers'), /محمد الحمادي,,0,,4000,/);
  for (const kind of C.CSV_TYPES) assert.ok(C.exportCSV(s, kind).length > 10, kind);
});

/*
 * حالة كما حفظتها نسخة 0.1.0 على الهاتف: إصدار 1 بلا manualEntries ولا
 * عدادها، فيها زبون وصنف ومورد وبيع آجل وشراء وقبض ومصروف 2,500 وإغلاق.
 * تُبنى بعمليات حقيقية ثم تُجرَّد من حقلي الإصدار 2 فقط.
 */
function v1Fixture() {
  const s = C.createState({ date: D, shop: { name: 'بقالة النور', phone: '777000000' } });
  const c = C.addCustomer(s, { name: 'محمد الحمادي', openingBalance: 1000, creditLimit: 20000, date: D });
  const rice = C.addItem(s, { name: 'أرز بسمتي', unit: 'كجم', purchasePrice: 900, salePrice: 1100, quantity: 20, date: D });
  const sup = C.addSupplier(s, { name: 'مؤسسة الخير', openingBalance: 5000, date: D });
  C.createSale(s, { type: 'credit', customerId: c.id, date: '2026-12-02', paid: 500, lines: [{ itemId: rice.id, quantity: 2 }] });
  C.createPurchase(s, { supplierId: sup.id, date: '2026-12-02', paid: 4000, lines: [{ itemId: rice.id, quantity: 10, unitCost: 900 }] });
  C.addExpense(s, { category: 'كهرباء', amount: 2500, date: '2026-12-02' });
  C.recordCustomerPayment(s, { customerId: c.id, amount: 700, date: '2026-12-02' });
  C.closeDay(s, { date: '2026-12-02', openingCash: 10000, countedCash: 4700 });
  const v1 = JSON.parse(JSON.stringify(s));
  v1.version = 1;
  delete v1.manualEntries;
  delete v1.counters.manual;
  return { v1, customerId: c.id, supplierId: sup.id, itemId: rice.id };
}

test('ترحيل إصدار 1 حقيقي فيه مصروف 2,500 وإغلاق: لا فقد أي سجل، والعمل يستمر', () => {
  const { v1, customerId, supplierId, itemId } = v1Fixture();
  const snapshot = JSON.parse(JSON.stringify(v1));
  const migrated = C.migrateState(v1);
  assert.strictEqual(migrated, v1, 'الترحيل في المكان نفسه ويعيد الحالة');
  assert.equal(v1.version, 2);
  assert.deepEqual(v1.manualEntries, []);
  assert.deepEqual(v1.counters, { ...snapshot.counters, manual: 1 });
  for (const key of Object.keys(snapshot)) {
    if (key === 'version' || key === 'counters') continue;
    assert.deepEqual(v1[key], snapshot[key], `فُقد أو تغيّر «${key}» في الترحيل`);
  }
  assert.equal(v1.expenses[0].amount, 2500);
  assert.equal(v1.closings.length, 1);
  assert.equal(v1.closings[0].countedCash, 4700);
  assert.equal(C.customerBalance(v1, customerId), 2000); // 1000 + 1700 - 700
  assert.equal(C.supplierBalance(v1, supplierId), 10000); // 5000 + 9000 - 4000
  assert.equal(C.getItem(v1, itemId).quantity, 28);

  // النداء المتكرر آمن، والإغلاق القديم ما زال يحرس يومه
  const again = JSON.stringify(v1);
  C.migrateState(v1);
  assert.equal(JSON.stringify(v1), again);
  rejectedAtomically(v1, 'PERIOD_CLOSED', () => C.recordManualCashSale(v1, { amount: 100, date: '2026-12-02' }));
  C.recordManualDebt(v1, { customerName: 'محمد الحمادي', amount: 1000, date: '2026-12-03' });
  assert.equal(v1.customers.length, 1);
  assert.equal(C.customerBalance(v1, customerId), 3000);
});

test('ترحيل يرفض غير المدعوم والفاسد دون لمس الأصل، ونقاط الدخول ترحّل دفاعيا', () => {
  const { v1 } = v1Fixture();
  for (const version of [0, 3, '2', null]) {
    const x = JSON.parse(JSON.stringify(v1));
    x.version = version;
    rejectedAtomically(x, 'UNSUPPORTED_VERSION', () => C.migrateState(x));
  }
  throwsCode('INVALID_STATE', () => C.migrateState(null));
  const corrupt = JSON.parse(JSON.stringify(v1));
  corrupt.expenses[0].amount = -2500;
  rejectedAtomically(corrupt, 'INVALID_STATE', () => C.migrateState(corrupt));
  assert.equal(corrupt.version, 1);
  assert.equal('manualEntries' in corrupt, false);

  // عملية مرفوضة على إصدار 1 تتركه كما كان حتى بلا ترحيل
  const a = v1Fixture().v1;
  rejectedAtomically(a, 'INVALID_AMOUNT', () => C.recordManualCashSale(a, { amount: 0, date: '2026-12-03' }));
  assert.equal(a.version, 1);
  // وعملية ناجحة أو فحص يرحّلان فلا تنكسر الواجهة ولو نسيت النداء
  C.recordManualCashSale(a, { amount: 1500, date: '2026-12-03' });
  assert.equal(a.version, 2);
  assert.equal(a.manualEntries.length, 1);
  const b = v1Fixture().v1;
  assert.equal(C.validateState(b), true);
  assert.equal(b.version, 2);
  assert.equal(b.expenses[0].amount, 2500);
});

test('نسخ احتياطية: استعادة إصدار 1 مرّحلة دون فقد، وتصدير الحالي إصدار 2 واستعادته مطابقة', () => {
  const { v1, customerId, supplierId } = v1Fixture();
  const oldText = JSON.stringify({
    app: 'grocery-ledger', backupVersion: 1,
    exportedAt: '2026-12-16T17:00:00.000Z', state: v1
  }, null, 2);
  const s = C.parseBackup(oldText);
  assert.equal(s.version, 2);
  assert.deepEqual(s.manualEntries, []);
  assert.equal(s.expenses[0].amount, 2500);
  assert.equal(s.closings[0].countedCash, 4700);
  assert.equal(C.customerBalance(s, customerId), 2000);
  assert.equal(C.supplierBalance(s, supplierId), 10000);

  C.recordManualDebt(s, { customerName: 'زبون جديد', amount: 4000, note: 'حساب', date: '2026-12-03' });
  C.recordManualCashSale(s, { amount: 2500, date: '2026-12-03' });
  C.recordManualSupplierPurchase(s, { supplierId, amount: 8000, paid: 3000, date: '2026-12-03' });
  const text = C.serializeBackup(s);
  const data = JSON.parse(text);
  assert.equal(data.backupVersion, 2);
  assert.equal(data.state.version, 2);
  assert.equal(data.state.manualEntries.length, 3);
  assert.deepEqual(C.parseBackup(text), s);

  const future = JSON.parse(text);
  future.state.version = 3;
  throwsCode('UNSUPPORTED_VERSION', () => C.parseBackup(JSON.stringify(future)));
  throwsCode('UNSUPPORTED_VERSION', () => C.parseBackup(JSON.stringify({ app: 'grocery-ledger', backupVersion: 3, state: s })));
  const tampered = JSON.parse(text);
  tampered.state.manualEntries[0].customerId = 'CUS-9999';
  throwsCode('INVALID_STATE', () => C.parseBackup(JSON.stringify(tampered)));
});

test('تجريبية وفارغة وحذف متوافقة مع المبلغ فقط', () => {
  const s = C.createState({ date: D });
  C.recordManualCashSale(s, { amount: 1000, date: D });
  assert.equal(C.isEmpty(s), false);
  throwsCode('NOT_EMPTY', () => C.loadDemoData(s, { date: '2026-12-16' }));

  const demo = C.createDemoState({ date: '2026-12-16' });
  assert.equal(demo.version, 2);
  assert.deepEqual(demo.manualEntries, []);
  assert.equal(demo.counters.manual, 1);
  assert.equal(C.dashboard(demo, { date: '2026-12-16' }).manualSalesToday, 0);
  C.recordManualCashSale(demo, { amount: 1000, date: '2026-12-16' });
  assert.equal(C.dashboard(demo, { date: '2026-12-16' }).manualCashSalesToday, 1000);
  C.clearDemoData(demo, { date: '2026-12-16' });
  assert.equal(C.isEmpty(demo), true);
  assert.deepEqual(demo.manualEntries, []);
  assert.equal(demo.version, 2);
});
