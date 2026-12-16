'use strict';
/* اختبارات نواة دفتر حسابات البقالة — node --test tests/core.test.js */
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../app/src/main/assets/core.js');

const D = '2026-12-01';

function base() {
  const s = C.createState({ date: D, shop: { name: 'بقالة الاختبار', phone: '777000000' } });
  const c = C.addCustomer(s, { name: 'محمد الحمادي', phone: '773333333', openingBalance: 1000, creditLimit: 20000, date: D });
  const rice = C.addItem(s, { name: 'أرز بسمتي', unit: 'كجم', barcode: '629100100001', purchasePrice: 900, salePrice: 1100, quantity: 20, lowStockThreshold: 5, date: D });
  const sugar = C.addItem(s, { name: 'سكر أبيض', unit: 'كجم', purchasePrice: 550, salePrice: 700, quantity: 10, lowStockThreshold: 2, date: D });
  const milk = C.addItem(s, { name: 'حليب مبخر', unit: 'علبة', purchasePrice: 420, salePrice: 550, quantity: 12, lowStockThreshold: 12, expiryDate: '2026-12-20', date: D });
  const sup = C.addSupplier(s, { name: 'مؤسسة الخير', openingBalance: 5000, date: D });
  return { s, c, rice, sugar, milk, sup };
}

