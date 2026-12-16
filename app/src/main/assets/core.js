'use strict';

/*
 * GroceryCore — نواة حسابات ومخزون لبقالة صغيرة في اليمن.
 *
 * JavaScript خالص، بلا تبعيات وبلا شبكة. يعمل في المتصفح/WebView
 * (window.GroceryCore) وفي Node (module.exports).
 *
 * قواعد ثابتة:
 *  - العملة ريال يمني (YER) فقط، وكل المبالغ أعداد صحيحة.
 *  - الكميات موجبة وتسمح بثلاث خانات عشرية كحد أقصى (للوزن: 1.250 كجم)،
 *    وتُقرَّب حسابات الكمية دائما إلى 3 خانات، ومبلغ كل سطر إلى ريال صحيح.
 *  - التواريخ نصوص YYYY-MM-DD.
 *  - كل عملية معدِّلة ذرّية: تُنفَّذ على نسخة، وتُفحص الحالة كاملة،
 *    ولا تُكتب في الحالة الأصلية إلا عند النجاح الكامل. عند أي خطأ
 *    تبقى الحالة كما كانت تماما.
 *  - الربح تقديري تشغيلي، وليس محاسبة قانونية كاملة.
 *  - الإصدار 2 يضيف عمليات «مبلغ فقط» للبقالة اليدوية (دين/بيع نقدي/شراء
 *    مورد بلا أصناف) بجانب فواتير الأصناف، ويرحّل بيانات الإصدار 1 دون فقد.
 *    مبيعات المبلغ فقط منفصلة عن مبيعات الأصناف، ولا تدخل الربح التقديري
 *    لأن تكلفتها غير معروفة؛ لا يُخترع لها ربح.
 *
 * التوثيق الكامل: docs/CORE-API.md
 */