function throwsCode(code, fn) {
  assert.throws(fn, (e) => {
    assert.equal(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`);
    assert.match(e.message, /[\u0600-\u06FF]/, 'رسالة الخطأ يجب أن تكون عربية');
    return true;
  });
}

/* أي عملية مرفوضة يجب ألا تغيّر الحالة إطلاقا. */
function rejectedAtomically(s, code, fn) {
  const before = JSON.stringify(s);
  throwsCode(code, fn);
  assert.equal(JSON.stringify(s), before, 'الحالة تغيرت رغم رفض العملية');
}

test('إنشاء حالة وإعداد محل، والعملة ريال يمني فقط', () => {
  const s = C.createState({ date: D });
  assert.equal(s.version, 2);
  assert.equal(s.demo, false);
  assert.equal(s.shop.currency, 'YER');
  assert.equal(C.isEmpty(s), true);
  C.updateShop(s, { name: 'بقالة النور', owner: 'أبو أحمد', address: 'صنعاء' });
  assert.equal(s.shop.name, 'بقالة النور');
  throwsCode('INVALID_INPUT', () => C.updateShop(s, { currency: 'USD' }));
  throwsCode('INVALID_INPUT', () => C.createState({ shop: { currency: 'SAR' } }));
  assert.equal(C.validateState(s), true);
});

test('زبون برصيد افتتاحي: رصيد محسوب وكشف ونص تذكير يدوي', () => {
  const { s, c } = base();
  assert.equal(C.customerBalance(s, c.id), 1000);
  assert.equal(C.listCustomers(s)[0].balance, 1000);
  const text = C.reminderText(s, c.id, { date: '2026-12-05' });
  assert.match(text, /محمد الحمادي/);
  assert.match(text, /1000 ريال يمني/);
  assert.match(text, /بقالة الاختبار/);
  const st = C.customerStatement(s, c.id);
  assert.equal(st.entries.length, 1);
  assert.equal(st.entries[0].type, 'opening');
  assert.equal(st.balance, 1000);
});

test('بيع آجل متعدد الأصناف ينقص المخزون ويزيد الدين ويسجل تكلفة وقت البيع', () => {
  const { s, c, rice, sugar } = base();
  const sale = C.createSale(s, {
    type: 'credit', customerId: c.id, date: '2026-12-02', paid: 1000,
    lines: [{ itemId: rice.id, quantity: 5 }, { itemId: sugar.id, quantity: 3 }]
  });
  assert.equal(sale.subtotal, 5 * 1100 + 3 * 700); // 7600
  assert.equal(sale.total, 7600);
  assert.equal(sale.paid, 1000);
  assert.equal(sale.lines[0].unitCost, 900);
  assert.equal(sale.lines[0].lineCost, 4500);
  assert.equal(C.getItem(s, rice.id).quantity, 15);
  assert.equal(C.getItem(s, sugar.id).quantity, 7);
  assert.equal(C.customerBalance(s, c.id), 1000 + 6600);
  // تغيّر سعر الشراء لاحقا لا يغيّر تكلفة بيع سابق
  C.updateItem(s, rice.id, { purchasePrice: 1200 });
  assert.equal(C.getSale(s, sale.id).lines[0].unitCost, 900);
});

test('قبض جزئي ينقص الدين، والقبض الكامل يصفّره', () => {
  const { s, c, rice } = base();
  C.createSale(s, { type: 'credit', customerId: c.id, date: '2026-12-02', lines: [{ itemId: rice.id, quantity: 4 }] });
  assert.equal(C.customerBalance(s, c.id), 1000 + 4400);
  C.recordCustomerPayment(s, { customerId: c.id, amount: 2000, date: '2026-12-03' });
  assert.equal(C.customerBalance(s, c.id), 3400);
  C.recordCustomerPayment(s, { customerId: c.id, amount: 3400, date: '2026-12-04' });
  assert.equal(C.customerBalance(s, c.id), 0);
  throwsCode('NO_DEBT', () => C.reminderText(s, c.id));
  throwsCode('NO_DEBT', () => C.recordCustomerPayment(s, { customerId: c.id, amount: 1, date: '2026-12-05' }));
});

test('رفض بيع فوق المخزون دون أي تعديل، ولو كان سطرا ثانيا', () => {
  const { s, c, rice, sugar } = base();
  rejectedAtomically(s, 'INSUFFICIENT_STOCK', () => C.createSale(s, {
    type: 'credit', customerId: c.id, date: '2026-12-02',
    lines: [{ itemId: rice.id, quantity: 2 }, { itemId: sugar.id, quantity: 11 }]
  }));
  assert.equal(C.getItem(s, rice.id).quantity, 20);
  assert.equal(s.sales.length, 0);
});

test('رفض قبض أكبر من الدين دون تعديل', () => {
  const { s, c } = base();
  rejectedAtomically(s, 'PAYMENT_EXCEEDS_DEBT',
    () => C.recordCustomerPayment(s, { customerId: c.id, amount: 1001, date: '2026-12-02' }));
});

test('رفض السالب والكسور المالية والكميات والتواريخ الفاسدة دون تعديل', () => {
  const { s, c, rice } = base();
  rejectedAtomically(s, 'INVALID_AMOUNT', () => C.recordCustomerPayment(s, { customerId: c.id, amount: -5, date: '2026-12-02' }));
  rejectedAtomically(s, 'INVALID_AMOUNT', () => C.recordCustomerPayment(s, { customerId: c.id, amount: 10.5, date: '2026-12-02' }));
  rejectedAtomically(s, 'INVALID_QUANTITY', () => C.createSale(s, { type: 'cash', date: '2026-12-02', lines: [{ itemId: rice.id, quantity: -1 }] }));
  rejectedAtomically(s, 'INVALID_QUANTITY', () => C.createSale(s, { type: 'cash', date: '2026-12-02', lines: [{ itemId: rice.id, quantity: 0 }] }));
  rejectedAtomically(s, 'INVALID_QUANTITY', () => C.createSale(s, { type: 'cash', date: '2026-12-02', lines: [{ itemId: rice.id, quantity: 1.0001 }] }));
  rejectedAtomically(s, 'INVALID_DATE', () => C.createSale(s, { type: 'cash', date: '2026-02-30', lines: [{ itemId: rice.id, quantity: 1 }] }));
  rejectedAtomically(s, 'INVALID_AMOUNT', () => C.addExpense(s, { category: 'كهرباء', amount: 0, date: '2026-12-02' }));
  rejectedAtomically(s, 'DUPLICATE_LINE', () => C.createSale(s, {
    type: 'cash', date: '2026-12-02', lines: [{ itemId: rice.id, quantity: 1 }, { itemId: rice.id, quantity: 1 }]
  }));
});

test('رفض تجاوز حد الائتمان دون تعديل، والسماح بما يبلغ الحد بالضبط', () => {
  const { s, rice } = base();
  const c = C.addCustomer(s, { name: 'زبون محدود', creditLimit: 2200, date: D });
  rejectedAtomically(s, 'CREDIT_LIMIT_EXCEEDED', () => C.createSale(s, {
    type: 'credit', customerId: c.id, date: '2026-12-02', lines: [{ itemId: rice.id, quantity: 3 }]
  }));
  // مقدم يجعل الدين عند الحد بالضبط: 3300 - 1100 = 2200
  const sale = C.createSale(s, { type: 'credit', customerId: c.id, date: '2026-12-02', paid: 1100, lines: [{ itemId: rice.id, quantity: 3 }] });
  assert.equal(sale.total, 3300);
  assert.equal(C.customerBalance(s, c.id), 2200);
});

test('بيع نقدي بخصم وكمية وزن عشرية منضبطة', () => {
  const { s, rice } = base();
  const sale = C.createSale(s, { type: 'cash', date: '2026-12-02', discount: 125, lines: [{ itemId: rice.id, quantity: 1.25 }] });
  assert.equal(sale.subtotal, 1375);
  assert.equal(sale.total, 1250);
  assert.equal(sale.paid, 1250);
  assert.equal(C.getItem(s, rice.id).quantity, 18.75);
  rejectedAtomically(s, 'INVALID_AMOUNT', () => C.createSale(s, { type: 'cash', date: '2026-12-02', paid: 100, lines: [{ itemId: rice.id, quantity: 1 }] }));
  rejectedAtomically(s, 'INVALID_AMOUNT', () => C.createSale(s, { type: 'cash', date: '2026-12-02', discount: 99999, lines: [{ itemId: rice.id, quantity: 1 }] }));
  rejectedAtomically(s, 'INVALID_INPUT', () => C.createSale(s, { type: 'credit', date: '2026-12-02', lines: [{ itemId: rice.id, quantity: 1 }] }));
});

test('مرتجع من بيع آجل: يعيد المخزون ويخصم من الدين', () => {
  const { s, c, rice, sugar } = base();
  const sale = C.createSale(s, {
    type: 'credit', customerId: c.id, date: '2026-12-02',
    lines: [{ itemId: rice.id, quantity: 5 }, { itemId: sugar.id, quantity: 2 }]
  }); // 5500 + 1400 = 6900، الدين 7900
  const ret = C.createReturn(s, { saleId: sale.id, date: '2026-12-03', lines: [{ itemId: rice.id, quantity: 2 }] });
  assert.equal(ret.netValue, 2200);
  assert.equal(ret.debtReduction, 2200);
  assert.equal(ret.cashRefund, 0);
  assert.equal(C.getItem(s, rice.id).quantity, 17);
  assert.equal(C.customerBalance(s, c.id), 5700);
});

test('مرتجع بعد سداد الدين كله يُرد نقدا ولا يجعل الدين سالبا', () => {
  const { s, c, rice } = base();
  const sale = C.createSale(s, { type: 'credit', customerId: c.id, date: '2026-12-02', lines: [{ itemId: rice.id, quantity: 2 }] });
  C.recordCustomerPayment(s, { customerId: c.id, amount: 3200, date: '2026-12-03' }); // 1000 + 2200
  assert.equal(C.customerBalance(s, c.id), 0);
  const ret = C.createReturn(s, { saleId: sale.id, date: '2026-12-04', lines: [{ itemId: rice.id, quantity: 2 }] });
  assert.equal(ret.debtReduction, 0);
  assert.equal(ret.cashRefund, 2200);
  assert.equal(C.customerBalance(s, c.id), 0);
  assert.equal(C.getItem(s, rice.id).quantity, 20);
});

test('مرتجع جزئي يخصم من الدين أولا ثم يرد الباقي نقدا', () => {
  const { s, rice } = base();
  const c = C.addCustomer(s, { name: 'زبون', date: D });
  const sale = C.createSale(s, { type: 'credit', customerId: c.id, date: '2026-12-02', paid: 1200, lines: [{ itemId: rice.id, quantity: 2 }] });
  assert.equal(C.customerBalance(s, c.id), 1000); // 2200 - 1200
  const ret = C.createReturn(s, { saleId: sale.id, date: '2026-12-03', lines: [{ itemId: rice.id, quantity: 2 }] });
  assert.equal(ret.netValue, 2200);
  assert.equal(ret.debtReduction, 1000);
  assert.equal(ret.cashRefund, 1200);
  assert.equal(C.customerBalance(s, c.id), 0);
});

test('خصم البيع يوزع تناسبيا على المرتجعات، وإرجاع الكل يعيد الصافي بالضبط', () => {
  const s = C.createState({ date: D, shop: { name: 'محل' } });
  const it = C.addItem(s, { name: 'صنف', unit: 'حبة', purchasePrice: 600, salePrice: 1000, quantity: 10, date: D });
  const sale = C.createSale(s, { type: 'cash', date: '2026-12-02', discount: 1000, lines: [{ itemId: it.id, quantity: 3 }] });
  assert.equal(sale.total, 2000);
  const r1 = C.createReturn(s, { saleId: sale.id, date: '2026-12-03', lines: [{ itemId: it.id, quantity: 1 }] });
  const r2 = C.createReturn(s, { saleId: sale.id, date: '2026-12-04', lines: [{ itemId: it.id, quantity: 1 }] });
  const r3 = C.createReturn(s, { saleId: sale.id, date: '2026-12-05', lines: [{ itemId: it.id, quantity: 1 }] });
  assert.deepEqual([r1.netValue, r2.netValue, r3.netValue], [667, 666, 667]);
  assert.equal(r1.cashRefund + r2.cashRefund + r3.cashRefund, 2000);
  assert.equal(C.getItem(s, it.id).quantity, 10);
  rejectedAtomically(s, 'RETURN_EXCEEDS_SALE', () => C.createReturn(s, { saleId: sale.id, date: '2026-12-06', lines: [{ itemId: it.id, quantity: 1 }] }));
});

test('رفض مرتجع أكبر من المباع أو لصنف خارج البيع أو بتاريخ سابق', () => {
  const { s, rice, sugar } = base();
  const sale = C.createSale(s, { type: 'cash', date: '2026-12-02', lines: [{ itemId: rice.id, quantity: 2 }] });
  rejectedAtomically(s, 'RETURN_EXCEEDS_SALE', () => C.createReturn(s, { saleId: sale.id, date: '2026-12-03', lines: [{ itemId: rice.id, quantity: 3 }] }));
  rejectedAtomically(s, 'INVALID_INPUT', () => C.createReturn(s, { saleId: sale.id, date: '2026-12-03', lines: [{ itemId: sugar.id, quantity: 1 }] }));
  rejectedAtomically(s, 'INVALID_DATE', () => C.createReturn(s, { saleId: sale.id, date: '2026-12-01', lines: [{ itemId: rice.id, quantity: 1 }] }));
});

test('إلغاء بيع يعيد المخزون ويرد المدفوع ويخرج من المبيعات ويبقى في الصندوق بتاريخيه', () => {
  const { s, c, rice } = base();
  const sale = C.createSale(s, { type: 'credit', customerId: c.id, date: '2026-12-02', paid: 1000, lines: [{ itemId: rice.id, quantity: 4 }] });
  assert.equal(C.customerBalance(s, c.id), 1000 + 3400);
  const cancelled = C.cancelSale(s, sale.id, { date: '2026-12-04', reason: 'سُجل على زبون خطأ' });
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.cancellationCashRefund, 1000);
  assert.equal(C.getItem(s, rice.id).quantity, 20);
  assert.equal(C.customerBalance(s, c.id), 1000);
  assert.equal(C.periodReport(s, { from: '2026-12-01', to: '2026-12-31' }).salesTotal, 0);
  assert.equal(C.cashFlow(s, { from: '2026-12-02', to: '2026-12-02' }).cashFromSales, 1000);
  assert.equal(C.cashFlow(s, { from: '2026-12-04', to: '2026-12-04' }).cancellationRefunds, 1000);
  throwsCode('SALE_CANCELLED', () => C.cancelSale(s, sale.id, { date: '2026-12-05', reason: 'مرة أخرى' }));
  throwsCode('SALE_CANCELLED', () => C.createReturn(s, { saleId: sale.id, date: '2026-12-05', lines: [{ itemId: rice.id, quantity: 1 }] }));
  // الكشف يري البيع وإلغاءه وينتهي عند الرصيد الصحيح
  const st = C.customerStatement(s, c.id);
  assert.equal(st.entries.at(-1).type, 'sale.cancelled');
  assert.equal(st.entries.at(-1).balanceAfter, 1000);
});

test('منع إلغاء يفسد الرصيد: بعد قبض من الدين، أو مع مرتجع، أو بلا سبب', () => {
  const { s, rice } = base();
  const c = C.addCustomer(s, { name: 'زبون', date: D });
  const sale = C.createSale(s, { type: 'credit', customerId: c.id, date: '2026-12-02', lines: [{ itemId: rice.id, quantity: 2 }] });
  C.recordCustomerPayment(s, { customerId: c.id, amount: 500, date: '2026-12-03' });
  rejectedAtomically(s, 'CANCEL_WOULD_BREAK_BALANCE', () => C.cancelSale(s, sale.id, { date: '2026-12-04', reason: 'خطأ' }));

  const sale2 = C.createSale(s, { type: 'cash', date: '2026-12-04', lines: [{ itemId: rice.id, quantity: 2 }] });
  C.createReturn(s, { saleId: sale2.id, date: '2026-12-05', lines: [{ itemId: rice.id, quantity: 1 }] });
  rejectedAtomically(s, 'SALE_HAS_RETURNS', () => C.cancelSale(s, sale2.id, { date: '2026-12-06', reason: 'خطأ' }));

  const sale3 = C.createSale(s, { type: 'cash', date: '2026-12-06', lines: [{ itemId: rice.id, quantity: 1 }] });
  rejectedAtomically(s, 'INVALID_INPUT', () => C.cancelSale(s, sale3.id, { date: '2026-12-07' }));
});

test('شراء متعدد الأصناف يزيد المخزون ويحدث سعر الشراء، ودفعة مورد منضبطة', () => {
  const { s, rice, milk, sup } = base();
  const p = C.createPurchase(s, {
    supplierId: sup.id, date: '2026-12-02', paid: 5000,
    lines: [
      { itemId: rice.id, quantity: 30, unitCost: 950, salePrice: 1150 },
      { itemId: milk.id, quantity: 24, unitCost: 430 }
    ]
  });
  assert.equal(p.total, 30 * 950 + 24 * 430); // 38820
  assert.equal(C.getItem(s, rice.id).quantity, 50);
  assert.equal(C.getItem(s, rice.id).purchasePrice, 950);
  assert.equal(C.getItem(s, rice.id).salePrice, 1150);
  assert.equal(C.supplierBalance(s, sup.id), 5000 + 38820 - 5000);
  C.recordSupplierPayment(s, { supplierId: sup.id, amount: 8820, date: '2026-12-03' });
  assert.equal(C.supplierBalance(s, sup.id), 30000);
  rejectedAtomically(s, 'PAYMENT_EXCEEDS_DEBT', () => C.recordSupplierPayment(s, { supplierId: sup.id, amount: 30001, date: '2026-12-04' }));
  rejectedAtomically(s, 'INVALID_AMOUNT', () => C.createPurchase(s, { supplierId: sup.id, date: '2026-12-04', paid: 999999, lines: [{ itemId: rice.id, quantity: 1 }] }));
  const st = C.supplierStatement(s, sup.id);
  assert.deepEqual(st.entries.map((e) => e.type), ['opening', 'purchase', 'payment']);
  assert.equal(st.entries.at(-1).balanceAfter, 30000);
});

test('تسوية جرد موثقة، والكمية لا تعدل مباشرة', () => {
  const { s, rice } = base();
  const adj = C.adjustStock(s, { itemId: rice.id, countedQuantity: 18.5, reason: 'جرد شهري: هالك ورطوبة', date: '2026-12-10' });
  assert.equal(adj.quantityBefore, 20);
  assert.equal(adj.delta, -1.5);
  assert.equal(C.getItem(s, rice.id).quantity, 18.5);
  throwsCode('INVALID_INPUT', () => C.updateItem(s, rice.id, { quantity: 99 }));
  rejectedAtomically(s, 'INVALID_INPUT', () => C.adjustStock(s, { itemId: rice.id, countedQuantity: 1, date: '2026-12-11' }));
  assert.ok(C.listAuditLog(s).some((a) => a.type === 'stock.adjusted'));
});

test('باركود فريد وبحث بالاسم العربي والباركود', () => {
  const { s, rice } = base();
  rejectedAtomically(s, 'DUPLICATE_BARCODE', () => C.addItem(s, { name: 'أرز آخر', barcode: '629100100001', date: D }));
  assert.equal(C.searchItems(s, '629100100001')[0].id, rice.id);
  assert.equal(C.searchItems(s, 'ارز')[0].id, rice.id); // همزة مهملة
  assert.equal(C.searchItems(s, 'حليب').length, 1);
  assert.equal(C.searchItems(s, '').length, 3);
  assert.equal(C.searchItems(s, 'غير موجود').length, 0);
});

test('نواقص وقريبة الانتهاء والمنتهية', () => {
  const { s, milk, sugar } = base();
  assert.deepEqual(C.lowStockItems(s).map((i) => i.id), [milk.id]); // 12 عند حد 12
  C.adjustStock(s, { itemId: sugar.id, countedQuantity: 1, reason: 'جرد', date: '2026-12-02' });
  assert.equal(C.lowStockItems(s).length, 2);
  const soon = C.expiringItems(s, { date: '2026-12-01', withinDays: 30 });
  assert.equal(soon.length, 1);
  assert.equal(soon[0].daysLeft, 19);
  assert.equal(soon[0].expired, false);
  const later = C.expiringItems(s, { date: '2026-12-25', withinDays: 30 });
  assert.equal(later[0].expired, true);
  assert.equal(later[0].daysLeft, -5);
});

test('تعديل زبون: حد ائتمان ورفع الحد وإزالته، ورفض افتتاحي يقلب الدين سالبا', () => {
  const { s, c } = base();
  C.recordCustomerPayment(s, { customerId: c.id, amount: 1000, date: '2026-12-02' });
  rejectedAtomically(s, 'INVALID_AMOUNT', () => C.updateCustomer(s, c.id, { openingBalance: 500, date: '2026-12-03' }));
  C.updateCustomer(s, c.id, { creditLimit: null, phone: '770000000' });
  assert.equal(C.getCustomer(s, c.id).creditLimit, null);
  throwsCode('INVALID_INPUT', () => C.updateCustomer(s, c.id, { balance: 0 }));
  throwsCode('NOT_FOUND', () => C.getCustomer(s, 'CUS-9999'));
});

test('إغلاق يومي: نقد متوقع من كل الحركات، وفرق المعدود', () => {
  const { s, c, rice, sugar, milk, sup } = base();
  const cash = C.createSale(s, { type: 'cash', date: '2026-12-02', lines: [{ itemId: rice.id, quantity: 2 }] }); // +2200
  C.createSale(s, { type: 'credit', customerId: c.id, date: '2026-12-02', paid: 400, lines: [{ itemId: sugar.id, quantity: 2 }] }); // +400
  C.recordCustomerPayment(s, { customerId: c.id, amount: 500, date: '2026-12-02' }); // +500
  C.createPurchase(s, { supplierId: sup.id, date: '2026-12-02', paid: 1200, lines: [{ itemId: milk.id, quantity: 10, unitCost: 420 }] }); // -1200
  C.recordSupplierPayment(s, { supplierId: sup.id, amount: 1000, date: '2026-12-02' }); // -1000
  C.addExpense(s, { category: 'مواصلات', amount: 300, date: '2026-12-02' }); // -300
  C.createReturn(s, { saleId: cash.id, date: '2026-12-02', lines: [{ itemId: rice.id, quantity: 1 }] }); // -1100

  const closing = C.closeDay(s, { date: '2026-12-02', openingCash: 10000, countedCash: 9400 });
  assert.equal(closing.cashIn, 3100);
  assert.equal(closing.cashOut, 3600);
  assert.equal(closing.expectedCash, 9500);
  assert.equal(closing.difference, -100);
  assert.equal(closing.returnRefunds, 1100);
  assert.equal(closing.periodFrom, null);
});

test('بعد الإغلاق: لا حركة في اليوم المغلق، والإغلاق التالي يغطي ما بعده، وإعادة الفتح للتصحيح', () => {
  const { s, rice } = base();
  C.createSale(s, { type: 'cash', date: '2026-12-02', lines: [{ itemId: rice.id, quantity: 1 }] });
  C.closeDay(s, { date: '2026-12-02', countedCash: 1100 });
  rejectedAtomically(s, 'PERIOD_CLOSED', () => C.createSale(s, { type: 'cash', date: '2026-12-02', lines: [{ itemId: rice.id, quantity: 1 }] }));
  rejectedAtomically(s, 'PERIOD_CLOSED', () => C.addExpense(s, { category: 'كهرباء', amount: 100, date: '2026-12-01' }));
  rejectedAtomically(s, 'PERIOD_CLOSED', () => C.closeDay(s, { date: '2026-12-02', countedCash: 0 }));

  // يومان بلا إغلاق ثم إغلاق واحد يغطيهما، والافتتاحي معدود السابق
  C.createSale(s, { type: 'cash', date: '2026-12-03', lines: [{ itemId: rice.id, quantity: 1 }] });
  C.addExpense(s, { category: 'كهرباء', amount: 100, date: '2026-12-04' });
  const second = C.closeDay(s, { date: '2026-12-04', countedCash: 2100 });
  assert.equal(second.periodFrom, '2026-12-03');
  assert.equal(second.openingCash, 1100);
  assert.equal(second.expectedCash, 1100 + 1100 - 100);
  assert.equal(second.difference, 0);

  const reopened = C.reopenLastClosing(s);
  assert.equal(reopened.date, '2026-12-04');
  C.addExpense(s, { category: 'تصحيح', amount: 100, date: '2026-12-04' });
  assert.equal(C.closeDay(s, { date: '2026-12-04', countedCash: 2000 }).difference, 0);
});

test('تقرير فترة: ربح تقديري دقيق بعد خصم ومرتجع ومصروفات', () => {
  const s = C.createState({ date: D, shop: { name: 'محل' } });
  const c = C.addCustomer(s, { name: 'زبون', date: D });
  const sup = C.addSupplier(s, { name: 'مورد', date: D });
  const it = C.addItem(s, { name: 'صنف', unit: 'حبة', purchasePrice: 600, salePrice: 1000, quantity: 20, date: D });
  const cash = C.createSale(s, { type: 'cash', date: '2026-12-02', discount: 1000, lines: [{ itemId: it.id, quantity: 10 }] }); // 9000
  C.createReturn(s, { saleId: cash.id, date: '2026-12-03', lines: [{ itemId: it.id, quantity: 2 }] }); // صافي 1800
  C.createSale(s, { type: 'credit', customerId: c.id, date: '2026-12-04', lines: [{ itemId: it.id, quantity: 2 }] }); // 2000
  C.createPurchase(s, { supplierId: sup.id, date: '2026-12-05', paid: 1000, lines: [{ itemId: it.id, quantity: 5, unitCost: 600 }] });
  C.addExpense(s, { category: 'إيجار جزئي', amount: 500, date: '2026-12-06' });

  const r = C.periodReport(s, { from: '2026-12-01', to: '2026-12-31' });
  assert.equal(r.grossSales, 12000);
  assert.equal(r.discounts, 1000);
  assert.equal(r.salesTotal, 11000);
  assert.equal(r.returnsNet, 1800);
  assert.equal(r.netSales, 9200);
  assert.equal(r.costOfGoodsSold, 6000); // 7200 - 1200
  assert.equal(r.expensesTotal, 500);
  assert.equal(r.estimatedProfit, 2700); // 9200 - 6000 - 500
  assert.equal(r.purchasesTotal, 3000);
  assert.equal(r.collected, 9000);
  assert.equal(r.returnRefunds, 1800);
  assert.equal(r.customerDebtsAtEnd, 2000);
  assert.equal(r.supplierDuesAtEnd, 2000);
  assert.equal(r.topDebts[0].balance, 2000);
  assert.equal(r.topItems[0].netQuantity, 10);
  assert.equal(r.cashSalesTotal, 9000);
  assert.equal(r.creditSalesTotal, 2000);
});

test('ديون التقرير كما في نهاية الفترة لا كما اليوم', () => {
  const { s, c, rice } = base();
  C.createSale(s, { type: 'credit', customerId: c.id, date: '2026-12-02', lines: [{ itemId: rice.id, quantity: 2 }] });
  C.recordCustomerPayment(s, { customerId: c.id, amount: 3200, date: '2026-12-20' });
  assert.equal(C.periodReport(s, { from: '2026-12-01', to: '2026-12-05' }).customerDebtsAtEnd, 3200);
  assert.equal(C.periodReport(s, { from: '2026-12-01', to: '2026-12-31' }).customerDebtsAtEnd, 0);
  throwsCode('INVALID_DATE', () => C.periodReport(s, { from: '2026-12-31', to: '2026-12-01' }));
});

test('لوحة اليوم', () => {
  const { s, c, rice, milk } = base();
  C.createSale(s, { type: 'cash', date: '2026-12-02', lines: [{ itemId: rice.id, quantity: 2 }] });
  C.createSale(s, { type: 'credit', customerId: c.id, date: '2026-12-02', lines: [{ itemId: milk.id, quantity: 2 }] });
  C.addExpense(s, { category: 'مواصلات', amount: 200, date: '2026-12-02' });
  const d = C.dashboard(s, { date: '2026-12-02' });
  assert.equal(d.salesToday, 2200 + 1100);
  assert.equal(d.salesCountToday, 2);
  assert.equal(d.cashInToday, 2200);
  assert.equal(d.cashOutToday, 200);
  assert.equal(d.estimatedProfitToday, 3300 - (1800 + 840) - 200);
  assert.equal(d.totalCustomerDebts, 2100);
  assert.equal(d.totalSupplierDues, 5000);
  assert.equal(d.topDebts[0].customerId, c.id);
  assert.ok(d.lowStock.some((i) => i.id === milk.id));
  assert.ok(d.expiringSoon.some((i) => i.id === milk.id));
  assert.equal(d.lastClosing, null);
});

test('كشف زبون مرتب بالتاريخ مع رصيد بعد كل حركة', () => {
  const { s, c, rice } = base();
  const sale = C.createSale(s, { type: 'credit', customerId: c.id, date: '2026-12-03', paid: 200, lines: [{ itemId: rice.id, quantity: 2 }] });
  C.recordCustomerPayment(s, { customerId: c.id, amount: 500, date: '2026-12-02' }); // أُدخل متأخرا بتاريخ أسبق
  C.createReturn(s, { saleId: sale.id, date: '2026-12-04', lines: [{ itemId: rice.id, quantity: 1 }] });
  const st = C.customerStatement(s, c.id);
  assert.deepEqual(st.entries.map((e) => e.date), ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']);
  assert.deepEqual(st.entries.map((e) => e.balanceAfter), [1000, 500, 2500, 1400]);
  assert.equal(st.balance, 1400);
});

test('نسخة احتياطية: تصدير واستعادة مطابقة، ورفض كل فاسد', () => {
  const { s, c, rice } = base();
  C.createSale(s, { type: 'credit', customerId: c.id, date: '2026-12-02', lines: [{ itemId: rice.id, quantity: 2.5 }] });
  const text = C.serializeBackup(s);
  const restored = C.parseBackup(text);
  assert.deepEqual(restored, s);
  // الاستعادة مستقلة: تعديلها لا يمس الأصل
  C.addExpense(restored, { category: 'كهرباء', amount: 100, date: '2026-12-03' });
  assert.equal(s.expenses.length, 0);

  throwsCode('INVALID_BACKUP', () => C.parseBackup('ليس json'));
  throwsCode('INVALID_BACKUP', () => C.parseBackup(''));
  throwsCode('INVALID_BACKUP', () => C.parseBackup(JSON.stringify({ app: 'غيره', backupVersion: 1, state: s })));
  throwsCode('UNSUPPORTED_VERSION', () => C.parseBackup(JSON.stringify({ app: 'grocery-ledger', backupVersion: 99, state: s })));

  const tampered = JSON.parse(text);
  tampered.state.items[0].quantity = -5;
  throwsCode('INVALID_STATE', () => C.parseBackup(JSON.stringify(tampered)));

  const brokenRef = JSON.parse(text);
  brokenRef.state.sales[0].customerId = 'CUS-9999';
  throwsCode('INVALID_STATE', () => C.parseBackup(JSON.stringify(brokenRef)));

  const future = JSON.parse(text);
  future.state.version = 3;
  throwsCode('UNSUPPORTED_VERSION', () => C.parseBackup(JSON.stringify(future)));
});

test('فحص حالة يرفض باركودا مكررا ودينا سالبا وأرقام بيع غير متسقة', () => {
  const { s, c, rice } = base();
  C.createSale(s, { type: 'credit', customerId: c.id, date: '2026-12-02', lines: [{ itemId: rice.id, quantity: 1 }] });
  const a = JSON.parse(JSON.stringify(s));
  a.items[1].barcode = a.items[0].barcode;
  throwsCode('INVALID_STATE', () => C.validateState(a));
  const b = JSON.parse(JSON.stringify(s));
  b.customerPayments.push({ id: 'PAY-9999', seq: 999, customerId: c.id, date: '2026-12-03', amount: 999999, note: '' });
  throwsCode('INVALID_STATE', () => C.validateState(b));
  const d = JSON.parse(JSON.stringify(s));
  d.sales[0].total += 1;
  throwsCode('INVALID_STATE', () => C.validateState(d));
});

test('CSV: BOM وهروب فواصل واقتباس وأسطر وصيغ Excel', () => {
  const s = C.createState({ date: D, shop: { name: 'محل' } });
  C.addCustomer(s, { name: 'أحمد, "الكبير"', note: '=SUM(A1:A9)', openingBalance: 700, date: D });
  const it = C.addItem(s, { name: 'أرز', unit: 'كجم', purchasePrice: 900, salePrice: 1100, quantity: 5, note: 'سطر\nثان', date: D });
  C.createSale(s, { type: 'cash', date: '2026-12-02', lines: [{ itemId: it.id, quantity: 1 }] });
  C.addExpense(s, { category: 'كهرباء', amount: 300, date: '2026-12-02' });

  const customers = C.exportCSV(s, 'customers');
  assert.equal(customers.charCodeAt(0), 0xFEFF);
  assert.match(customers, /"أحمد, ""الكبير"""/);
  assert.match(customers, /'=SUM\(A1:A9\)/);
  assert.match(customers, /\r\n/);
  assert.match(C.exportCSV(s, 'items'), /"سطر\nثان"/);
  assert.match(C.exportCSV(s, 'sales'), /SALE-0001,2026-12-02,نقدي,نشط/);
  assert.match(C.exportCSV(s, 'expenses'), /كهرباء,300/);
  for (const kind of C.CSV_TYPES) assert.ok(C.exportCSV(s, kind).length > 10, kind);
  throwsCode('INVALID_INPUT', () => C.exportCSV(s, 'لا شيء'));
});

test('سجل تدقيق لكل عملية مالية ومخزون', () => {
  const { s, c, rice, sup } = base();
  const sale = C.createSale(s, { type: 'credit', customerId: c.id, date: '2026-12-02', lines: [{ itemId: rice.id, quantity: 2 }] });
  C.createReturn(s, { saleId: sale.id, date: '2026-12-03', lines: [{ itemId: rice.id, quantity: 1 }] });
  C.recordCustomerPayment(s, { customerId: c.id, amount: 100, date: '2026-12-03' });
  C.createPurchase(s, { supplierId: sup.id, date: '2026-12-03', lines: [{ itemId: rice.id, quantity: 5 }] });
  C.recordSupplierPayment(s, { supplierId: sup.id, amount: 100, date: '2026-12-03' });
  C.addExpense(s, { category: 'كهرباء', amount: 100, date: '2026-12-03' });
  C.adjustStock(s, { itemId: rice.id, countedQuantity: 20, reason: 'جرد', date: '2026-12-03' });
  C.closeDay(s, { date: '2026-12-03', countedCash: 0 });
  const types = C.listAuditLog(s).map((a) => a.type);
  for (const t of ['sale.created', 'sale.returned', 'customer.payment', 'purchase.created',
    'supplier.payment', 'expense.created', 'stock.adjusted', 'day.closed',
    'customer.created', 'item.created', 'supplier.created']) {
    assert.ok(types.includes(t), `سجل التدقيق ينقصه ${t}`);
  }
  assert.ok(C.listAuditLog(s).every((a) => /[\u0600-\u06FF]/.test(a.summary)));
});

test('بيانات تجريبية يمنية موسومة، وحذفها يبدأ فارغا، والدفتر الحقيقي محمي', () => {
  const s = C.createDemoState({ date: '2026-12-16' });
  assert.equal(s.demo, true);
  assert.match(s.shop.name, /تجريبية/);
  assert.equal(s.items.length, 9);
  assert.equal(s.customers.length, 3);
  assert.equal(s.suppliers.length, 2);
  assert.ok(s.sales.length >= 4 && s.purchases.length === 2 && s.returns.length === 1);
  assert.equal(C.validateState(s), true);
  const d = C.dashboard(s, { date: '2026-12-16' });
  assert.equal(d.demo, true);
  assert.equal(d.salesToday, 3550); // أرز 2.5 × 1100 + ماء 4 × 200
  assert.ok(d.totalCustomerDebts > 0 && d.totalSupplierDues > 0);
  assert.ok(d.lowStock.length > 0 && d.expiringSoon.length > 0);
  // نسخة التجريبية تستعاد موسومة
  assert.equal(C.parseBackup(C.serializeBackup(s)).demo, true);

  C.clearDemoData(s, { date: '2026-12-16' });
  assert.equal(s.demo, false);
  assert.equal(C.isEmpty(s), true);
  assert.equal(s.shop.name, '');

  const real = base().s;
  throwsCode('NOT_DEMO', () => C.clearDemoData(real));
  throwsCode('NOT_EMPTY', () => C.loadDemoData(real, { date: '2026-12-16' }));
  const empty = C.createState({ date: D });
  C.loadDemoData(empty, { date: '2026-12-16' });
  assert.equal(empty.demo, true);
});

test('قوائم بمرشحات وسعر بيع خاص في سطر', () => {
  const { s, c, rice, sup } = base();
  const special = C.createSale(s, { type: 'cash', date: '2026-12-02', lines: [{ itemId: rice.id, quantity: 1, unitPrice: 1000 }] });
  assert.equal(special.total, 1000);
  assert.equal(C.getItem(s, rice.id).salePrice, 1100); // السعر الخاص لا يغير الصنف
  C.createSale(s, { type: 'credit', customerId: c.id, date: '2026-12-05', lines: [{ itemId: rice.id, quantity: 1 }] });
  C.createPurchase(s, { supplierId: sup.id, date: '2026-12-03', lines: [{ itemId: rice.id, quantity: 5 }] });
  C.addExpense(s, { category: 'كهرباء', amount: 100, date: '2026-12-03' });
  assert.equal(C.listSales(s).length, 2);
  assert.equal(C.listSales(s)[0].date, '2026-12-05'); // الأحدث أولا
  assert.equal(C.listSales(s, { customerId: c.id }).length, 1);
  assert.equal(C.listSales(s, { from: '2026-12-03' }).length, 1);
  assert.equal(C.listPurchases(s, { supplierId: sup.id }).length, 1);
  assert.equal(C.listExpenses(s, { to: '2026-12-02' }).length, 0);
});

test('المخرجات نسخ: تعديلها من الواجهة لا يفسد الحالة', () => {
  const { s, c, rice } = base();
  const item = C.getItem(s, rice.id);
  item.quantity = 9999;
  assert.equal(C.getItem(s, rice.id).quantity, 20);
  const sale = C.createSale(s, { type: 'credit', customerId: c.id, date: '2026-12-02', lines: [{ itemId: rice.id, quantity: 1 }] });
  sale.total = 1;
  assert.equal(C.getSale(s, sale.id).total, 1100);
});

test('معرفات متسلسلة مقروءة وتواريخ مساعدة', () => {
  const { s, c, rice } = base();
  assert.equal(c.id, 'CUS-0001');
  assert.equal(rice.id, 'ITM-0001');
  assert.equal(C.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(C.isValidDate('2024-02-29'), true);
  assert.equal(C.isValidDate('2026-02-29'), false);
  assert.match(C.todayISO(), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(s.seq > 1, true);
});

test('يعمل في المتصفح: window.GroceryCore بلا module وبلا شبكة', () => {
  const fs = require('node:fs');
  const vm = require('node:vm');
  const path = require('node:path');
  const code = fs.readFileSync(path.join(__dirname, '../app/src/main/assets/core.js'), 'utf8');
  assert.doesNotMatch(code, /\bfetch\s*\(|XMLHttpRequest|require\s*\(/);
  const sandbox = { window: {}, console };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  const B = sandbox.window.GroceryCore;
  assert.equal(typeof B.createSale, 'function');
  const s = B.createDemoState({ date: '2026-12-16' });
  assert.equal(B.dashboard(s, { date: '2026-12-16' }).salesToday, 3550);
});