(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.GroceryCore = api;
  }
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : null, function () {

  var VERSION = 2;
  var BACKUP_APP = 'grocery-ledger';
  var BACKUP_VERSION = 2;
  var CURRENCY = 'YER';

  var COUNTERS = ['customer', 'item', 'sale', 'return', 'payment', 'supplier',
    'purchase', 'supplierPayment', 'expense', 'adjustment', 'closing', 'manual', 'audit'];
  var COLLECTIONS = ['customers', 'items', 'sales', 'returns', 'customerPayments',
    'suppliers', 'purchases', 'supplierPayments', 'expenses', 'adjustments',
    'manualEntries', 'closings', 'auditLog'];
  var MANUAL_TYPES = ['debt', 'cash_sale', 'supplier_purchase'];

  // ---------------------------------------------------------------- أخطاء
  function fail(code, message) {
    var err = new Error(message);
    err.code = code;
    throw err;
  }

  // ---------------------------------------------------------------- أدوات
  function isObject(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }

  function clone(v) {
    if (v === undefined) return undefined;
    return JSON.parse(JSON.stringify(v));
  }

  function round3(n) { return Math.round(n * 1000) / 1000; }

  function todayISO() {
    var d = new Date();
    var m = String(d.getMonth() + 1).padStart(2, '0');
    var day = String(d.getDate()).padStart(2, '0');
    return d.getFullYear() + '-' + m + '-' + day;
  }

  function isValidDate(s) {
    if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    var p = s.split('-').map(Number);
    var d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
    return d.getUTCFullYear() === p[0] && d.getUTCMonth() === p[1] - 1 && d.getUTCDate() === p[2];
  }

  function reqDate(value, label) {
    var v = (value === undefined || value === null || value === '') ? todayISO() : value;
    if (!isValidDate(v)) fail('INVALID_DATE', (label || 'التاريخ') + ' غير صحيح، والصيغة المطلوبة YYYY-MM-DD.');
    return v;
  }

  function optDate(value, label) {
    if (value === undefined || value === null || value === '') return null;
    if (!isValidDate(value)) fail('INVALID_DATE', (label || 'التاريخ') + ' غير صحيح، والصيغة المطلوبة YYYY-MM-DD.');
    return value;
  }

  function addDays(date, days) {
    if (!isValidDate(date)) fail('INVALID_DATE', 'التاريخ غير صحيح، والصيغة المطلوبة YYYY-MM-DD.');
    var p = date.split('-').map(Number);
    var d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + days));
    return d.toISOString().slice(0, 10);
  }

  function daysBetween(from, to) {
    var a = from.split('-').map(Number), b = to.split('-').map(Number);
    return Math.round((Date.UTC(b[0], b[1] - 1, b[2]) - Date.UTC(a[0], a[1] - 1, a[2])) / 86400000);
  }

  function reqObject(v, label) {
    if (!isObject(v)) fail('INVALID_INPUT', (label || 'المدخلات') + ' يجب أن تكون كائنا.');
    return v;
  }

  function reqText(value, label, max) {
    if (typeof value !== 'string' || value.trim() === '') fail('INVALID_INPUT', label + ' مطلوب.');
    var v = value.trim();
    if (v.length > (max || 200)) fail('INVALID_INPUT', label + ' طويل جدا.');
    return v;
  }

  function optText(value, label, max) {
    if (value === undefined || value === null) return '';
    if (typeof value !== 'string') fail('INVALID_INPUT', label + ' يجب أن يكون نصا.');
    var v = value.trim();
    if (v.length > (max || 500)) fail('INVALID_INPUT', label + ' طويل جدا.');
    return v;
  }

  // مبلغ: ريال يمني صحيح. min افتراضيا 0.
  function money(value, label, opts) {
    opts = opts || {};
    if (value === undefined || value === null || value === '') {
      if ('def' in opts) return opts.def;
      fail('INVALID_AMOUNT', label + ' مطلوب.');
    }
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
      fail('INVALID_AMOUNT', label + ' يجب أن يكون مبلغا صحيحا بالريال اليمني، بلا كسور.');
    }
    var min = ('min' in opts) ? opts.min : 0;
    if (value < min) {
      fail('INVALID_AMOUNT', min > 0
        ? label + ' يجب أن يكون أكبر من صفر.'
        : label + ' لا يمكن أن يكون سالبا.');
    }
    return value;
  }

  // كمية: موجبة (أو صفر فأكثر مع allowZero)، 3 خانات عشرية كحد أقصى.
  function quantity(value, label, opts) {
    opts = opts || {};
    if (value === undefined || value === null || value === '') {
      if ('def' in opts) return opts.def;
      fail('INVALID_QUANTITY', label + ' مطلوبة.');
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      fail('INVALID_QUANTITY', label + ' يجب أن تكون رقما.');
    }
    if (Math.abs(value * 1000 - Math.round(value * 1000)) > 1e-6) {
      fail('INVALID_QUANTITY', label + ' تسمح بثلاث خانات عشرية كحد أقصى (مثال: 1.250).');
    }
    var v = round3(value);
    if (opts.allowZero ? v < 0 : v <= 0) {
      fail('INVALID_QUANTITY', opts.allowZero
        ? label + ' لا يمكن أن تكون سالبة.'
        : label + ' يجب أن تكون أكبر من صفر.');
    }
    return v;
  }

  function findById(list, id) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  function mustFind(list, id, label) {
    var r = (typeof id === 'string') ? findById(list, id) : null;
    if (!r) fail('NOT_FOUND', label + ' غير موجود.');
    return r;
  }

  function nextId(state, counter, prefix) {
    var n = state.counters[counter]++;
    return prefix + '-' + String(n).padStart(4, '0');
  }

  function nextSeq(state) { return state.seq++; }

  function audit(state, date, type, entityId, summary, amount) {
    state.auditLog.push({
      id: nextId(state, 'audit', 'AUD'),
      seq: nextSeq(state),
      date: date,
      type: type,
      entityId: entityId || null,
      summary: summary,
      amount: (amount === undefined ? null : amount)
    });
  }

  function byDateSeq(a, b) {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    return (a.seq || 0) - (b.seq || 0);
  }
  function byDateSeqDesc(a, b) { return byDateSeq(b, a); }

  function latestClosing(state) {
    if (!state.closings.length) return null;
    return state.closings.slice().sort(byDateSeq)[state.closings.length - 1];
  }

  // لا حركة مالية/مخزون في يوم مُغلق أو قبله؛ أعد فتح آخر إغلاق أولا إن لزم.
  function assertOpenDate(state, date) {
    var last = latestClosing(state);
    if (last && date <= last.date) {
      fail('PERIOD_CLOSED', 'اليوم ' + last.date + ' مُغلق، فلا يمكن تسجيل حركة فيه أو قبله. أعد فتح آخر إغلاق أولا إن كان التصحيح مقصودا.');
    }
  }

  function checkPatchKeys(patch, allowed, label) {
    Object.keys(patch).forEach(function (k) {
      if (allowed.indexOf(k) === -1) fail('INVALID_INPUT', 'الحقل «' + k + '» لا يمكن تعديله في ' + label + '.');
    });
  }

  function normalizeArabic(s) {
    return String(s).toLowerCase()
      .replace(/[ً-ٰٟـ]/g, '')
      .replace(/[إأآ]/g, 'ا')
      .replace(/ى/g, 'ي')
      .replace(/ة/g, 'ه')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // ---------------------------------------------------------- إنشاء الحالة
  function createState(opts) {
    opts = opts || {};
    reqObject(opts, 'خيارات إنشاء الحالة');
    var shopIn = opts.shop || {};
    reqObject(shopIn, 'بيانات المحل');
    if (shopIn.currency !== undefined && shopIn.currency !== CURRENCY) {
      fail('INVALID_INPUT', 'العملة المدعومة هي الريال اليمني (YER) فقط.');
    }
    var counters = {};
    COUNTERS.forEach(function (c) { counters[c] = 1; });
    var state = {
      version: VERSION,
      demo: false,
      createdDate: reqDate(opts.date, 'تاريخ الإنشاء'),
      shop: {
        name: shopIn.name ? reqText(shopIn.name, 'اسم المحل') : '',
        owner: optText(shopIn.owner, 'اسم المالك'),
        phone: optText(shopIn.phone, 'هاتف المحل', 40),
        address: optText(shopIn.address, 'عنوان المحل'),
        currency: CURRENCY
      },
      counters: counters,
      seq: 1
    };
    COLLECTIONS.forEach(function (c) { state[c] = []; });
    return state;
  }

  // ------------------------------------------------------------- فحص الحالة
  function invalid(msg) { fail('INVALID_STATE', 'حالة البيانات غير سليمة: ' + msg); }

  function checkMoneyField(v, label) {
    if (!Number.isSafeInteger(v) || v < 0) invalid(label + ' يجب أن يكون مبلغا صحيحا غير سالب.');
  }
  function checkQtyField(v, label, allowZero) {
    if (typeof v !== 'number' || !Number.isFinite(v) || (allowZero ? v < 0 : v <= 0) ||
        Math.abs(v * 1000 - Math.round(v * 1000)) > 1e-6) {
      invalid(label + ' كمية غير صحيحة.');
    }
  }
  function checkDateField(v, label) {
    if (!isValidDate(v)) invalid(label + ' تاريخ غير صحيح.');
  }

  function validateState(state) {
    if (!isObject(state)) invalid('الحالة ليست كائنا.');
    // بيانات الإصدار 1 (نسخة 0.1.0) تُرحَّل في مكانها هنا دفاعيا، فلا تنكسر
    // أي نقطة دخول ولو نسيت الواجهة نداء migrateState عند التحميل.
    if (state.version === 1) { migrateState(state); return true; }
    if (state.version !== VERSION) {
      fail('UNSUPPORTED_VERSION', 'إصدار البيانات «' + state.version + '» غير مدعوم؛ الإصدار المدعوم هو ' + VERSION + '.');
    }
    if (typeof state.demo !== 'boolean') invalid('علامة البيانات التجريبية مفقودة.');
    checkDateField(state.createdDate, 'تاريخ الإنشاء');
    if (!isObject(state.shop) || state.shop.currency !== CURRENCY) invalid('بيانات المحل أو العملة غير صحيحة.');
    ['name', 'owner', 'phone', 'address'].forEach(function (k) {
      if (typeof state.shop[k] !== 'string') invalid('حقل المحل «' + k + '» يجب أن يكون نصا.');
    });
    if (!isObject(state.counters)) invalid('العدادات مفقودة.');
    COUNTERS.forEach(function (c) {
      if (!Number.isSafeInteger(state.counters[c]) || state.counters[c] < 1) invalid('العداد «' + c + '» غير صحيح.');
    });
    if (!Number.isSafeInteger(state.seq) || state.seq < 1) invalid('تسلسل الحركات غير صحيح.');
    COLLECTIONS.forEach(function (c) {
      if (!Array.isArray(state[c])) invalid('القائمة «' + c + '» مفقودة.');
      var seen = {};
      state[c].forEach(function (r) {
        if (!isObject(r) || typeof r.id !== 'string' || r.id === '') invalid('سجل بلا معرف في «' + c + '».');
        if (seen[r.id]) invalid('معرف مكرر «' + r.id + '» في «' + c + '».');
        seen[r.id] = true;
      });
    });

    state.customers.forEach(function (c) {
      if (typeof c.name !== 'string' || c.name === '') invalid('زبون بلا اسم.');
      checkMoneyField(c.openingBalance, 'الرصيد الافتتاحي لزبون');
      if (c.creditLimit !== null) checkMoneyField(c.creditLimit, 'حد ائتمان زبون');
      checkDateField(c.createdDate, 'تاريخ إنشاء زبون');
    });
    var barcodes = {};
    state.items.forEach(function (it) {
      if (typeof it.name !== 'string' || it.name === '') invalid('صنف بلا اسم.');
      checkMoneyField(it.purchasePrice, 'سعر شراء صنف');
      checkMoneyField(it.salePrice, 'سعر بيع صنف');
      checkQtyField(it.quantity, 'كمية صنف', true);
      checkQtyField(it.lowStockThreshold, 'حد نقص صنف', true);
      if (it.expiryDate !== null) checkDateField(it.expiryDate, 'تاريخ انتهاء صنف');
      if (it.barcode !== null) {
        if (typeof it.barcode !== 'string' || it.barcode === '') invalid('باركود صنف غير صحيح.');
        if (barcodes[it.barcode]) invalid('باركود مكرر «' + it.barcode + '».');
        barcodes[it.barcode] = true;
      }
    });
    state.suppliers.forEach(function (s) {
      if (typeof s.name !== 'string' || s.name === '') invalid('مورد بلا اسم.');
      checkMoneyField(s.openingBalance, 'الرصيد الافتتاحي لمورد');
      checkDateField(s.createdDate, 'تاريخ إنشاء مورد');
    });
    state.sales.forEach(function (s) {
      checkDateField(s.date, 'تاريخ بيع');
      if (s.type !== 'cash' && s.type !== 'credit') invalid('نوع بيع غير صحيح.');
      if (s.status !== 'active' && s.status !== 'cancelled') invalid('حالة بيع غير صحيحة.');
      if (s.customerId !== null && !findById(state.customers, s.customerId)) invalid('بيع يشير إلى زبون غير موجود.');
      if (s.type === 'credit' && !s.customerId) invalid('بيع آجل بلا زبون.');
      ['subtotal', 'discount', 'total', 'paid'].forEach(function (k) { checkMoneyField(s[k], 'مبلغ بيع'); });
      if (s.discount > s.subtotal || s.total !== s.subtotal - s.discount || s.paid > s.total) {
        invalid('أرقام بيع غير متسقة (المجموع/الخصم/المدفوع).');
      }
      if (!Array.isArray(s.lines) || !s.lines.length) invalid('بيع بلا أصناف.');
      s.lines.forEach(function (l) {
        if (!findById(state.items, l.itemId)) invalid('سطر بيع يشير إلى صنف غير موجود.');
        checkQtyField(l.quantity, 'كمية سطر بيع', false);
        checkQtyField(l.returnedQuantity, 'كمية مرتجعة', true);
        if (l.returnedQuantity > l.quantity) invalid('المرتجع أكبر من المباع في سطر بيع.');
        ['unitPrice', 'unitCost', 'lineTotal', 'lineCost'].forEach(function (k) { checkMoneyField(l[k], 'مبلغ سطر بيع'); });
      });
      if (s.status === 'cancelled') checkDateField(s.cancelledDate, 'تاريخ إلغاء بيع');
    });
    state.returns.forEach(function (r) {
      checkDateField(r.date, 'تاريخ مرتجع');
      if (!findById(state.sales, r.saleId)) invalid('مرتجع يشير إلى بيع غير موجود.');
      ['grossValue', 'netValue', 'debtReduction', 'cashRefund'].forEach(function (k) { checkMoneyField(r[k], 'مبلغ مرتجع'); });
      if (r.debtReduction + r.cashRefund !== r.netValue) invalid('أرقام مرتجع غير متسقة.');
      if (!Array.isArray(r.lines) || !r.lines.length) invalid('مرتجع بلا أصناف.');
    });
    state.customerPayments.forEach(function (p) {
      checkDateField(p.date, 'تاريخ قبض');
      if (!findById(state.customers, p.customerId)) invalid('قبض يشير إلى زبون غير موجود.');
      if (!Number.isSafeInteger(p.amount) || p.amount <= 0) invalid('مبلغ قبض غير صحيح.');
    });
    state.purchases.forEach(function (p) {
      checkDateField(p.date, 'تاريخ شراء');
      if (!findById(state.suppliers, p.supplierId)) invalid('شراء يشير إلى مورد غير موجود.');
      checkMoneyField(p.total, 'مجموع شراء');
      checkMoneyField(p.paid, 'مدفوع شراء');
      if (p.paid > p.total) invalid('مدفوع شراء أكبر من مجموعه.');
      if (!Array.isArray(p.lines) || !p.lines.length) invalid('شراء بلا أصناف.');
      p.lines.forEach(function (l) {
        if (!findById(state.items, l.itemId)) invalid('سطر شراء يشير إلى صنف غير موجود.');
        checkQtyField(l.quantity, 'كمية سطر شراء', false);
      });
    });
    state.supplierPayments.forEach(function (p) {
      checkDateField(p.date, 'تاريخ دفعة مورد');
      if (!findById(state.suppliers, p.supplierId)) invalid('دفعة تشير إلى مورد غير موجود.');
      if (!Number.isSafeInteger(p.amount) || p.amount <= 0) invalid('مبلغ دفعة مورد غير صحيح.');
    });
    state.expenses.forEach(function (e) {
      checkDateField(e.date, 'تاريخ مصروف');
      if (!Number.isSafeInteger(e.amount) || e.amount <= 0) invalid('مبلغ مصروف غير صحيح.');
    });
    state.adjustments.forEach(function (a) {
      checkDateField(a.date, 'تاريخ تسوية جرد');
      if (!findById(state.items, a.itemId)) invalid('تسوية تشير إلى صنف غير موجود.');
      checkQtyField(a.countedQuantity, 'كمية معدودة', true);
    });
    state.manualEntries.forEach(function (e) {
      checkDateField(e.date, 'تاريخ عملية مبلغ فقط');
      if (!Number.isSafeInteger(e.seq) || e.seq < 1) invalid('تسلسل عملية مبلغ فقط غير صحيح.');
      if (MANUAL_TYPES.indexOf(e.type) === -1) invalid('نوع عملية مبلغ فقط غير صحيح.');
      if (!Number.isSafeInteger(e.amount) || e.amount <= 0) invalid('مبلغ عملية مبلغ فقط يجب أن يكون صحيحا موجبا.');
      checkMoneyField(e.paid, 'مدفوع عملية مبلغ فقط');
      if (e.paid > e.amount) invalid('مدفوع عملية مبلغ فقط أكبر من مبلغها.');
      if (typeof e.note !== 'string') invalid('ملاحظة عملية مبلغ فقط يجب أن تكون نصا.');
      if (e.type === 'debt') {
        if (!findById(state.customers, e.customerId)) invalid('دين بمبلغ فقط يشير إلى زبون غير موجود.');
        if (e.supplierId !== null) invalid('دين بمبلغ فقط لا يكون له مورد.');
        if (e.paid !== 0) invalid('دين بمبلغ فقط مدفوعه صفر؛ القبض اللاحق سجل قبض منفصل.');
      } else if (e.type === 'cash_sale') {
        if (e.customerId !== null || e.supplierId !== null) invalid('بيع نقدي بمبلغ فقط لا يرتبط بزبون ولا مورد.');
        if (e.paid !== e.amount) invalid('بيع نقدي بمبلغ فقط يجب أن يكون مدفوعا كاملا.');
      } else {
        if (!findById(state.suppliers, e.supplierId)) invalid('شراء بمبلغ فقط يشير إلى مورد غير موجود.');
        if (e.customerId !== null) invalid('شراء بمبلغ فقط لا يكون له زبون.');
      }
    });
    var closingDates = {};
    state.closings.forEach(function (c) {
      checkDateField(c.date, 'تاريخ إغلاق يومي');
      if (closingDates[c.date]) invalid('إغلاقان لليوم نفسه.');
      closingDates[c.date] = true;
      checkMoneyField(c.countedCash, 'نقد معدود');
      if (!Number.isSafeInteger(c.expectedCash) || !Number.isSafeInteger(c.difference)) {
        invalid('أرقام إغلاق يومي غير صحيحة.');
      }
    });
    state.auditLog.forEach(function (a) { checkDateField(a.date, 'تاريخ سجل تدقيق'); });

    // ثوابت الأرصدة: لا دين زبون سالب، ولا مستحق مورد سالب.
    state.customers.forEach(function (c) {
      if (computeCustomerBalance(state, c.id) < 0) invalid('رصيد الزبون «' + c.name + '» سالب.');
    });
    state.suppliers.forEach(function (s) {
      if (computeSupplierBalance(state, s.id) < 0) invalid('مستحق المورد «' + s.name + '» سالب.');
    });
    return true;
  }

  /*
   * ترحيل بيانات الإصدار 1 (كما حفظتها نسخة 0.1.0 على الهاتف) إلى 2 في
   * مكانها دون فقد أي سجل: تُضاف manualEntries فارغة وعدادها فقط، وتبقى
   * كل القوائم والعدادات والإغلاقات والتدقيق كما هي. لا حقول إغلاق جديدة
   * في الإصدار 2 لأن النقد اليدوي يدخل حقول الصندوق نفسها (نقد المبيعات /
   * مدفوع المشتريات)، فإغلاقات الإصدار 1 صالحة كما هي. يُنفَّذ الترحيل على
   * نسخة وتُفحص كاملة قبل الكتابة، فالحالة الفاسدة تبقى كما كانت. حالة
   * إصدار 2 تُفحص وتُعاد كما هي (النداء المتكرر آمن)، وغيرهما يُرفض.
   * على الواجهة نداؤها عند تحميل الحالة المحفوظة ثم حفظ الحالة المرحَّلة.
   */
  function migrateState(state) {
    if (!isObject(state)) invalid('الحالة ليست كائنا.');
    if (state.version === VERSION) { validateState(state); return state; }
    if (state.version !== 1) {
      fail('UNSUPPORTED_VERSION', 'إصدار البيانات «' + state.version + '» غير مدعوم؛ المدعوم هو الإصدار 1 للترحيل والإصدار ' + VERSION + ' الحالي.');
    }
    var draft = clone(state);
    draft.version = VERSION;
    if (draft.manualEntries === undefined) draft.manualEntries = [];
    if (isObject(draft.counters) && draft.counters.manual === undefined) draft.counters.manual = 1;
    validateState(draft);
    Object.keys(state).forEach(function (k) { delete state[k]; });
    Object.assign(state, draft);
    return state;
  }

  // عملية ذرّية: تنفيذ على نسخة (تُرحَّل إن كانت إصدار 1) وفحصها كاملة قبل
  // التنفيذ وبعده، ولا كتابة في الأصل إلا عند النجاح الكامل؛ عملية مرفوضة
  // على حالة إصدار 1 تتركها كما كانت تماما، حتى بلا ترحيل.
  function transact(state, fn) {
    if (!isObject(state)) invalid('الحالة ليست كائنا.');
    var draft = clone(state);
    validateState(draft);
    var result = fn(draft);
    validateState(draft);
    Object.keys(state).forEach(function (k) { delete state[k]; });
    Object.assign(state, draft);
    return clone(result);
  }

  // --------------------------------------------------------------- الأرصدة
  function computeCustomerBalance(state, customerId) {
    var c = findById(state.customers, customerId);
    if (!c) return 0;
    var bal = c.openingBalance;
    state.sales.forEach(function (s) {
      if (s.customerId === customerId && s.status === 'active') bal += s.total - s.paid;
    });
    state.returns.forEach(function (r) {
      var s = findById(state.sales, r.saleId);
      if (s && s.customerId === customerId) bal -= r.debtReduction;
    });
    state.customerPayments.forEach(function (p) {
      if (p.customerId === customerId) bal -= p.amount;
    });
    state.manualEntries.forEach(function (e) {
      if (e.type === 'debt' && e.customerId === customerId) bal += e.amount - e.paid;
    });
    return bal;
  }

  function computeSupplierBalance(state, supplierId) {
    var s = findById(state.suppliers, supplierId);
    if (!s) return 0;
    var bal = s.openingBalance;
    state.purchases.forEach(function (p) {
      if (p.supplierId === supplierId) bal += p.total - p.paid;
    });
    state.supplierPayments.forEach(function (p) {
      if (p.supplierId === supplierId) bal -= p.amount;
    });
    state.manualEntries.forEach(function (e) {
      if (e.type === 'supplier_purchase' && e.supplierId === supplierId) bal += e.amount - e.paid;
    });
    return bal;
  }

  // ------------------------------------------------------------------ المحل
  function updateShop(state, patch) {
    reqObject(patch, 'بيانات المحل');
    checkPatchKeys(patch, ['name', 'owner', 'phone', 'address', 'currency'], 'المحل');
    if (patch.currency !== undefined && patch.currency !== CURRENCY) {
      fail('INVALID_INPUT', 'العملة المدعومة هي الريال اليمني (YER) فقط.');
    }
    return transact(state, function (d) {
      if (patch.name !== undefined) d.shop.name = reqText(patch.name, 'اسم المحل');
      if (patch.owner !== undefined) d.shop.owner = optText(patch.owner, 'اسم المالك');
      if (patch.phone !== undefined) d.shop.phone = optText(patch.phone, 'هاتف المحل', 40);
      if (patch.address !== undefined) d.shop.address = optText(patch.address, 'عنوان المحل');
      return d.shop;
    });
  }

  // ---------------------------------------------------------------- الزبائن
  function addCustomer(state, input) {
    reqObject(input, 'بيانات الزبون');
    return transact(state, function (d) {
      var date = reqDate(input.date, 'تاريخ إضافة الزبون');
      if (money(input.openingBalance, 'الرصيد الافتتاحي', { def: 0 }) > 0) assertOpenDate(d, date);
      var c = {
        id: nextId(d, 'customer', 'CUS'),
        seq: nextSeq(d),
        name: reqText(input.name, 'اسم الزبون'),
        phone: optText(input.phone, 'هاتف الزبون', 40),
        note: optText(input.note, 'ملاحظة الزبون'),
        openingBalance: money(input.openingBalance, 'الرصيد الافتتاحي', { def: 0 }),
        creditLimit: (input.creditLimit === undefined || input.creditLimit === null || input.creditLimit === '')
          ? null : money(input.creditLimit, 'حد الائتمان'),
        createdDate: date
      };
      d.customers.push(c);
      audit(d, date, 'customer.created', c.id,
        'إضافة زبون «' + c.name + '»' + (c.openingBalance ? ' برصيد افتتاحي ' + c.openingBalance + ' ريال' : ''),
        c.openingBalance || null);
      return c;
    });
  }

  function updateCustomer(state, id, patch) {
    reqObject(patch, 'تعديل الزبون');
    checkPatchKeys(patch, ['name', 'phone', 'note', 'openingBalance', 'creditLimit', 'date'], 'الزبون');
    return transact(state, function (d) {
      var c = mustFind(d.customers, id, 'الزبون');
      var date = reqDate(patch.date, 'تاريخ التعديل');
      if (patch.name !== undefined) c.name = reqText(patch.name, 'اسم الزبون');
      if (patch.phone !== undefined) c.phone = optText(patch.phone, 'هاتف الزبون', 40);
      if (patch.note !== undefined) c.note = optText(patch.note, 'ملاحظة الزبون');
      if (patch.creditLimit !== undefined) {
        c.creditLimit = (patch.creditLimit === null || patch.creditLimit === '')
          ? null : money(patch.creditLimit, 'حد الائتمان');
      }
      if (patch.openingBalance !== undefined) {
        assertOpenDate(d, date);
        c.openingBalance = money(patch.openingBalance, 'الرصيد الافتتاحي');
        if (computeCustomerBalance(d, c.id) < 0) {
          fail('INVALID_AMOUNT', 'هذا الرصيد الافتتاحي يجعل دين الزبون سالبا بعد حركاته المسجلة، فلم يُحفظ شيء.');
        }
        audit(d, date, 'customer.openingBalance', c.id,
          'تعديل الرصيد الافتتاحي للزبون «' + c.name + '» إلى ' + c.openingBalance + ' ريال', c.openingBalance);
      }
      return c;
    });
  }

  function getCustomer(state, id) {
    validateState(state);
    var c = clone(mustFind(state.customers, id, 'الزبون'));
    c.balance = computeCustomerBalance(state, id);
    return c;
  }

  function listCustomers(state) {
    validateState(state);
    return state.customers.map(function (c) {
      var out = clone(c);
      out.balance = computeCustomerBalance(state, c.id);
      return out;
    }).sort(function (a, b) { return b.balance - a.balance || a.name.localeCompare(b.name, 'ar'); });
  }

  function customerBalance(state, id) {
    validateState(state);
    mustFind(state.customers, id, 'الزبون');
    return computeCustomerBalance(state, id);
  }

  function customerStatementEntries(state, customerId) {
    var c = mustFind(state.customers, customerId, 'الزبون');
    var entries = [];
    if (c.openingBalance > 0) {
      entries.push({ date: c.createdDate, seq: c.seq, type: 'opening', refId: c.id,
        description: 'رصيد افتتاحي', increase: c.openingBalance, decrease: 0 });
    }
    state.sales.forEach(function (s) {
      if (s.customerId !== customerId) return;
      entries.push({ date: s.date, seq: s.seq, type: 'sale', refId: s.id,
        description: (s.type === 'credit' ? 'بيع أصناف آجل' : 'بيع أصناف نقدي') +
          (s.discount ? ' (بعد خصم ' + s.discount + ' ريال)' : ''),
        increase: s.total, decrease: s.paid });
      if (s.status === 'cancelled') {
        entries.push({ date: s.cancelledDate, seq: s.cancelSeq || s.seq, type: 'sale.cancelled', refId: s.id,
          description: 'إلغاء بيع أصناف' + (s.cancellationCashRefund
            ? ' وإرجاع ' + s.cancellationCashRefund + ' ريال نقدا' : ''),
          increase: 0, decrease: s.total - s.paid });
      }
    });
    state.returns.forEach(function (r) {
      var s = findById(state.sales, r.saleId);
      if (!s || s.customerId !== customerId) return;
      entries.push({ date: r.date, seq: r.seq, type: 'return', refId: r.id,
        description: 'مرتجع أصناف' + (r.cashRefund
          ? ' (منه ' + r.cashRefund + ' ريال نقدا)' : ''),
        increase: 0, decrease: r.debtReduction });
    });
    state.customerPayments.forEach(function (p) {
      if (p.customerId !== customerId) return;
      entries.push({ date: p.date, seq: p.seq, type: 'payment', refId: p.id,
        description: 'قبض نقدي' + (p.note ? ' — ' + p.note : ''), increase: 0, decrease: p.amount });
    });
    state.manualEntries.forEach(function (e) {
      if (e.type !== 'debt' || e.customerId !== customerId) return;
      entries.push({ date: e.date, seq: e.seq, type: 'manual_debt', refId: e.id,
        description: 'دين بمبلغ فقط' + (e.note ? ' — ' + e.note : ''),
        increase: e.amount, decrease: e.paid });
    });
    entries.sort(byDateSeq);
    var bal = 0;
    entries.forEach(function (e) { bal += e.increase - e.decrease; e.balanceAfter = bal; });
    return entries;
  }

  function customerStatement(state, id) {
    validateState(state);
    var entries = customerStatementEntries(state, id);
    return { customer: getCustomer(state, id), entries: entries, balance: computeCustomerBalance(state, id) };
  }

  function recordCustomerPayment(state, input) {
    reqObject(input, 'بيانات القبض');
    return transact(state, function (d) {
      var c = mustFind(d.customers, input.customerId, 'الزبون');
      var date = reqDate(input.date, 'تاريخ القبض');
      assertOpenDate(d, date);
      var amount = money(input.amount, 'مبلغ القبض', { min: 1 });
      var bal = computeCustomerBalance(d, c.id);
      if (bal <= 0) fail('NO_DEBT', 'لا دين على الزبون «' + c.name + '» حتى يُقبض منه.');
      if (amount > bal) {
        fail('PAYMENT_EXCEEDS_DEBT', 'مبلغ القبض ' + amount + ' ريال أكبر من دين الزبون «' + c.name + '» وهو ' + bal + ' ريال، فلم يُسجل شيء.');
      }
      var p = { id: nextId(d, 'payment', 'PAY'), seq: nextSeq(d), customerId: c.id,
        date: date, amount: amount, note: optText(input.note, 'ملاحظة القبض') };
      d.customerPayments.push(p);
      audit(d, date, 'customer.payment', p.id, 'قبض ' + amount + ' ريال من الزبون «' + c.name + '»', amount);
      return p;
    });
  }

  function reminderText(state, id, opts) {
    validateState(state);
    opts = opts || {};
    var c = mustFind(state.customers, id, 'الزبون');
    var bal = computeCustomerBalance(state, id);
    if (bal <= 0) fail('NO_DEBT', 'لا دين على الزبون «' + c.name + '» حتى يُرسل له تذكير.');
    var date = reqDate(opts.date, 'تاريخ التذكير');
    var shop = state.shop.name || 'المحل';
    return 'السلام عليكم أخي ' + c.name + '،\n' +
      'تذكير ودي من ' + shop + ': المتبقي عليكم حتى تاريخ ' + date + ' هو ' + bal + ' ريال يمني.\n' +
      'نرجو السداد عند الاستطاعة، وشكرا لتعاملكم معنا.';
  }

  // ---------------------------------------------------------------- الأصناف
  function cleanBarcode(value) {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string') fail('INVALID_INPUT', 'الباركود يجب أن يكون نصا.');
    var v = value.trim();
    if (v === '') return null;
    if (v.length > 80) fail('INVALID_INPUT', 'الباركود طويل جدا.');
    return v;
  }

  function assertBarcodeFree(state, barcode, exceptId) {
    if (!barcode) return;
    var clash = state.items.find(function (it) { return it.barcode === barcode && it.id !== exceptId; });
    if (clash) fail('DUPLICATE_BARCODE', 'الباركود «' + barcode + '» مستخدم للصنف «' + clash.name + '».');
  }

  function addItem(state, input) {
    reqObject(input, 'بيانات الصنف');
    return transact(state, function (d) {
      var date = reqDate(input.date, 'تاريخ إضافة الصنف');
      if (quantity(input.quantity, 'الكمية الافتتاحية', { def: 0, allowZero: true }) > 0) assertOpenDate(d, date);
      var barcode = cleanBarcode(input.barcode);
      assertBarcodeFree(d, barcode, null);
      var it = {
        id: nextId(d, 'item', 'ITM'),
        seq: nextSeq(d),
        name: reqText(input.name, 'اسم الصنف'),
        unit: input.unit ? reqText(input.unit, 'وحدة الصنف', 40) : 'حبة',
        barcode: barcode,
        purchasePrice: money(input.purchasePrice, 'سعر الشراء', { def: 0 }),
        salePrice: money(input.salePrice, 'سعر البيع', { def: 0 }),
        quantity: quantity(input.quantity, 'الكمية الافتتاحية', { def: 0, allowZero: true }),
        lowStockThreshold: quantity(input.lowStockThreshold, 'حد النقص', { def: 0, allowZero: true }),
        expiryDate: optDate(input.expiryDate, 'تاريخ الانتهاء'),
        note: optText(input.note, 'ملاحظة الصنف'),
        createdDate: date
      };
      d.items.push(it);
      audit(d, date, 'item.created', it.id,
        'إضافة صنف «' + it.name + '» بكمية افتتاحية ' + it.quantity + ' ' + it.unit, null);
      return it;
    });
  }

  function updateItem(state, id, patch) {
    reqObject(patch, 'تعديل الصنف');
    if ('quantity' in patch) {
      fail('INVALID_INPUT', 'كمية المخزون لا تُعدَّل مباشرة؛ استخدم تسوية الجرد الموثقة (adjustStock).');
    }
    checkPatchKeys(patch, ['name', 'unit', 'barcode', 'purchasePrice', 'salePrice',
      'lowStockThreshold', 'expiryDate', 'note', 'date'], 'الصنف');
    return transact(state, function (d) {
      var it = mustFind(d.items, id, 'الصنف');
      var date = reqDate(patch.date, 'تاريخ التعديل');
      var oldPurchase = it.purchasePrice, oldSale = it.salePrice;
      if (patch.name !== undefined) it.name = reqText(patch.name, 'اسم الصنف');
      if (patch.unit !== undefined) it.unit = reqText(patch.unit, 'وحدة الصنف', 40);
      if (patch.barcode !== undefined) {
        it.barcode = cleanBarcode(patch.barcode);
        assertBarcodeFree(d, it.barcode, it.id);
      }
      if (patch.purchasePrice !== undefined) it.purchasePrice = money(patch.purchasePrice, 'سعر الشراء');
      if (patch.salePrice !== undefined) it.salePrice = money(patch.salePrice, 'سعر البيع');
      if (patch.lowStockThreshold !== undefined) {
        it.lowStockThreshold = quantity(patch.lowStockThreshold, 'حد النقص', { allowZero: true });
      }
      if (patch.expiryDate !== undefined) it.expiryDate = optDate(patch.expiryDate, 'تاريخ الانتهاء');
      if (patch.note !== undefined) it.note = optText(patch.note, 'ملاحظة الصنف');
      if (it.purchasePrice !== oldPurchase || it.salePrice !== oldSale) {
        audit(d, date, 'item.prices', it.id,
          'تغيير أسعار «' + it.name + '»: الشراء ' + oldPurchase + ' ← ' + it.purchasePrice +
          '، البيع ' + oldSale + ' ← ' + it.salePrice + ' ريال', null);
      }
      return it;
    });
  }

  function getItem(state, id) {
    validateState(state);
    return clone(mustFind(state.items, id, 'الصنف'));
  }

  function listItems(state) {
    validateState(state);
    return clone(state.items).sort(function (a, b) { return a.name.localeCompare(b.name, 'ar'); });
  }

  function searchItems(state, query) {
    validateState(state);
    var q = (query === undefined || query === null) ? '' : String(query).trim();
    if (q === '') return listItems(state);
    var nq = normalizeArabic(q);
    var exact = state.items.filter(function (it) { return it.barcode === q; });
    if (exact.length) return clone(exact);
    return clone(state.items.filter(function (it) {
      return normalizeArabic(it.name).indexOf(nq) !== -1 ||
        (it.barcode && it.barcode.indexOf(q) !== -1);
    })).sort(function (a, b) { return a.name.localeCompare(b.name, 'ar'); });
  }

  function adjustStock(state, input) {
    reqObject(input, 'بيانات تسوية الجرد');
    return transact(state, function (d) {
      var it = mustFind(d.items, input.itemId, 'الصنف');
      var date = reqDate(input.date, 'تاريخ الجرد');
      assertOpenDate(d, date);
      var counted = quantity(input.countedQuantity, 'الكمية المعدودة', { allowZero: true });
      var reason = reqText(input.reason, 'سبب تسوية الجرد');
      var adj = {
        id: nextId(d, 'adjustment', 'ADJ'), seq: nextSeq(d), itemId: it.id, date: date,
        quantityBefore: it.quantity, countedQuantity: counted,
        delta: round3(counted - it.quantity), reason: reason
      };
      it.quantity = counted;
      d.adjustments.push(adj);
      audit(d, date, 'stock.adjusted', adj.id,
        'تسوية جرد «' + it.name + '»: من ' + adj.quantityBefore + ' إلى ' + counted + ' ' + it.unit + ' — ' + reason, null);
      return adj;
    });
  }

  function lowStockItems(state) {
    validateState(state);
    return clone(state.items.filter(function (it) { return it.quantity <= it.lowStockThreshold; }))
      .sort(function (a, b) { return a.quantity - b.quantity || a.name.localeCompare(b.name, 'ar'); });
  }

  function expiringItems(state, opts) {
    validateState(state);
    opts = opts || {};
    var date = reqDate(opts.date, 'تاريخ الفحص');
    var within = (opts.withinDays === undefined) ? 30 : opts.withinDays;
    if (!Number.isSafeInteger(within) || within < 0) fail('INVALID_INPUT', 'عدد أيام قرب الانتهاء يجب أن يكون صحيحا غير سالب.');
    return state.items
      .filter(function (it) { return it.expiryDate && daysBetween(date, it.expiryDate) <= within; })
      .map(function (it) {
        var out = clone(it);
        out.daysLeft = daysBetween(date, it.expiryDate);
        out.expired = out.daysLeft < 0;
        return out;
      })
      .sort(function (a, b) { return a.daysLeft - b.daysLeft; });
  }

  // ------------------------------------------------------- أسطر بيع/شراء/مرتجع
  function reqLines(input, label) {
    if (!Array.isArray(input.lines) || !input.lines.length) {
      fail('INVALID_INPUT', label + ' يجب أن يحتوي صنفا واحدا على الأقل.');
    }
    var seen = {};
    input.lines.forEach(function (l) {
      if (!isObject(l)) fail('INVALID_INPUT', 'سطر في ' + label + ' غير صحيح.');
      if (seen[l.itemId]) {
        fail('DUPLICATE_LINE', 'الصنف نفسه مكرر في أكثر من سطر؛ ادمج كميته في سطر واحد.');
      }
      seen[l.itemId] = true;
    });
    return input.lines;
  }

  // ------------------------------------------------------------------ البيع
  function createSale(state, input) {
    reqObject(input, 'بيانات البيع');
    return transact(state, function (d) {
      var date = reqDate(input.date, 'تاريخ البيع');
      assertOpenDate(d, date);
      var type = input.type;
      if (type !== 'cash' && type !== 'credit') fail('INVALID_INPUT', 'نوع البيع يجب أن يكون نقديا (cash) أو آجلا (credit).');
      var customer = null;
      if (input.customerId) customer = mustFind(d.customers, input.customerId, 'الزبون');
      if (type === 'credit' && !customer) fail('INVALID_INPUT', 'البيع الآجل يحتاج زبونا.');

      var lines = reqLines(input, 'البيع').map(function (l) {
        var it = mustFind(d.items, l.itemId, 'الصنف');
        var qty = quantity(l.quantity, 'كمية «' + it.name + '»');
        var unitPrice = (l.unitPrice === undefined || l.unitPrice === null)
          ? it.salePrice : money(l.unitPrice, 'سعر بيع «' + it.name + '»');
        if (qty > it.quantity) {
          fail('INSUFFICIENT_STOCK', 'المخزون من «' + it.name + '» هو ' + it.quantity + ' ' + it.unit +
            '، والمطلوب ' + qty + '، فلم يُسجل البيع.');
        }
        return {
          itemId: it.id, name: it.name, unit: it.unit, quantity: qty,
          unitPrice: unitPrice, unitCost: it.purchasePrice,
          lineTotal: Math.round(qty * unitPrice),
          lineCost: Math.round(qty * it.purchasePrice),
          returnedQuantity: 0, returnedGross: 0, returnedCost: 0
        };
      });

      var subtotal = lines.reduce(function (s, l) { return s + l.lineTotal; }, 0);
      var discount = money(input.discount, 'الخصم', { def: 0 });
      if (discount > subtotal) fail('INVALID_AMOUNT', 'الخصم أكبر من مجموع البيع قبل الخصم.');
      var total = subtotal - discount;

      var paid;
      if (type === 'cash') {
        paid = money(input.paid, 'المدفوع', { def: total });
        if (paid !== total) {
          fail('INVALID_AMOUNT', 'البيع النقدي يُدفع كاملا (' + total + ' ريال)؛ إن بقي منه شيء فهو بيع آجل لزبون.');
        }
      } else {
        paid = money(input.paid, 'المدفوع مقدما', { def: 0 });
        if (paid > total) fail('INVALID_AMOUNT', 'المدفوع أكبر من مجموع البيع.');
        var due = total - paid;
        if (customer.creditLimit !== null && computeCustomerBalance(d, customer.id) + due > customer.creditLimit) {
          fail('CREDIT_LIMIT_EXCEEDED', 'هذا البيع يتجاوز حد ائتمان الزبون «' + customer.name + '» وهو ' +
            customer.creditLimit + ' ريال (دينه الحالي ' + computeCustomerBalance(d, customer.id) +
            ' ريال، وسيضيف البيع ' + due + ' ريال)، فلم يُسجل شيء.');
        }
      }

      lines.forEach(function (l) {
        var it = findById(d.items, l.itemId);
        it.quantity = round3(it.quantity - l.quantity);
      });
      var sale = {
        id: nextId(d, 'sale', 'SALE'), seq: nextSeq(d), date: date, type: type,
        customerId: customer ? customer.id : null,
        lines: lines, subtotal: subtotal, discount: discount, total: total, paid: paid,
        returnsGrossTotal: 0, returnsNetTotal: 0,
        status: 'active', cancelledDate: null, cancelReason: '', cancellationCashRefund: 0, cancelSeq: null,
        note: optText(input.note, 'ملاحظة البيع')
      };
      d.sales.push(sale);
      audit(d, date, 'sale.created', sale.id,
        (type === 'credit' ? 'بيع أصناف آجل' : 'بيع أصناف نقدي') + ' بمبلغ ' + total + ' ريال' +
        (customer ? ' للزبون «' + customer.name + '»' : '') +
        (discount ? ' (خصم ' + discount + ')' : '') + '، المدفوع ' + paid + ' ريال', total);
      return sale;
    });
  }

  function getSale(state, id) {
    validateState(state);
    return clone(mustFind(state.sales, id, 'البيع'));
  }

  function listSales(state, opts) {
    validateState(state);
    opts = opts || {};
    var from = optDate(opts.from, 'تاريخ البداية');
    var to = optDate(opts.to, 'تاريخ النهاية');
    return clone(state.sales.filter(function (s) {
      return (!from || s.date >= from) && (!to || s.date <= to) &&
        (!opts.customerId || s.customerId === opts.customerId) &&
        (!opts.status || s.status === opts.status);
    })).sort(byDateSeqDesc);
  }

  /*
   * منطق المرتجع (بسيط ومتسق وموثق):
   *  - المرتجع من بيع محدد نشط، وبكميات لا تتجاوز المتبقي غير المرتجع.
   *  - قيمة السطر قبل الخصم = الكمية × سعر البيع وقت البيع (مقربة لريال)،
   *    وآخر مرتجع يكمل السطر يأخذ الباقي بالضبط فلا تضيع ريالات التقريب.
   *  - القيمة الصافية تراعي خصم البيع تناسبيا: الصافي التراكمي =
   *    تقريب(المرتجع التراكمي قبل الخصم × مجموع البيع بعد الخصم ÷ قبل الخصم)،
   *    وإرجاع البيع كاملا يعيد مجموعه بعد الخصم بالضبط.
   *  - الصافي يُخصم أولا من دين الزبون الحالي كله (إن كان للبيع زبون)،
   *    وما زاد يُرد نقدا. بيع نقدي بلا زبون: كله نقد. هكذا لا يصير الدين
   *    سالبا أبدا ولو كان الزبون قد سدد دينه قبل الإرجاع.
   *  - المخزون يعود، والتكلفة بتكلفة وقت البيع.
   */
  function createReturn(state, input) {
    reqObject(input, 'بيانات المرتجع');
    return transact(state, function (d) {
      var sale = mustFind(d.sales, input.saleId, 'البيع');
      if (sale.status === 'cancelled') fail('SALE_CANCELLED', 'هذا البيع ملغي، فلا مرتجع منه.');
      var date = reqDate(input.date, 'تاريخ المرتجع');
      assertOpenDate(d, date);
      if (date < sale.date) fail('INVALID_DATE', 'تاريخ المرتجع لا يمكن أن يسبق تاريخ البيع.');

      var lines = reqLines(input, 'المرتجع').map(function (l) {
        var sl = sale.lines.find(function (x) { return x.itemId === l.itemId; });
        if (!sl) fail('INVALID_INPUT', 'صنف في المرتجع ليس من أصناف هذا البيع.');
        var qty = quantity(l.quantity, 'كمية مرتجع «' + sl.name + '»');
        var remaining = round3(sl.quantity - sl.returnedQuantity);
        if (qty > remaining) {
          fail('RETURN_EXCEEDS_SALE', 'المتبقي القابل للإرجاع من «' + sl.name + '» هو ' + remaining +
            ' ' + sl.unit + '، والمطلوب إرجاعه ' + qty + '، فلم يُسجل شيء.');
        }
        var completes = round3(sl.returnedQuantity + qty) === sl.quantity;
        return {
          saleLine: sl,
          line: {
            itemId: sl.itemId, name: sl.name, unit: sl.unit, quantity: qty,
            unitPrice: sl.unitPrice, unitCost: sl.unitCost,
            lineTotal: completes ? sl.lineTotal - sl.returnedGross : Math.round(qty * sl.unitPrice),
            lineCost: completes ? sl.lineCost - sl.returnedCost : Math.round(qty * sl.unitCost)
          }
        };
      });

      var gross = lines.reduce(function (s, x) { return s + x.line.lineTotal; }, 0);
      var cumGross = sale.returnsGrossTotal + gross;
      var cumNet = sale.subtotal === 0 ? 0
        : (cumGross === sale.subtotal ? sale.total : Math.round(cumGross * sale.total / sale.subtotal));
      var net = cumNet - sale.returnsNetTotal;

      var debtReduction = 0;
      if (sale.customerId) debtReduction = Math.min(net, computeCustomerBalance(d, sale.customerId));
      var cashRefund = net - debtReduction;

      lines.forEach(function (x) {
        x.saleLine.returnedQuantity = round3(x.saleLine.returnedQuantity + x.line.quantity);
        x.saleLine.returnedGross += x.line.lineTotal;
        x.saleLine.returnedCost += x.line.lineCost;
        var it = findById(d.items, x.line.itemId);
        it.quantity = round3(it.quantity + x.line.quantity);
      });
      sale.returnsGrossTotal = cumGross;
      sale.returnsNetTotal = cumNet;

      var ret = {
        id: nextId(d, 'return', 'RET'), seq: nextSeq(d), saleId: sale.id, date: date,
        lines: lines.map(function (x) { return x.line; }),
        grossValue: gross, netValue: net, debtReduction: debtReduction, cashRefund: cashRefund,
        note: optText(input.note, 'ملاحظة المرتجع')
      };
      d.returns.push(ret);
      audit(d, date, 'sale.returned', ret.id,
        'مرتجع أصناف بصافي ' + net + ' ريال' +
        (debtReduction ? '، خُصم من الدين ' + debtReduction : '') +
        (cashRefund ? '، رُد نقدا ' + cashRefund : ''), net);
      return ret;
    });
  }

  /*
   * منطق إلغاء البيع:
   *  - لتصحيح بيع سُجل خطأ، لا لمرتجع حقيقي. يعيد كل المخزون، ويرد المدفوع
   *    نقدا في تاريخ الإلغاء، ويحذف دين البيع.
   *  - ممنوع إن كان للبيع مرتجع، وممنوع إن كان دين الزبون الحالي أقل من
   *    دين هذا البيع (أي سُدد منه شيء) لأن الإلغاء عندها يفسد الرصيد؛
   *    الطريق الصحيح عندها هو مرتجع الأصناف.
   *  - البيع الملغي يبقى في السجل موسوما، ويخرج من مبيعات التقارير،
   *    لكن نقده الداخل والخارج يبقيان في الصندوق بتاريخيهما الحقيقيين.
   */
  function cancelSale(state, id, opts) {
    opts = opts || {};
    reqObject(opts, 'بيانات إلغاء البيع');
    return transact(state, function (d) {
      var sale = mustFind(d.sales, id, 'البيع');
      if (sale.status === 'cancelled') fail('SALE_CANCELLED', 'هذا البيع ملغي من قبل.');
      var date = reqDate(opts.date, 'تاريخ الإلغاء');
      assertOpenDate(d, date);
      if (date < sale.date) fail('INVALID_DATE', 'تاريخ الإلغاء لا يمكن أن يسبق تاريخ البيع.');
      var reason = reqText(opts.reason, 'سبب إلغاء البيع');
      if (d.returns.some(function (r) { return r.saleId === sale.id; })) {
        fail('SALE_HAS_RETURNS', 'لهذا البيع مرتجع مسجل، فلا يُلغى؛ أكمل التصحيح بمرتجع باقي الأصناف.');
      }
      var due = sale.total - sale.paid;
      if (sale.customerId && due > 0 && computeCustomerBalance(d, sale.customerId) < due) {
        fail('CANCEL_WOULD_BREAK_BALANCE', 'سُدد شيء من دين هذا البيع، فإلغاؤه يفسد رصيد الزبون. استخدم مرتجع الأصناف بدلا من الإلغاء.');
      }
      sale.lines.forEach(function (l) {
        var it = findById(d.items, l.itemId);
        it.quantity = round3(it.quantity + l.quantity);
      });
      sale.status = 'cancelled';
      sale.cancelledDate = date;
      sale.cancelReason = reason;
      sale.cancellationCashRefund = sale.paid;
      sale.cancelSeq = nextSeq(d);
      audit(d, date, 'sale.cancelled', sale.id,
        'إلغاء بيع أصناف (' + sale.total + ' ريال) وإعادة مخزونه' +
        (sale.paid ? ' ورد ' + sale.paid + ' ريال نقدا' : '') + ' — ' + reason, sale.total);
      return sale;
    });
  }

  // ---------------------------------------------------------------- الموردون
  function addSupplier(state, input) {
    reqObject(input, 'بيانات المورد');
    return transact(state, function (d) {
      var date = reqDate(input.date, 'تاريخ إضافة المورد');
      if (money(input.openingBalance, 'الرصيد الافتتاحي للمورد', { def: 0 }) > 0) assertOpenDate(d, date);
      var s = {
        id: nextId(d, 'supplier', 'SUP'), seq: nextSeq(d),
        name: reqText(input.name, 'اسم المورد'),
        phone: optText(input.phone, 'هاتف المورد', 40),
        note: optText(input.note, 'ملاحظة المورد'),
        openingBalance: money(input.openingBalance, 'الرصيد الافتتاحي للمورد', { def: 0 }),
        createdDate: date
      };
      d.suppliers.push(s);
      audit(d, date, 'supplier.created', s.id,
        'إضافة مورد «' + s.name + '»' + (s.openingBalance ? ' بمستحق افتتاحي ' + s.openingBalance + ' ريال' : ''),
        s.openingBalance || null);
      return s;
    });
  }

  function updateSupplier(state, id, patch) {
    reqObject(patch, 'تعديل المورد');
    checkPatchKeys(patch, ['name', 'phone', 'note', 'openingBalance', 'date'], 'المورد');
    return transact(state, function (d) {
      var s = mustFind(d.suppliers, id, 'المورد');
      var date = reqDate(patch.date, 'تاريخ التعديل');
      if (patch.name !== undefined) s.name = reqText(patch.name, 'اسم المورد');
      if (patch.phone !== undefined) s.phone = optText(patch.phone, 'هاتف المورد', 40);
      if (patch.note !== undefined) s.note = optText(patch.note, 'ملاحظة المورد');
      if (patch.openingBalance !== undefined) {
        assertOpenDate(d, date);
        s.openingBalance = money(patch.openingBalance, 'الرصيد الافتتاحي للمورد');
        if (computeSupplierBalance(d, s.id) < 0) {
          fail('INVALID_AMOUNT', 'هذا الرصيد الافتتاحي يجعل مستحق المورد سالبا بعد حركاته المسجلة، فلم يُحفظ شيء.');
        }
        audit(d, date, 'supplier.openingBalance', s.id,
          'تعديل المستحق الافتتاحي للمورد «' + s.name + '» إلى ' + s.openingBalance + ' ريال', s.openingBalance);
      }
      return s;
    });
  }

  function getSupplier(state, id) {
    validateState(state);
    var s = clone(mustFind(state.suppliers, id, 'المورد'));
    s.balance = computeSupplierBalance(state, id);
    return s;
  }

  function listSuppliers(state) {
    validateState(state);
    return state.suppliers.map(function (s) {
      var out = clone(s);
      out.balance = computeSupplierBalance(state, s.id);
      return out;
    }).sort(function (a, b) { return b.balance - a.balance || a.name.localeCompare(b.name, 'ar'); });
  }

  function supplierBalance(state, id) {
    validateState(state);
    mustFind(state.suppliers, id, 'المورد');
    return computeSupplierBalance(state, id);
  }

  function supplierStatementEntries(state, supplierId) {
    var s = mustFind(state.suppliers, supplierId, 'المورد');
    var entries = [];
    if (s.openingBalance > 0) {
      entries.push({ date: s.createdDate, seq: s.seq, type: 'opening', refId: s.id,
        description: 'مستحق افتتاحي', increase: s.openingBalance, decrease: 0 });
    }
    state.purchases.forEach(function (p) {
      if (p.supplierId !== supplierId) return;
      entries.push({ date: p.date, seq: p.seq, type: 'purchase', refId: p.id,
        description: 'مشتريات أصناف' + (p.note ? ' — ' + p.note : ''), increase: p.total, decrease: p.paid });
    });
    state.supplierPayments.forEach(function (p) {
      if (p.supplierId !== supplierId) return;
      entries.push({ date: p.date, seq: p.seq, type: 'payment', refId: p.id,
        description: 'دفعة نقدية' + (p.note ? ' — ' + p.note : ''), increase: 0, decrease: p.amount });
    });
    state.manualEntries.forEach(function (e) {
      if (e.type !== 'supplier_purchase' || e.supplierId !== supplierId) return;
      entries.push({ date: e.date, seq: e.seq, type: 'manual_purchase', refId: e.id,
        description: 'مشتريات بمبلغ فقط' + (e.note ? ' — ' + e.note : ''),
        increase: e.amount, decrease: e.paid });
    });
    entries.sort(byDateSeq);
    var bal = 0;
    entries.forEach(function (e) { bal += e.increase - e.decrease; e.balanceAfter = bal; });
    return entries;
  }

  function supplierStatement(state, id) {
    validateState(state);
    return { supplier: getSupplier(state, id), entries: supplierStatementEntries(state, id),
      balance: computeSupplierBalance(state, id) };
  }

  function createPurchase(state, input) {
    reqObject(input, 'بيانات الشراء');
    return transact(state, function (d) {
      var supplier = mustFind(d.suppliers, input.supplierId, 'المورد');
      var date = reqDate(input.date, 'تاريخ الشراء');
      assertOpenDate(d, date);
      var prepared = reqLines(input, 'الشراء').map(function (l) {
        var it = mustFind(d.items, l.itemId, 'الصنف');
        var qty = quantity(l.quantity, 'كمية «' + it.name + '»');
        var unitCost = (l.unitCost === undefined || l.unitCost === null)
          ? it.purchasePrice : money(l.unitCost, 'سعر شراء «' + it.name + '»');
        var salePrice = (l.salePrice === undefined || l.salePrice === null)
          ? null : money(l.salePrice, 'سعر بيع «' + it.name + '»');
        return { item: it, salePrice: salePrice, line: {
          itemId: it.id, name: it.name, unit: it.unit, quantity: qty,
          unitCost: unitCost, lineTotal: Math.round(qty * unitCost)
        } };
      });
      var total = prepared.reduce(function (s, x) { return s + x.line.lineTotal; }, 0);
      var paid = money(input.paid, 'المدفوع للمورد', { def: 0 });
      if (paid > total) fail('INVALID_AMOUNT', 'المدفوع للمورد أكبر من مجموع الشراء.');

      prepared.forEach(function (x) {
        x.item.quantity = round3(x.item.quantity + x.line.quantity);
        x.item.purchasePrice = x.line.unitCost; // آخر سعر شراء هو تكلفة البيع القادم
        if (x.salePrice !== null) x.item.salePrice = x.salePrice;
      });
      var purchase = {
        id: nextId(d, 'purchase', 'PUR'), seq: nextSeq(d), date: date, supplierId: supplier.id,
        lines: prepared.map(function (x) { return x.line; }),
        total: total, paid: paid, note: optText(input.note, 'ملاحظة الشراء')
      };
      d.purchases.push(purchase);
      audit(d, date, 'purchase.created', purchase.id,
        'مشتريات أصناف من المورد «' + supplier.name + '» بمبلغ ' + total +
        ' ريال، المدفوع ' + paid + ' ريال', total);
      return purchase;
    });
  }

  function listPurchases(state, opts) {
    validateState(state);
    opts = opts || {};
    var from = optDate(opts.from, 'تاريخ البداية');
    var to = optDate(opts.to, 'تاريخ النهاية');
    return clone(state.purchases.filter(function (p) {
      return (!from || p.date >= from) && (!to || p.date <= to) &&
        (!opts.supplierId || p.supplierId === opts.supplierId);
    })).sort(byDateSeqDesc);
  }

  function recordSupplierPayment(state, input) {
    reqObject(input, 'بيانات دفعة المورد');
    return transact(state, function (d) {
      var s = mustFind(d.suppliers, input.supplierId, 'المورد');
      var date = reqDate(input.date, 'تاريخ الدفعة');
      assertOpenDate(d, date);
      var amount = money(input.amount, 'مبلغ الدفعة', { min: 1 });
      var bal = computeSupplierBalance(d, s.id);
      if (bal <= 0) fail('NO_DEBT', 'لا مستحق للمورد «' + s.name + '» حتى يُدفع له.');
      if (amount > bal) {
        fail('PAYMENT_EXCEEDS_DEBT', 'مبلغ الدفعة ' + amount + ' ريال أكبر من مستحق المورد «' + s.name +
          '» وهو ' + bal + ' ريال، فلم يُسجل شيء.');
      }
      var p = { id: nextId(d, 'supplierPayment', 'SPAY'), seq: nextSeq(d), supplierId: s.id,
        date: date, amount: amount, note: optText(input.note, 'ملاحظة الدفعة') };
      d.supplierPayments.push(p);
      audit(d, date, 'supplier.payment', p.id, 'دفع ' + amount + ' ريال للمورد «' + s.name + '»', amount);
      return p;
    });
  }

  // --------------------------------------------------------------- المصروفات
  function addExpense(state, input) {
    reqObject(input, 'بيانات المصروف');
    return transact(state, function (d) {
      var date = reqDate(input.date, 'تاريخ المصروف');
      assertOpenDate(d, date);
      var e = {
        id: nextId(d, 'expense', 'EXP'), seq: nextSeq(d), date: date,
        category: reqText(input.category, 'بند المصروف', 80),
        amount: money(input.amount, 'مبلغ المصروف', { min: 1 }),
        note: optText(input.note, 'ملاحظة المصروف')
      };
      d.expenses.push(e);
      audit(d, date, 'expense.created', e.id, 'مصروف «' + e.category + '» بمبلغ ' + e.amount + ' ريال', e.amount);
      return e;
    });
  }

  function listExpenses(state, opts) {
    validateState(state);
    opts = opts || {};
    var from = optDate(opts.from, 'تاريخ البداية');
    var to = optDate(opts.to, 'تاريخ النهاية');
    return clone(state.expenses.filter(function (e) {
      return (!from || e.date >= from) && (!to || e.date <= to);
    })).sort(byDateSeqDesc);
  }


  // ------------------------------------------------- عمليات مبلغ فقط (يدوية)
  /*
   * البقالة اليدوية لا تسجل أصناف كل بيع: دين باسم الزبون ومبلغه، وبيع نقدي
   * بمبلغه، وشراء من مورد بمبلغه والمدفوع منه. السجل واحد في manualEntries:
   * {id, seq, date, type, customerId|null, supplierId|null, amount, paid, note}
   * والمعرف داخلي فقط لا يظهر في الكشوف ولا في وصف التدقيق.
   *  - debt: paid=0 دائما، ويزيد دين الزبون؛ القبض اللاحق recordCustomerPayment.
   *  - cash_sale: paid=amount، ويدخل الصندوق في تاريخه.
   *  - supplier_purchase: paid بين 0 وamount يخرج من الصندوق، والمتبقي
   *    مستحق للمورد؛ الدفع اللاحق recordSupplierPayment.
   * لا أصناف ولا مخزون ولا تكلفة معروفة، فلا تدخل هذه العمليات الربح
   * التقديري ولا تكلفة المباع، وتظهر في التقارير بأرقامها المنفصلة.
   * الاسم بلا معرف: يطابق موجودا واحدا بعد تطبيع عربي معقول (همزات/ة/ى/
   * تشكيل/مسافات زائدة)، وإن لم يوجد يُنشأ بالاسم فقط داخل العملية الذرّية
   * نفسها، وإن وُجد أكثر من واحد بالاسم المطبَّع نفسه تُرفض العملية حتى
   * تختار الواجهة الشخص بمعرفه فلا يُسجل مال على غير صاحبه.
   */
  function hasId(v) {
    return v !== undefined && v !== null && !(typeof v === 'string' && v.trim() === '');
  }

  function matchesByName(list, name) {
    var n = normalizeArabic(name);
    return list.filter(function (x) { return normalizeArabic(x.name) === n; });
  }

  function resolveManualCustomer(d, input, date) {
    if (hasId(input.customerId)) return mustFind(d.customers, input.customerId, 'الزبون');
    var name = reqText(input.customerName, 'اسم الزبون');
    var matches = matchesByName(d.customers, name);
    if (matches.length > 1) {
      fail('INVALID_INPUT', 'يوجد أكثر من زبون باسم «' + name + '»؛ اختر الزبون من القائمة حتى لا يُسجل الدين على غيره، فلم يُسجل شيء.');
    }
    if (matches.length === 1) return matches[0];
    var c = {
      id: nextId(d, 'customer', 'CUS'), seq: nextSeq(d), name: name,
      phone: '', note: '', openingBalance: 0, creditLimit: null, createdDate: date
    };
    d.customers.push(c);
    audit(d, date, 'customer.created', c.id, 'إضافة زبون «' + c.name + '»', null);
    return c;
  }

  function resolveManualSupplier(d, input, date) {
    if (hasId(input.supplierId)) return mustFind(d.suppliers, input.supplierId, 'المورد');
    var name = reqText(input.supplierName, 'اسم المورد');
    var matches = matchesByName(d.suppliers, name);
    if (matches.length > 1) {
      fail('INVALID_INPUT', 'يوجد أكثر من مورد باسم «' + name + '»؛ اختر المورد من القائمة حتى لا يُسجل الشراء على غيره، فلم يُسجل شيء.');
    }
    if (matches.length === 1) return matches[0];
    var sup = {
      id: nextId(d, 'supplier', 'SUP'), seq: nextSeq(d), name: name,
      phone: '', note: '', openingBalance: 0, createdDate: date
    };
    d.suppliers.push(sup);
    audit(d, date, 'supplier.created', sup.id, 'إضافة مورد «' + sup.name + '»', null);
    return sup;
  }

  function pushManualEntry(d, date, type, customerId, supplierId, amount, paid, note) {
    var e = {
      id: nextId(d, 'manual', 'MAN'), seq: nextSeq(d), date: date, type: type,
      customerId: customerId || null, supplierId: supplierId || null,
      amount: amount, paid: paid, note: note
    };
    d.manualEntries.push(e);
    return e;
  }

  function recordManualDebt(state, input) {
    reqObject(input, 'بيانات الدين');
    return transact(state, function (d) {
      var date = reqDate(input.date, 'تاريخ الدين');
      assertOpenDate(d, date);
      var amount = money(input.amount, 'مبلغ الدين', { min: 1 });
      var note = optText(input.note, 'ملاحظة الدين');
      var customer = resolveManualCustomer(d, input, date);
      if (customer.creditLimit !== null &&
          computeCustomerBalance(d, customer.id) + amount > customer.creditLimit) {
        fail('CREDIT_LIMIT_EXCEEDED', 'هذا الدين يتجاوز حد ائتمان الزبون «' + customer.name + '» وهو ' +
          customer.creditLimit + ' ريال (دينه الحالي ' + computeCustomerBalance(d, customer.id) +
          ' ريال، وسيضيف الدين ' + amount + ' ريال)، فلم يُسجل شيء.');
      }
      var e = pushManualEntry(d, date, 'debt', customer.id, null, amount, 0, note);
      audit(d, date, 'manual.debt', e.id,
        'دين بمبلغ فقط ' + amount + ' ريال على الزبون «' + customer.name + '»' +
        (note ? ' — ' + note : ''), amount);
      return e;
    });
  }

  function recordManualCashSale(state, input) {
    reqObject(input, 'بيانات البيع النقدي');
    return transact(state, function (d) {
      var date = reqDate(input.date, 'تاريخ البيع النقدي');
      assertOpenDate(d, date);
      var amount = money(input.amount, 'مبلغ البيع النقدي', { min: 1 });
      var note = optText(input.note, 'ملاحظة البيع النقدي');
      var e = pushManualEntry(d, date, 'cash_sale', null, null, amount, amount, note);
      audit(d, date, 'manual.cashSale', e.id,
        'بيع نقدي بمبلغ فقط ' + amount + ' ريال' + (note ? ' — ' + note : ''), amount);
      return e;
    });
  }

  function recordManualSupplierPurchase(state, input) {
    reqObject(input, 'بيانات شراء المورد');
    return transact(state, function (d) {
      var date = reqDate(input.date, 'تاريخ الشراء');
      assertOpenDate(d, date);
      var amount = money(input.amount, 'مبلغ الشراء', { min: 1 });
      var paid = money(input.paid, 'المدفوع للمورد', { def: 0 });
      if (paid > amount) fail('INVALID_AMOUNT', 'المدفوع للمورد أكبر من مبلغ الشراء، فلم يُسجل شيء.');
      var note = optText(input.note, 'ملاحظة الشراء');
      var supplier = resolveManualSupplier(d, input, date);
      var e = pushManualEntry(d, date, 'supplier_purchase', null, supplier.id, amount, paid, note);
      audit(d, date, 'manual.supplierPurchase', e.id,
        'مشتريات بمبلغ فقط من المورد «' + supplier.name + '» بمبلغ ' + amount +
        ' ريال، المدفوع ' + paid + ' ريال' + (note ? ' — ' + note : ''), amount);
      return e;
    });
  }

  function listManualEntries(state, opts) {
    validateState(state);
    opts = opts || {};
    reqObject(opts, 'مرشحات عمليات المبلغ فقط');
    var from = optDate(opts.from, 'تاريخ البداية');
    var to = optDate(opts.to, 'تاريخ النهاية');
    if (from && to && from > to) fail('INVALID_DATE', 'تاريخ البداية بعد تاريخ النهاية.');
    var type = (opts.type === undefined || opts.type === null || opts.type === '') ? null : opts.type;
    if (type !== null && MANUAL_TYPES.indexOf(type) === -1) {
      fail('INVALID_INPUT', 'نوع عملية المبلغ فقط غير معروف؛ الأنواع: دين (debt)، بيع نقدي (cash_sale)، شراء مورد (supplier_purchase).');
    }
    return clone(state.manualEntries.filter(function (e) {
      return (!from || e.date >= from) && (!to || e.date <= to) && (!type || e.type === type);
    })).sort(byDateSeqDesc);
  }

  // ------------------------------------------------------------ الصندوق اليومي
  /*
   * منطق الصندوق: نقد فعلي داخل وخارج بتاريخ كل حركة، لا بمبالغ الفواتير.
   *  داخل: مدفوع كل بيع أصناف في تاريخه (نقدي كاملا، وآجل بمقدمه، وحتى بيع
   *        أُلغي لاحقا لأن نقده دخل فعلا) + بيع المبلغ فقط النقدي + قبض الزبائن.
   *  خارج: نقد المرتجعات المردود + نقد إلغاء البيعات في تاريخ الإلغاء +
   *        مدفوع مشتريات الأصناف والمبلغ فقط + دفعات الموردين + المصروفات.
   *  النقد اليدوي يدخل حقول الصندوق نفسها (cashFromSales وpurchasePayments)
   *  مرة واحدة فقط: دين المبلغ فقط لا نقد فيه، وقبضه اللاحق قبض زبون،
   *  ومتبقي شراء المبلغ فقط لا يخرج إلا بدفعة مورد لاحقة. هكذا يصح
   *  الإغلاق اليومي بحقوله الحالية وتبقى إغلاقات الإصدار 1 صالحة.
   *  الأرصدة الافتتاحية للزبائن والموردين وتسويات الجرد لا تمس الصندوق.
   */
  function computeCashFlow(state, from, to) {
    function inRange(date) { return (!from || date >= from) && (!to || date <= to); }
    var f = { from: from, to: to, cashFromSales: 0, customerPayments: 0,
      returnRefunds: 0, cancellationRefunds: 0, purchasePayments: 0,
      supplierPayments: 0, expenses: 0 };
    state.sales.forEach(function (s) {
      if (inRange(s.date)) f.cashFromSales += s.paid;
      if (s.status === 'cancelled' && inRange(s.cancelledDate)) f.cancellationRefunds += s.cancellationCashRefund;
    });
    state.customerPayments.forEach(function (p) { if (inRange(p.date)) f.customerPayments += p.amount; });
    state.returns.forEach(function (r) { if (inRange(r.date)) f.returnRefunds += r.cashRefund; });
    state.purchases.forEach(function (p) { if (inRange(p.date)) f.purchasePayments += p.paid; });
    state.supplierPayments.forEach(function (p) { if (inRange(p.date)) f.supplierPayments += p.amount; });
    state.expenses.forEach(function (e) { if (inRange(e.date)) f.expenses += e.amount; });
    state.manualEntries.forEach(function (e) {
      if (!inRange(e.date)) return;
      if (e.type === 'cash_sale') f.cashFromSales += e.paid;
      else if (e.type === 'supplier_purchase') f.purchasePayments += e.paid;
    });
    f.cashIn = f.cashFromSales + f.customerPayments;
    f.cashOut = f.returnRefunds + f.cancellationRefunds + f.purchasePayments + f.supplierPayments + f.expenses;
    f.net = f.cashIn - f.cashOut;
    return f;
  }

  function cashFlow(state, opts) {
    validateState(state);
    opts = opts || {};
    var from = optDate(opts.from, 'تاريخ البداية');
    var to = optDate(opts.to, 'تاريخ النهاية');
    if (from && to && from > to) fail('INVALID_DATE', 'تاريخ البداية بعد تاريخ النهاية.');
    return computeCashFlow(state, from, to);
  }

  /*
   * الإغلاق اليومي يغطي من اليوم التالي لآخر إغلاق حتى تاريخه (فلا تضيع
   * حركات أيام لم تُغلق)، وأول إغلاق يغطي كل ما قبله. النقد الافتتاحي
   * افتراضيا معدود الإغلاق السابق، أو صفر أول مرة، ويمكن تمريره صراحة
   * (مثلا إن سحب المالك نقدا من الدرج). بعد الإغلاق لا تُسجل حركة في
   * تاريخه أو قبله حتى يُعاد فتحه.
   */
  function closeDay(state, input) {
    reqObject(input, 'بيانات الإغلاق اليومي');
    return transact(state, function (d) {
      var date = reqDate(input.date, 'تاريخ الإغلاق');
      var counted = money(input.countedCash, 'النقد المعدود');
      var last = latestClosing(d);
      if (last && date <= last.date) {
        fail('PERIOD_CLOSED', 'آخر إغلاق بتاريخ ' + last.date + '، فالإغلاق الجديد يجب أن يكون بعده.');
      }
      var opening = (input.openingCash === undefined || input.openingCash === null)
        ? (last ? last.countedCash : 0) : money(input.openingCash, 'النقد الافتتاحي');
      var periodFrom = last ? addDays(last.date, 1) : null;
      var flow = computeCashFlow(d, periodFrom, date);
      var closing = {
        id: nextId(d, 'closing', 'CLOSE'), seq: nextSeq(d), date: date,
        periodFrom: periodFrom, periodTo: date, openingCash: opening,
        cashFromSales: flow.cashFromSales, customerPayments: flow.customerPayments,
        returnRefunds: flow.returnRefunds, cancellationRefunds: flow.cancellationRefunds,
        purchasePayments: flow.purchasePayments, supplierPayments: flow.supplierPayments,
        expenses: flow.expenses, cashIn: flow.cashIn, cashOut: flow.cashOut,
        expectedCash: opening + flow.net, countedCash: counted,
        difference: counted - (opening + flow.net),
        note: optText(input.note, 'ملاحظة الإغلاق')
      };
      d.closings.push(closing);
      audit(d, date, 'day.closed', closing.id,
        'إغلاق يومي ' + date + ': المتوقع ' + closing.expectedCash + ' ريال، المعدود ' + counted +
        ' ريال، الفرق ' + closing.difference + ' ريال', counted);
      return closing;
    });
  }

  function reopenLastClosing(state, opts) {
    opts = opts || {};
    return transact(state, function (d) {
      var last = latestClosing(d);
      if (!last) fail('NOT_FOUND', 'لا إغلاق يومي حتى يُعاد فتحه.');
      d.closings = d.closings.filter(function (c) { return c.id !== last.id; });
      audit(d, reqDate(opts.date || last.date, 'تاريخ إعادة الفتح'), 'day.reopened', last.id,
        'إعادة فتح إغلاق ' + last.date + ' للتصحيح', null);
      return last;
    });
  }

  function listClosings(state) {
    validateState(state);
    return clone(state.closings).sort(byDateSeqDesc);
  }

  // ------------------------------------------------------ لوحة اليوم والتقارير
  function balanceAsOf(entries, to) {
    var bal = 0;
    entries.forEach(function (e) { if (!to || e.date <= to) bal += e.increase - e.decrease; });
    return bal;
  }

  function periodFigures(state, from, to) {
    function inRange(date) { return (!from || date >= from) && (!to || date <= to); }
    var sales = state.sales.filter(function (s) { return s.status === 'active' && inRange(s.date); });
    var returns = state.returns.filter(function (r) { return inRange(r.date); });
    var expenses = state.expenses.filter(function (e) { return inRange(e.date); });
    var purchases = state.purchases.filter(function (p) { return inRange(p.date); });
    var manual = state.manualEntries.filter(function (e) { return inRange(e.date); });
    var manualDebtTotal = 0, manualCashSalesTotal = 0, manualPurchasesTotal = 0;
    manual.forEach(function (e) {
      if (e.type === 'debt') manualDebtTotal += e.amount;
      else if (e.type === 'cash_sale') manualCashSalesTotal += e.amount;
      else manualPurchasesTotal += e.amount;
    });

    var grossSales = 0, discounts = 0, salesTotal = 0, cogs = 0;
    sales.forEach(function (s) {
      grossSales += s.subtotal; discounts += s.discount; salesTotal += s.total;
      s.lines.forEach(function (l) { cogs += l.lineCost; });
    });
    var returnsNet = 0;
    returns.forEach(function (r) {
      returnsNet += r.netValue;
      r.lines.forEach(function (l) { cogs -= l.lineCost; });
    });
    var expensesTotal = expenses.reduce(function (s, e) { return s + e.amount; }, 0);
    var netSales = salesTotal - returnsNet;
    return {
      sales: sales, returns: returns, grossSales: grossSales, discounts: discounts,
      salesTotal: salesTotal, returnsNet: returnsNet, netSales: netSales,
      costOfGoodsSold: cogs, expensesTotal: expensesTotal,
      estimatedProfit: netSales - cogs - expensesTotal,
      purchasesTotal: purchases.reduce(function (s, p) { return s + p.total; }, 0),
      salesCount: sales.length, returnsCount: returns.length,
      cashSalesTotal: sales.filter(function (s) { return s.type === 'cash'; })
        .reduce(function (s, x) { return s + x.total; }, 0),
      creditSalesTotal: sales.filter(function (s) { return s.type === 'credit'; })
        .reduce(function (s, x) { return s + x.total; }, 0),
      // المبلغ فقط منفصل تماما: لا في salesTotal ولا netSales ولا
      // costOfGoodsSold ولا estimatedProfit ولا purchasesTotal (الأصناف).
      manualDebtTotal: manualDebtTotal,
      manualCashSalesTotal: manualCashSalesTotal,
      manualSalesTotal: manualDebtTotal + manualCashSalesTotal,
      manualPurchasesTotal: manualPurchasesTotal,
      manualEntriesCount: manual.length
    };
  }

  function dashboard(state, opts) {
    validateState(state);
    opts = opts || {};
    var date = reqDate(opts.date, 'تاريخ لوحة اليوم');
    var fig = periodFigures(state, date, date);
    var flow = computeCashFlow(state, date, date);
    var debts = state.customers.map(function (c) {
      return { customerId: c.id, name: c.name, phone: c.phone, balance: computeCustomerBalance(state, c.id) };
    }).filter(function (x) { return x.balance > 0; })
      .sort(function (a, b) { return b.balance - a.balance; });
    var last = latestClosing(state);
    return {
      date: date,
      demo: state.demo,
      salesToday: fig.salesTotal,
      returnsToday: fig.returnsNet,
      netSalesToday: fig.netSales,
      salesCountToday: fig.salesCount,
      cashInToday: flow.cashIn,
      cashOutToday: flow.cashOut,
      netCashToday: flow.net,
      expensesToday: fig.expensesTotal,
      estimatedProfitToday: fig.estimatedProfit,
      manualDebtToday: fig.manualDebtTotal,
      manualCashSalesToday: fig.manualCashSalesTotal,
      manualSalesToday: fig.manualSalesTotal,
      totalCustomerDebts: debts.reduce(function (s, x) { return s + x.balance; }, 0),
      debtorsCount: debts.length,
      topDebts: debts.slice(0, 5),
      totalSupplierDues: state.suppliers.reduce(function (s, x) { return s + computeSupplierBalance(state, x.id); }, 0),
      customersCount: state.customers.length,
      itemsCount: state.items.length,
      suppliersCount: state.suppliers.length,
      lowStock: lowStockItems(state),
      expiringSoon: expiringItems(state, { date: date, withinDays: 30 }),
      lastClosing: last ? clone(last) : null
    };
  }

  function periodReport(state, opts) {
    validateState(state);
    opts = opts || {};
    var from = optDate(opts.from, 'تاريخ بداية الفترة');
    var to = optDate(opts.to, 'تاريخ نهاية الفترة');
    if (from && to && from > to) fail('INVALID_DATE', 'تاريخ بداية الفترة بعد نهايتها.');
    var fig = periodFigures(state, from, to);
    var flow = computeCashFlow(state, from, to);

    var debts = state.customers.map(function (c) {
      return { customerId: c.id, name: c.name, phone: c.phone,
        balance: balanceAsOf(customerStatementEntries(state, c.id), to) };
    }).filter(function (x) { return x.balance > 0; })
      .sort(function (a, b) { return b.balance - a.balance; });
    var dues = state.suppliers.map(function (s) {
      return { supplierId: s.id, name: s.name, phone: s.phone,
        balance: balanceAsOf(supplierStatementEntries(state, s.id), to) };
    }).filter(function (x) { return x.balance > 0; })
      .sort(function (a, b) { return b.balance - a.balance; });

    var byItem = {};
    function slot(l) {
      if (!byItem[l.itemId]) {
        byItem[l.itemId] = { itemId: l.itemId, name: l.name, unit: l.unit,
          soldQuantity: 0, returnedQuantity: 0, grossRevenue: 0 };
      }
      return byItem[l.itemId];
    }
    fig.sales.forEach(function (s) {
      s.lines.forEach(function (l) {
        var x = slot(l);
        x.soldQuantity = round3(x.soldQuantity + l.quantity);
        x.grossRevenue += l.lineTotal;
      });
    });
    fig.returns.forEach(function (r) {
      r.lines.forEach(function (l) {
        var x = slot(l);
        x.returnedQuantity = round3(x.returnedQuantity + l.quantity);
        x.grossRevenue -= l.lineTotal;
      });
    });
    var topItems = Object.keys(byItem).map(function (k) {
      var x = byItem[k];
      x.netQuantity = round3(x.soldQuantity - x.returnedQuantity);
      return x;
    }).sort(function (a, b) { return b.netQuantity - a.netQuantity || b.grossRevenue - a.grossRevenue; });

    var limit = (opts.topLimit === undefined) ? 10 : opts.topLimit;
    if (!Number.isSafeInteger(limit) || limit < 1) fail('INVALID_INPUT', 'عدد عناصر القوائم الأولى يجب أن يكون صحيحا موجبا.');

    return {
      from: from, to: to,
      grossSales: fig.grossSales, discounts: fig.discounts, salesTotal: fig.salesTotal,
      cashSalesTotal: fig.cashSalesTotal, creditSalesTotal: fig.creditSalesTotal,
      salesCount: fig.salesCount, returnsCount: fig.returnsCount,
      returnsNet: fig.returnsNet, netSales: fig.netSales,
      costOfGoodsSold: fig.costOfGoodsSold, expensesTotal: fig.expensesTotal,
      estimatedProfit: fig.estimatedProfit,
      purchasesTotal: fig.purchasesTotal,
      manualDebtTotal: fig.manualDebtTotal,
      manualCashSalesTotal: fig.manualCashSalesTotal,
      manualSalesTotal: fig.manualSalesTotal,
      manualPurchasesTotal: fig.manualPurchasesTotal,
      manualEntriesCount: fig.manualEntriesCount,
      cashFromSales: flow.cashFromSales, customerPayments: flow.customerPayments,
      collected: flow.cashIn,
      returnRefunds: flow.returnRefunds, cancellationRefunds: flow.cancellationRefunds,
      purchasePayments: flow.purchasePayments, supplierPayments: flow.supplierPayments,
      cashIn: flow.cashIn, cashOut: flow.cashOut, netCash: flow.net,
      customerDebtsAtEnd: debts.reduce(function (s, x) { return s + x.balance; }, 0),
      supplierDuesAtEnd: dues.reduce(function (s, x) { return s + x.balance; }, 0),
      topDebts: debts.slice(0, limit),
      supplierDues: dues.slice(0, limit),
      topItems: topItems.slice(0, limit)
    };
  }

  function listAuditLog(state, opts) {
    validateState(state);
    opts = opts || {};
    var from = optDate(opts.from, 'تاريخ البداية');
    var to = optDate(opts.to, 'تاريخ النهاية');
    return clone(state.auditLog.filter(function (a) {
      return (!from || a.date >= from) && (!to || a.date <= to);
    })).sort(byDateSeqDesc);
  }

  // ---------------------------------------------------------------------- CSV
  function csvCell(value) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'number') return String(value);
    var s = String(value);
    // منع تحويل نص يبدأ بعلامة صيغة إلى صيغة حية في Excel.
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function toCSV(headers, rows) {
    var lines = [headers.map(csvCell).join(',')];
    rows.forEach(function (r) { lines.push(r.map(csvCell).join(',')); });
    return '\uFEFF' + lines.join('\r\n') + '\r\n';
  }

  function linesSummary(lines) {
    return lines.map(function (l) { return l.name + ' × ' + l.quantity + ' ' + l.unit; }).join('؛ ');
  }

  var CSV_TYPES = ['customers', 'items', 'sales', 'expenses', 'suppliers', 'purchases'];

  function exportCSV(state, kind) {
    validateState(state);
    if (kind === 'customers') {
      return toCSV(['المعرف', 'الاسم', 'الهاتف', 'الرصيد الافتتاحي (ريال)', 'حد الائتمان (ريال)', 'الدين الحالي (ريال)', 'ملاحظة'],
        state.customers.map(function (c) {
          return [c.id, c.name, c.phone, c.openingBalance, c.creditLimit, computeCustomerBalance(state, c.id), c.note];
        }));
    }
    if (kind === 'items') {
      return toCSV(['المعرف', 'الاسم', 'الوحدة', 'الباركود', 'سعر الشراء (ريال)', 'سعر البيع (ريال)', 'الكمية', 'حد النقص', 'تاريخ الانتهاء', 'ملاحظة'],
        state.items.map(function (it) {
          return [it.id, it.name, it.unit, it.barcode, it.purchasePrice, it.salePrice,
            it.quantity, it.lowStockThreshold, it.expiryDate, it.note];
        }));
    }
    if (kind === 'sales') {
      // تصدير تقني: المعرف يبقى هنا، والأعمدة نفسها. دين/نقد المبلغ فقط
      // أسطر موسومة «مبلغ فقط» بلا أصناف ولا خصم ولا مرتجع، مرتبة مع
      // فواتير الأصناف بالتاريخ ثم التسلسل.
      var saleRows = state.sales.map(function (s) {
        var c = s.customerId ? findById(state.customers, s.customerId) : null;
        return { date: s.date, seq: s.seq, row: [s.id, s.date, s.type === 'credit' ? 'آجل' : 'نقدي',
          s.status === 'cancelled' ? 'ملغي' : 'نشط', c ? c.name : '',
          linesSummary(s.lines), s.subtotal, s.discount, s.total, s.paid, s.returnsNetTotal, s.note] };
      });
      state.manualEntries.forEach(function (e) {
        if (e.type === 'supplier_purchase') return;
        var c = e.customerId ? findById(state.customers, e.customerId) : null;
        saleRows.push({ date: e.date, seq: e.seq, row: [e.id, e.date,
          e.type === 'debt' ? 'آجل (مبلغ فقط)' : 'نقدي (مبلغ فقط)', 'نشط', c ? c.name : '',
          'مبلغ فقط — بلا أصناف', e.amount, 0, e.amount, e.paid, 0, e.note] });
      });
      return toCSV(['المعرف', 'التاريخ', 'النوع', 'الحالة', 'الزبون', 'الأصناف', 'قبل الخصم (ريال)', 'الخصم (ريال)', 'المجموع (ريال)', 'المدفوع (ريال)', 'المرتجع الصافي (ريال)', 'ملاحظة'],
        saleRows.sort(byDateSeq).map(function (x) { return x.row; }));
    }
    if (kind === 'expenses') {
      return toCSV(['المعرف', 'التاريخ', 'البند', 'المبلغ (ريال)', 'ملاحظة'],
        state.expenses.slice().sort(byDateSeq).map(function (e) {
          return [e.id, e.date, e.category, e.amount, e.note];
        }));
    }
    if (kind === 'suppliers') {
      return toCSV(['المعرف', 'الاسم', 'الهاتف', 'المستحق الافتتاحي (ريال)', 'المستحق الحالي (ريال)', 'ملاحظة'],
        state.suppliers.map(function (s) {
          return [s.id, s.name, s.phone, s.openingBalance, computeSupplierBalance(state, s.id), s.note];
        }));
    }
    if (kind === 'purchases') {
      var purchaseRows = state.purchases.map(function (p) {
        var s = findById(state.suppliers, p.supplierId);
        return { date: p.date, seq: p.seq,
          row: [p.id, p.date, s ? s.name : '', linesSummary(p.lines), p.total, p.paid, p.note] };
      });
      state.manualEntries.forEach(function (e) {
        if (e.type !== 'supplier_purchase') return;
        var s = findById(state.suppliers, e.supplierId);
        purchaseRows.push({ date: e.date, seq: e.seq,
          row: [e.id, e.date, s ? s.name : '', 'مبلغ فقط — بلا أصناف', e.amount, e.paid, e.note] });
      });
      return toCSV(['المعرف', 'التاريخ', 'المورد', 'الأصناف', 'المجموع (ريال)', 'المدفوع (ريال)', 'ملاحظة'],
        purchaseRows.sort(byDateSeq).map(function (x) { return x.row; }));
    }
    fail('INVALID_INPUT', 'نوع CSV غير معروف؛ الأنواع: ' + CSV_TYPES.join('، ') + '.');
  }

  // ----------------------------------------------------------- النسخ الاحتياطي
  function serializeBackup(state, opts) {
    validateState(state);
    opts = opts || {};
    return JSON.stringify({
      app: BACKUP_APP,
      backupVersion: BACKUP_VERSION,
      exportedAt: opts.exportedAt || new Date().toISOString(),
      state: state
    }, null, 2);
  }

  function parseBackup(text) {
    if (typeof text !== 'string' || text.trim() === '') {
      fail('INVALID_BACKUP', 'ملف النسخة الاحتياطية فارغ أو ليس نصا.');
    }
    var data;
    try { data = JSON.parse(text); } catch (e) {
      fail('INVALID_BACKUP', 'ملف النسخة الاحتياطية ليس JSON صالحا، فلم تُستعد أي بيانات.');
    }
    if (!isObject(data) || data.app !== BACKUP_APP) {
      fail('INVALID_BACKUP', 'هذا الملف ليس نسخة احتياطية من دفتر حسابات البقالة.');
    }
    if (data.backupVersion !== 1 && data.backupVersion !== BACKUP_VERSION) {
      fail('UNSUPPORTED_VERSION', 'إصدار النسخة الاحتياطية «' + data.backupVersion + '» غير مدعوم.');
    }
    if (!isObject(data.state)) fail('INVALID_BACKUP', 'النسخة الاحتياطية بلا بيانات.');
    var state = clone(data.state);
    // نسخة الإصدار 1 تُرحَّل دون فقد، والحالية تُفحص؛ وفي الحالين فحص
    // بنية وثوابت كامل قبل قبول أي شيء، وإصدار حالة غير مدعوم يُرفض.
    migrateState(state);
    return state;
  }

  // ------------------------------------------------------------- بيانات تجريبية
  function isEmpty(state) {
    validateState(state);
    return COLLECTIONS.every(function (c) { return state[c].length === 0; });
  }

  function createDemoState(opts) {
    opts = opts || {};
    var today = reqDate(opts.date, 'تاريخ البيانات التجريبية');
    var d = function (n) { return addDays(today, n); };
    var s = createState({
      date: d(-14),
      shop: { name: 'بقالة النور (بيانات تجريبية)', owner: 'أبو أحمد', phone: '777000000', address: 'صنعاء — حي تجريبي' }
    });
    s.demo = true;

    var sup1 = addSupplier(s, { name: 'مؤسسة الخير للمواد الغذائية', phone: '771111111', openingBalance: 15000, date: d(-14) });
    var sup2 = addSupplier(s, { name: 'تاجر الجملة — سوق علي محسن', phone: '772222222', date: d(-14) });

    var c1 = addCustomer(s, { name: 'محمد الحمادي', phone: '773333333', openingBalance: 8000, creditLimit: 60000, date: d(-14) });
    var c2 = addCustomer(s, { name: 'عبدالله الشميري', phone: '774444444', creditLimit: 40000, date: d(-14) });
    addCustomer(s, { name: 'أم يوسف', phone: '775555555', openingBalance: 3500, date: d(-14) });

    function item(name, unit, buy, sell, low, extra) {
      var input = { name: name, unit: unit, purchasePrice: buy, salePrice: sell,
        quantity: 0, lowStockThreshold: low, date: d(-14) };
      Object.assign(input, extra || {});
      return addItem(s, input);
    }
    var rice = item('أرز بسمتي', 'كجم', 900, 1100, 10, { barcode: '629100100001' });
    var sugar = item('سكر أبيض', 'كجم', 550, 700, 10);
    var flour = item('دقيق أبيض', 'كجم', 450, 600, 10);
    var oil = item('زيت طبخ 1 لتر', 'علبة', 1400, 1700, 6, { barcode: '629100100002' });
    var tea = item('شاي أسود 250 غرام', 'علبة', 1000, 1300, 5);
    var milk = item('حليب مبخر', 'علبة', 420, 550, 24, { expiryDate: d(18) });
    var beans = item('فول معلب', 'علبة', 330, 450, 12, { expiryDate: d(9) });
    var dates = item('تمر', 'كجم', 1600, 2200, 5);
    var water = item('ماء معدني 750 مل', 'حبة', 130, 200, 24);

    createPurchase(s, { supplierId: sup1.id, date: d(-12), paid: 60000, note: 'طلبية أسبوعية', lines: [
      { itemId: rice.id, quantity: 50, unitCost: 900 },
      { itemId: sugar.id, quantity: 50, unitCost: 550 },
      { itemId: flour.id, quantity: 50, unitCost: 450 },
      { itemId: oil.id, quantity: 24, unitCost: 1400 },
      { itemId: tea.id, quantity: 20, unitCost: 1000 }
    ] });
    createPurchase(s, { supplierId: sup2.id, date: d(-10), paid: 10000, lines: [
      { itemId: milk.id, quantity: 30, unitCost: 420 },
      { itemId: beans.id, quantity: 36, unitCost: 330 },
      { itemId: dates.id, quantity: 15, unitCost: 1600 },
      { itemId: water.id, quantity: 72, unitCost: 130 }
    ] });

    createSale(s, { type: 'credit', customerId: c1.id, date: d(-7), lines: [
      { itemId: rice.id, quantity: 5 }, { itemId: oil.id, quantity: 2 }, { itemId: sugar.id, quantity: 3 }
    ] });
    createSale(s, { type: 'cash', date: d(-5), discount: 200, lines: [
      { itemId: tea.id, quantity: 2 }, { itemId: dates.id, quantity: 1.5 }, { itemId: water.id, quantity: 6 }
    ] });
    recordCustomerPayment(s, { customerId: c1.id, amount: 5000, date: d(-3), note: 'جزء من الحساب' });
    addExpense(s, { category: 'كهرباء وماء', amount: 4000, date: d(-4) });
    var credit2 = createSale(s, { type: 'credit', customerId: c2.id, date: d(-2), paid: 2000, lines: [
      { itemId: flour.id, quantity: 10 }, { itemId: milk.id, quantity: 12 }, { itemId: beans.id, quantity: 6 }
    ] });
    createReturn(s, { saleId: credit2.id, date: d(-1), note: 'علبتان زائدتان', lines: [
      { itemId: milk.id, quantity: 2 }
    ] });
    createSale(s, { type: 'cash', date: today, lines: [
      { itemId: rice.id, quantity: 2.5 }, { itemId: water.id, quantity: 4 }
    ] });
    addExpense(s, { category: 'مواصلات', amount: 1000, date: today });
    validateState(s);
    return s;
  }

  function loadDemoData(state, opts) {
    var checked = clone(state);
    validateState(checked);
    if (!isEmpty(checked)) {
      fail('NOT_EMPTY', 'في الدفتر بيانات موجودة، فلا تُحمَّل البيانات التجريبية فوقها.');
    }
    var demo = createDemoState(opts);
    Object.keys(state).forEach(function (k) { delete state[k]; });
    Object.assign(state, demo);
    return state;
  }

  // حذف التجريبية فقط: يرفض مسح دفتر حقيقي، ويعيد حالة فارغة نظيفة.
  function clearDemoData(state, opts) {
    var checked = clone(state);
    validateState(checked);
    if (!checked.demo) {
      fail('NOT_DEMO', 'هذه ليست بيانات تجريبية، فلم يُحذف شيء. لبدء دفتر جديد أنشئ حالة جديدة بعد نسخة احتياطية.');
    }
    var fresh = createState(opts || {});
    Object.keys(state).forEach(function (k) { delete state[k]; });
    Object.assign(state, fresh);
    return state;
  }

  return {
    VERSION: VERSION,
    CURRENCY: CURRENCY,
    CSV_TYPES: CSV_TYPES.slice(),
    todayISO: todayISO,
    addDays: addDays,
    isValidDate: isValidDate,
    createState: createState,
    updateShop: updateShop,
    validateState: validateState,
    migrateState: migrateState,
    isEmpty: isEmpty,
    serializeBackup: serializeBackup,
    parseBackup: parseBackup,
    createDemoState: createDemoState,
    loadDemoData: loadDemoData,
    clearDemoData: clearDemoData,
    addCustomer: addCustomer,
    updateCustomer: updateCustomer,
    getCustomer: getCustomer,
    listCustomers: listCustomers,
    customerBalance: customerBalance,
    customerStatement: customerStatement,
    recordCustomerPayment: recordCustomerPayment,
    reminderText: reminderText,
    addItem: addItem,
    updateItem: updateItem,
    getItem: getItem,
    listItems: listItems,
    searchItems: searchItems,
    adjustStock: adjustStock,
    lowStockItems: lowStockItems,
    expiringItems: expiringItems,
    createSale: createSale,
    getSale: getSale,
    listSales: listSales,
    createReturn: createReturn,
    cancelSale: cancelSale,
    addSupplier: addSupplier,
    updateSupplier: updateSupplier,
    getSupplier: getSupplier,
    listSuppliers: listSuppliers,
    supplierBalance: supplierBalance,
    supplierStatement: supplierStatement,
    createPurchase: createPurchase,
    listPurchases: listPurchases,
    recordSupplierPayment: recordSupplierPayment,
    addExpense: addExpense,
    listExpenses: listExpenses,
    recordManualDebt: recordManualDebt,
    recordManualCashSale: recordManualCashSale,
    recordManualSupplierPurchase: recordManualSupplierPurchase,
    listManualEntries: listManualEntries,
    cashFlow: cashFlow,
    closeDay: closeDay,
    reopenLastClosing: reopenLastClosing,
    listClosings: listClosings,
    dashboard: dashboard,
    periodReport: periodReport,
    listAuditLog: listAuditLog,
    exportCSV: exportCSV
  };
});
