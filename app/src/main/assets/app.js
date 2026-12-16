/* دفتر البقالة — واجهة عربية دون إنترنت فوق GroceryCore.
   الحفظ على أندرويد عبر AndroidBridge فقط؛ localStorage بديل اختبار
   في متصفح محلي عند غياب الجسر لا غير. لا موارد شبكة إطلاقًا. */
(function () {
  'use strict';
  var C = window.GroceryCore;
  var bridge = window.AndroidBridge || null;
  var LS_KEY = 'grocery-ledger-test-state-v1';
  var state = null;          /* null = لم يُنشأ دفتر بعد */
  var loadError = null;
  var stack = [{ name: 'home', p: {} }];
  var modalOpen = false;
  var pendingConfirm = null;
  var pendingImport = null;
  var cart = null;           /* مسودة بيع لم تُحفظ */
  var buyCart = null;        /* مسودة شراء لم تُحفظ */
  var manualPick = { customerId: '', supplierId: '' };

  /* ---------- أدوات عرض ---------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }
  function num(n) { var v = Number(n).toLocaleString('en-US'); return Number(n) < 0 ? '\u2066' + v + '\u2069' : v; }
  function money(n) { return num(n) + ' ريال'; }
  function qty(n) { return String(Math.round(Number(n) * 1000) / 1000); }
  function el(id) { return document.getElementById(id); }
  function val(id) { var e = el(id); return e ? e.value.trim() : ''; }
  function today() { return C.todayISO(); }

  /* إدخال رقمي منضبط: المبالغ ريالات صحيحة، الكميات حتى 3 خانات.
     الفارغ يعيد null ليتولى كل نموذج معناه؛ الفاسد يرمي رسالة عربية. */
  function intVal(id, label) {
    var v = val(id);
    if (v === '') return null;
    if (!/^-?\d+$/.test(v)) throw new Error(label + ': اكتب مبلغًا صحيحًا بلا كسور أو فواصل.');
    var n = Number(v);
    if (!Number.isSafeInteger(n)) throw new Error(label + ': الرقم كبير جدًا.');
    return n;
  }
  function qtyVal(id, label) {
    var v = val(id);
    if (v === '') return null;
    if (!/^\d+(\.\d{1,3})?$/.test(v)) throw new Error(label + ': اكتب كمية صحيحة، مثل 2 أو 1.25.');
    return Number(v);
  }
  function req(n, label) {
    if (n === null || n === undefined) throw new Error('املأ خانة «' + label + '».');
    return n;
  }

  /* المعرفات الداخلية (مثل أرقام الفواتير في النواة) لا تظهر للبشر أبدًا:
     التاريخ والاسم والمبلغ يكفون. يمر بها كل نص قادم من النواة. */
  function cleanText(t) {
    return String(t == null ? '' : t)
      .replace(/\b[A-Z]{2,10}-\d{3,}\b/g, '')
      .replace(/\s{2,}/g, ' ').replace(/\s+([·،.:؛])/g, '$1').trim();
  }
  var DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  var MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو',
    'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
  function humanDate(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    if (!m) return String(iso || '');
    var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return DAYS[d.getDay()] + ' ' + Number(m[3]) + ' ' + MONTHS[Number(m[2]) - 1];
  }
  function shortDate(iso) {
    if (iso === today()) return 'اليوم';
    if (C.addDays && iso === C.addDays(today(), -1)) return 'أمس';
    return humanDate(iso);
  }
  function toast(msg, isError) {
    msg = cleanText(msg);
    var r = el('toast-root');
    r.innerHTML = '<div class="toast' + (isError ? ' error' : '') + '" role="alert">' + esc(msg) + '</div>';
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { r.innerHTML = ''; }, isError ? 6000 : 3200);
  }
  function showError(e) { toast(e && e.message ? e.message : String(e), true); }

  /* ---------- التخزين ---------- */
  function persist() {
    var json = JSON.stringify(state);
    if (bridge) return bridge.saveState(json) === true;
    try { window.localStorage.setItem(LS_KEY, json); return true; }
    catch (e) { return false; }
  }
  /* عملية معدِّلة: عند خطأ النواة لا حفظ، وعند فشل الحفظ تراجع كامل
     حتى لا تعرض الواجهة دفترًا غير موجود على القرص. */
  function mutate(fn) {
    var snapshot = JSON.stringify(state);
    var result;
    try { result = fn(); } catch (e) { showError(e); return { ok: false }; }
    if (!persist()) {
      state = JSON.parse(snapshot);
      toast('لم يتم الحفظ على الجهاز، فأُلغيت العملية ولم يتغير الدفتر. تأكد من مساحة الهاتف وحاول مرة أخرى.', true);
      return { ok: false };
    }
    return { ok: true, value: result };
  }
  function load() {
    var raw = '';
    if (bridge) raw = bridge.loadState() || '';
    else { try { raw = window.localStorage.getItem(LS_KEY) || ''; } catch (e) { raw = ''; } }
    if (!raw) { state = null; return; }
    try {
      var parsed = JSON.parse(raw);
      var versionBefore = parsed && parsed.version;
      if (C.migrateState) C.migrateState(parsed);   /* v1 إلى v2 في مكانه */
      C.validateState(parsed);
      state = parsed;
      /* حفظ الصيغة المرحّلة مرة واحدة. إن فشل الحفظ نبقى على النسخة
         المرحّلة في الذاكرة؛ الملف القديم سليم وسيُرحَّل من جديد لاحقًا،
         وأول عملية ناجحة ستحفظ الصيغة الجديدة. */
      if (parsed.version !== versionBefore) persist();
    } catch (e) {
      loadError = e && e.message ? e.message : String(e);
      state = null;
    }
  }

  function shareText(text) {
    if (bridge) { bridge.shareText(text); return; }
    if (navigator.share) { navigator.share({ text: text }).catch(function () {}); return; }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        function () { toast('نُسخ النص؛ الصقه حيث تريد.'); },
        function () { toast('تعذّر النسخ في هذا المتصفح.', true); });
      return;
    }
    toast('المشاركة غير متاحة في هذا المتصفح.', true);
  }
  function exportFile(filename, content, mime) {
    if (bridge) { bridge.exportFile(filename, content, mime); return; }
    var blob = new Blob([content], { type: mime + ';charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    toast('نُزّل الملف ' + filename);
  }

  /* ---------- التنقل ---------- */
  function cur() { return stack[stack.length - 1]; }
  function go(name, p) { stack.push({ name: name, p: p || {} }); render(); window.scrollTo(0, 0); }
  function replace(name, p) { stack[stack.length - 1] = { name: name, p: p || {} }; render(); window.scrollTo(0, 0); }
  function tab(name) { stack = [{ name: name, p: {} }]; render(); window.scrollTo(0, 0); }
  function back() {
    if (modalOpen) { closeModal(); return true; }
    if (stack.length > 1) { stack.pop(); render(); window.scrollTo(0, 0); return true; }
    if (cur().name !== 'home' && state) { tab('home'); return true; }
    return false;
  }
  window.__handleBack = function () { return back(); };
  window.__onAppPause = function () { /* كل عملية محفوظة لحظتها؛ لا شيء معلّق */ };
  window.__onExportDone = function (ok, message) { toast(message || (ok ? 'تم الحفظ.' : 'لم يتم الحفظ.'), !ok); };
  window.__onImportError = function (message) { toast(message || 'تعذّر قراءة الملف.', true); };
  window.__onImportText = function (text) { receiveImport(text); };

  function openModal(html) {
    modalOpen = true;
    el('modal-root').innerHTML = '<div class="modal-back" onclick="if(event.target===this)App.closeModal()">' +
      '<div class="modal" role="dialog" aria-modal="true">' + html + '</div></div>';
  }
  function closeModal() { modalOpen = false; pendingConfirm = null; el('modal-root').innerHTML = ''; }
  function confirmModal(title, bodyHtml, confirmLabel, danger, fn) {
    pendingConfirm = fn;
    openModal('<h2>' + esc(title) + '</h2>' + bodyHtml +
      '<button class="btn' + (danger ? ' danger-solid' : '') + '" id="modal-confirm" onclick="App.doConfirm()">' + esc(confirmLabel) + '</button>' +
      '<button class="btn plain" onclick="App.closeModal()">رجوع بلا تنفيذ</button>');
  }

  /* ---------- مكوّنات ---------- */
  var TITLES = {
    home: 'الرئيسية', manualDebt: 'سجل دين', manualCash: 'بيع نقدي',
    manualPurchase: 'شراء من مورد', sale: 'بيع بالأصناف', sales: 'سجل المبيعات', saleDetail: 'تفاصيل البيع',
    invoice: 'الفاتورة', ret: 'مرتجع', cancelSale: 'إلغاء بيع خاطئ', customers: 'الديون والزبائن',
    customer: 'زبون', customerForm: 'زبون', payment: 'قبض من زبون', reminder: 'تذكير بالدين',
    pickCustomer: 'اختر الزبون', items: 'الأصناف والمخزون', item: 'صنف', itemForm: 'صنف',
    adjust: 'جرد صنف', lowStock: 'النواقص', suppliers: 'الموردون', supplier: 'مورد',
    supplierForm: 'مورد', supplierPayment: 'دفعة لمورد', purchase: 'شراء بالأصناف',
    purchases: 'سجل المشتريات', purchaseDetail: 'تفاصيل الشراء', expenses: 'المصروفات',
    expenseForm: 'مصروف', closing: 'إغلاق اليوم والصندوق', reports: 'التقارير',
    more: 'المزيد', settings: 'بيانات المحل', audit: 'سجل التدقيق',
    backup: 'النسخة الاحتياطية والتصدير', about: 'عن التطبيق وحدوده', setup: 'إعداد المحل'
  };
  /* التنقل اليومي ثلاثة فقط؛ كل ما عداه في «المزيد». */
  var TABS = [
    ['home', '⌂', 'الرئيسية'], ['customers', '📒', 'الديون'], ['more', '☰', 'المزيد']
  ];
  function shell(body) {
    var name = cur().name;
    var isTab = stack.length === 1;
    var title = name === 'home' ? (state.shop.name || 'دفتر البقالة') : (TITLES[name] || 'دفتر البقالة');
    var h = '<header class="topbar"><div class="row">';
    if (!isTab) h += '<button class="back-btn" aria-label="رجوع" onclick="App.back()">رجوع</button>';
    h += '<h1>' + esc(title) + '</h1></div>';
    if (name === 'home') h += '<div class="sub">' + esc(humanDate(today())) + '</div>';
    if (state.demo) h += '<span class="demo-badge">بيانات تجريبية — ليست دفترك الحقيقي</span>';
    h += '</header><main>' + body + '</main>';
    h += '<nav class="bottomnav">' + TABS.map(function (t) {
      var on = isTab && name === t[0];
      return '<button class="' + (on ? 'on' : '') + '" onclick="App.tab(\'' + t[0] + '\')">' +
        '<span class="ico">' + t[1] + '</span>' + t[2] + '</button>';
    }).join('') + '</nav>';
    return h;
  }
  function kv(k, v, cls) {
    return '<div class="kv' + (cls ? ' ' + cls : '') + '"><span class="k">' + esc(k) + '</span><span class="v">' + v + '</span></div>';
  }
  function stat(label, value, warn, meta) {
    return '<div class="stat' + (warn ? ' warn' : '') + '"><div class="label">' + esc(label) + '</div>' +
      '<div class="value">' + num(value) + ' <span class="unit">ريال</span></div>' +
      (meta ? '<div class="muted small">' + esc(meta) + '</div>' : '') + '</div>';
  }
  function emptyBox(msg) { return '<div class="empty">' + esc(msg) + '</div>'; }
  function dateField(id, label, value) {
    return '<label for="' + id + '">' + esc(label || 'التاريخ') + '</label>' +
      '<input id="' + id + '" type="date" value="' + esc(value || today()) + '">';
  }
  function textField(id, label, value, attrs) {
    return '<label for="' + id + '">' + label + '</label><input id="' + id + '" type="text" value="' +
      esc(value || '') + '" ' + (attrs || '') + '>';
  }
  function moneyField(id, label, value) {
    return '<label for="' + id + '">' + label + '</label><input id="' + id +
      '" type="number" inputmode="numeric" step="1" value="' + (value == null ? '' : esc(value)) + '">';
  }
  function noteField(id) {
    return '<label for="' + (id || 'f-note') + '">ملاحظة <span class="hint">(اختيارية)</span></label>' +
      '<input id="' + (id || 'f-note') + '" type="text">';
  }

  function bigMoneyField(id, label) {
    return '<label for="' + id + '">' + label + '</label><input class="big-input" id="' + id +
      '" type="number" inputmode="numeric" step="1" min="1" placeholder="0">';
  }
  /* التاريخ اليوم افتراضيًا، وتغييره مطويّ لمن يحتاجه فقط. */
  function optionalDate(id, extraHtml) {
    return '<details class="more-fields"><summary>ليست اليوم؟ أو عندك إضافة</summary>' +
      dateField(id, 'التاريخ') + (extraHtml || '') + '</details>';
  }

  /* ---------- البدء ---------- */
  function viewOnboarding() {
    if (loadError) {
      return '<main><div class="hero"><div class="mark">!</div><h1>تعذّر فتح الدفتر</h1></div>' +
        '<div class="alert error">' + esc(cleanText(loadError)) + '</div>' +
        '<p>لم نمسّ البيانات المحفوظة ولم نكتب فوقها. إن عندك نسخة احتياطية سابقة استعدها من هنا.</p>' +
        '<button class="btn" onclick="App.startImport()">استعادة نسخة احتياطية</button>' +
        importFileInput() + '</main>';
    }
    if (cur().name === 'setup') {
      return '<main><div class="hero"><div class="mark">د</div><h1>ما اسم محلك؟</h1>' +
        '<p class="muted">هذا كل ما نحتاجه للبدء. العملة ريال يمني، وكل شيء يبقى على هذا الهاتف.</p></div>' +
        textField('s-name', 'اسم المحل') +
        '<button class="btn big-btn" onclick="App.finishSetup()">ابدأ الدفتر</button>' +
        '<button class="btn plain" onclick="App.back()">رجوع</button></main>';
    }
    return '<main><div class="hero"><div class="mark">د</div><h1>دفتر البقالة</h1>' +
      '<p class="muted">ديونك وبيعك ومصروفاتك بالمبلغ فقط، كما في الدفتر الورقي — دون إنترنت، وعلى هاتفك فقط.</p></div>' +
      '<button class="btn big-btn" id="btn-setup" onclick="App.goSetup()">ابدأ دفتري</button>' +
      '<button class="btn plain" id="btn-demo" onclick="App.startDemo()">جرّب ببيانات تجريبية</button>' +
      '<p class="muted small" style="text-align:center">البيانات التجريبية موسومة دائمًا ويمكن حذفها بضغطة، ولا تختلط بدفتر حقيقي.</p>' +
      '<button class="btn plain" onclick="App.startImport()">عندي نسخة احتياطية — استعدها</button>' +
      importFileInput() + '</main>';
  }
  function importFileInput() {
    if (bridge) return '';
    return '<input id="import-file" type="file" accept=".json,application/json,text/plain" style="display:none" onchange="App.browserImport(this)">';
  }
  function adoptState(newState, msg) {
    var old = state;
    state = newState;
    if (!persist()) {
      state = old;
      toast('لم يتم الحفظ على الجهاز، فلم يتغير شيء.', true);
      return false;
    }
    loadError = null; cart = null; buyCart = null;
    stack = [{ name: 'home', p: {} }];
    render(); window.scrollTo(0, 0);
    if (msg) toast(msg);
    return true;
  }

  /* ---------- الرئيسية: رقم واحد، أربعة أزرار، آخر الحركات ---------- */
  function findIn(list, id) {
    return (list || []).filter(function (x) { return x.id === id; })[0] || null;
  }
  function customerName(id) { var c = findIn(state.customers, id); return c ? c.name : 'زبون'; }
  function supplierName(id) { var x = findIn(state.suppliers, id); return x ? x.name : 'مورد'; }
  function manualEntries() {
    if (!C.listManualEntries) return [];
    try { return C.listManualEntries(state, {}) || []; } catch (e) { return []; }
  }
  /* آخر الحركات من كل المصادر، بلا أي معرف داخلي. */
  function recentMovements(limit) {
    var out = [];
    manualEntries().forEach(function (e) {
      if (e.type === 'debt') out.push({ date: e.date, seq: e.seq || 0, ico: '📒', cls: 'debt',
        title: 'دين على ' + customerName(e.customerId), note: e.note, amount: e.amount, sign: '' });
      else if (e.type === 'cash_sale') out.push({ date: e.date, seq: e.seq || 0, ico: '💵', cls: 'in',
        title: 'بيع نقدي', note: e.note, amount: e.amount, sign: '+' });
      else if (e.type === 'supplier_purchase') out.push({ date: e.date, seq: e.seq || 0, ico: '🚚', cls: 'out',
        title: 'شراء من ' + supplierName(e.supplierId),
        note: e.note || (e.amount - (e.paid || 0) > 0 ? 'بقي له ' + money(e.amount - (e.paid || 0)) : ''),
        amount: e.amount, sign: '' });
    });
    (state.customerPayments || []).forEach(function (p) {
      out.push({ date: p.date, seq: p.seq || 0, ico: '🤝', cls: 'in',
        title: 'قبض من ' + customerName(p.customerId), note: p.note, amount: p.amount, sign: '+' });
    });
    (state.supplierPayments || []).forEach(function (p) {
      out.push({ date: p.date, seq: p.seq || 0, ico: '🚚', cls: 'out',
        title: 'دفعة إلى ' + supplierName(p.supplierId), note: p.note, amount: p.amount, sign: '−' });
    });
    C.listExpenses(state).forEach(function (e) {
      out.push({ date: e.date, seq: e.seq || 0, ico: '🧾', cls: 'out',
        title: 'مصروف: ' + e.category, note: e.note, amount: e.amount, sign: '−' });
    });
    C.listSales(state).forEach(function (x) {
      out.push({ date: x.date, seq: x.seq || 0, ico: '🛒', cls: x.type === 'credit' ? 'debt' : 'in',
        title: (x.type === 'credit' ? 'بيع بالأصناف آجلًا' : 'بيع بالأصناف نقدًا') +
          (x.customerId ? ' — ' + customerName(x.customerId) : '') +
          (x.status === 'cancelled' ? ' (ملغي)' : ''),
        note: x.note, amount: x.total, sign: '' });
    });
    out.sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return b.seq - a.seq;
    });
    return out.slice(0, limit || 6);
  }
  function viewHome() {
    var d = C.dashboard(state);
    var h = '';
    if (state.demo) h += '<div class="alert warn">هذه بقالة تجريبية للتجربة فقط. ' +
      '<button class="btn secondary" style="margin:10px 0 0" onclick="App.deleteDemo()">حذف البيانات التجريبية</button></div>';
    var cash = Number(d.cashInToday) || 0;
    h += '<section class="today-card"><div class="today-label">' +
      (cash > 0 ? 'دخل اليوم نقدًا' : 'اليوم لم يدخل نقد بعد') + '</div>' +
      '<div class="today-amount">' + num(cash) + ' <span>ريال</span></div>';
    if (d.totalCustomerDebts > 0) {
      h += '<button class="today-debts" onclick="App.tab(\'customers\')">ولك ديون مفتوحة ' +
        money(d.totalCustomerDebts) + ' عند ' + d.debtorsCount +
        (d.debtorsCount === 1 ? ' زبون' : ' زبائن') + ' ←</button>';
    } else {
      h += '<div class="today-calm">لا ديون مفتوحة الآن ✓</div>';
    }
    h += '</section>';
    h += '<div class="quick">' +
      '<button class="q-debt" id="quick-debt" onclick="App.go(\'manualDebt\')"><span class="q-ico">📒</span>سجل دين</button>' +
      '<button class="q-pay" id="quick-pay" onclick="App.go(\'pickCustomer\')"><span class="q-ico">🤝</span>قبض دين</button>' +
      '<button class="q-cash" id="quick-cash" onclick="App.go(\'manualCash\')"><span class="q-ico">💵</span>بيع نقدي</button>' +
      '<button class="q-exp" id="quick-exp" onclick="App.go(\'expenseForm\')"><span class="q-ico">🧾</span>مصروف</button></div>';
    var recent = recentMovements(6);
    h += '<h2>آخر الحركات</h2>';
    if (!recent.length) {
      h += '<div class="empty">دفترك فارغ بعد.<br>اضغط «سجل دين» واكتب الاسم والمبلغ، وانتهى.</div>';
    } else {
      h += '<div class="movements">' + recent.map(function (m) {
        return '<div class="movement"><span class="m-ico" aria-hidden="true">' + m.ico + '</span>' +
          '<span class="main"><span class="title">' + esc(m.title) + '</span>' +
          '<span class="meta">' + esc(shortDate(m.date)) + (m.note ? ' · ' + esc(m.note) : '') + '</span></span>' +
          '<span class="m-amount ' + m.cls + '">' + m.sign + num(m.amount) + '</span></div>';
      }).join('') + '</div>';
    }
    return h;
  }

  /* ---------- التسجيل بالمبلغ فقط (طريقة الدفتر الورقي) ---------- */
  function suggestHtml(kind, query) {
    var q = String(query || '').trim();
    var list = kind === 'customer' ? C.listCustomers(state) : C.listSuppliers(state);
    var matches = list.filter(function (x) { return !q || x.name.indexOf(q) >= 0; }).slice(0, 5);
    if (!matches.length) return q ? '<p class="muted small">اسم جديد؟ لا مشكلة، سيُحفظ كما كتبته.</p>' : '';
    return '<div class="chips">' + matches.map(function (x) {
      var picked = (kind === 'customer' ? manualPick.customerId : manualPick.supplierId) === x.id;
      return '<button type="button" class="chip' + (picked ? ' on' : '') +
        '" onclick="App.manualPick(\'' + kind + '\',\'' + x.id + '\')">' + esc(x.name) +
        (x.balance ? ' <span class="chip-meta">' + (kind === 'customer' ? 'عليه ' : 'له ') + num(x.balance) + '</span>' : '') +
        '</button>';
    }).join('') + '</div>';
  }
  function nameField(kind, label, prefill) {
    return '<label for="m-name">' + label + '</label>' +
      '<input class="big-input" id="m-name" type="text" autocomplete="off" value="' + esc(prefill || '') +
      '" oninput="App.manualSuggest(\'' + kind + '\',this.value)">' +
      '<div id="m-suggest">' + suggestHtml(kind, prefill || '') + '</div>';
  }
  function viewManualDebt() {
    var c = cur().p.customerId ? findIn(state.customers, cur().p.customerId) : null;
    manualPick.customerId = c ? c.id : '';
    return '<p class="muted">كما في الدفتر الورقي: الاسم والمبلغ، وبس.</p>' +
      nameField('customer', 'اسم الزبون', c && c.name) +
      bigMoneyField('m-amount', 'المبلغ (ريال)') +
      '<label for="m-note">ماذا أخذ؟ <span class="hint">(اختياري)</span></label>' +
      '<input id="m-note" type="text" placeholder="مثال: سكر وزيت">' +
      optionalDate('m-date') +
      '<button class="btn big-btn" id="manual-debt-submit" onclick="App.submitManualDebt()">احفظ الدين</button>';
  }
  function viewManualCash() {
    return '<p class="muted">بيع دُفع نقدًا في الحال، بلا أصناف ولا فاتورة.</p>' +
      bigMoneyField('m-amount', 'المبلغ (ريال)') +
      '<label for="m-note">ملاحظة <span class="hint">(اختيارية)</span></label>' +
      '<input id="m-note" type="text" placeholder="مثال: بيع الصباح">' +
      optionalDate('m-date') +
      '<button class="btn big-btn" id="manual-cash-submit" onclick="App.submitManualCash()">احفظ البيع</button>';
  }
  function viewManualPurchase() {
    var x = cur().p.supplierId ? findIn(state.suppliers, cur().p.supplierId) : null;
    manualPick.supplierId = x ? x.id : '';
    return '<p class="muted">بضاعة وصلتك من مورد، بالمبلغ فقط. ما لم تدفعه يبقى مستحقًا له.</p>' +
      nameField('supplier', 'اسم المورد', x && x.name) +
      bigMoneyField('m-amount', 'قيمة البضاعة (ريال)') +
      '<label for="m-paid">دفعت منها الآن <span class="hint">(اتركه فارغًا إن لم تدفع)</span></label>' +
      '<input id="m-paid" type="number" inputmode="numeric" step="1" min="0" placeholder="0">' +
      '<label for="m-note">ملاحظة <span class="hint">(اختيارية)</span></label>' +
      '<input id="m-note" type="text" placeholder="مثال: طلبية الأسبوع">' +
      optionalDate('m-date') +
      '<button class="btn big-btn" id="manual-purchase-submit" onclick="App.submitManualPurchase()">احفظ الشراء</button>' +
      '<button class="btn plain" onclick="App.newPurchase()">عندي أصناف وأريد شراءً بالأصناف</button>';
  }
  /* اسم مكتوب: المختار من الاقتراحات أولًا، ثم تطابق تام وحيد، وإلا اسم جديد. */
  function resolveManualName(kind, input) {
    var name = val('m-name');
    if (!name) throw new Error(kind === 'customer' ? 'اكتب اسم الزبون.' : 'اكتب اسم المورد.');
    var picked = kind === 'customer' ? manualPick.customerId : manualPick.supplierId;
    var list = kind === 'customer' ? state.customers : state.suppliers;
    var idKey = kind === 'customer' ? 'customerId' : 'supplierId';
    var nameKey = kind === 'customer' ? 'customerName' : 'supplierName';
    var chosen = picked && findIn(list, picked);
    if (chosen && chosen.name === name) { input[idKey] = chosen.id; return input; }
    var exact = (list || []).filter(function (x) { return x.name === name; });
    if (exact.length === 1) input[idKey] = exact[0].id;
    else input[nameKey] = name;
    return input;
  }

  /* ---------- البيع ---------- */
  function freshCart(p) {
    return { type: (p && p.type) || 'cash', customerId: (p && p.customerId) || '',
      lines: [], discount: '', paid: '', date: today(), note: '' };
  }
  function itemResultsHtml(query, mode) {
    var items;
    try { items = C.searchItems(state, query || ''); } catch (e) { return emptyBox(e.message); }
    if (!items.length) return emptyBox(query ? 'لا صنف بهذا الاسم أو الباركود.' : 'لا أصناف بعد. أضف صنفًا من «المزيد» ثم «الأصناف والمخزون».');
    return items.slice(0, 30).map(function (i) {
      var out = mode === 'sale' && i.quantity <= 0;
      return '<button class="list-item" data-item="' + i.id + '" onclick="App.addLine(\'' + mode + '\',\'' + i.id + '\')">' +
        '<span class="main"><span class="title">' + esc(i.name) + '</span>' +
        (out ? ' <span class="pill red">خلص</span>' : '') + '<br><span class="meta">في المخزون ' +
        qty(i.quantity) + ' ' + esc(i.unit) + (i.barcode ? ' · ' + esc(i.barcode) : '') + '</span></span>' +
        '<span class="amount">' + money(mode === 'sale' ? i.salePrice : i.purchasePrice) + '</span></button>';
    }).join('');
  }
  function cartTotals() {
    var sub = 0;
    cart.lines.forEach(function (l) {
      var q = Number(l.quantity), p = Number(l.unitPrice);
      if (isFinite(q) && isFinite(p)) sub += Math.round(q * p);
    });
    var discount = /^\d+$/.test(String(cart.discount)) ? Number(cart.discount) : 0;
    var total = sub - discount;
    var paid = cart.type === 'cash' ? total
      : (/^\d+$/.test(String(cart.paid)) ? Number(cart.paid) : 0);
    return { subtotal: sub, discount: discount, total: total, paid: paid, remaining: total - paid };
  }
  function viewSale() {
    if (!cart) cart = freshCart(cur().p);
    var customers = C.listCustomers(state);
    var h = '<div class="toggle">' +
      '<button id="type-cash" class="' + (cart.type === 'cash' ? 'on' : '') + '" onclick="App.saleType(\'cash\')">💵 نقدي</button>' +
      '<button id="type-credit" class="' + (cart.type === 'credit' ? 'on' : '') + '" onclick="App.saleType(\'credit\')">📒 آجل (دين)</button></div>';
    h += '<label for="sale-customer">الزبون' + (cart.type === 'credit' ? ' *' : ' <span class="hint">(اختياري في النقدي)</span>') + '</label>' +
      '<select id="sale-customer" onchange="App.cartField(\'customerId\',this.value)">' +
      '<option value="">' + (cart.type === 'credit' ? 'اختر الزبون…' : 'زبون عابر بلا اسم') + '</option>' +
      customers.map(function (c) {
        return '<option value="' + c.id + '"' + (cart.customerId === c.id ? ' selected' : '') + '>' +
          esc(c.name) + (c.balance ? ' — عليه ' + money(c.balance) : '') + '</option>';
      }).join('') + '</select>';
    if (!customers.length && cart.type === 'credit')
      h += '<div class="alert warn">لا زبائن بعد، والآجل يحتاج زبونًا.<button class="btn secondary" style="margin:10px 0 0" onclick="App.go(\'customerForm\',{returnToSale:1})">أضف زبونًا</button></div>';
    h += '<h2>أضف الأصناف</h2><input class="search" id="sale-search" type="search" placeholder="ابحث بالاسم أو اكتب الباركود…" ' +
      'oninput="App.filterItems(this.value,\'sale\')"><div id="item-results">' + itemResultsHtml('', 'sale') + '</div>';
    h += '<h2>الفاتورة (' + cart.lines.length + ' صنف)</h2><div id="cart-lines">' + cartLinesHtml() + '</div>';
    h += '<div class="fields"><div><label for="sale-discount">الخصم (ريال)</label>' +
      '<input id="sale-discount" type="number" inputmode="numeric" step="1" min="0" value="' + esc(cart.discount) +
      '" oninput="App.cartField(\'discount\',this.value)"></div>';
    if (cart.type === 'credit') {
      h += '<div><label for="sale-paid">دفع الآن (مقدم)</label>' +
        '<input id="sale-paid" type="number" inputmode="numeric" step="1" min="0" value="' + esc(cart.paid) +
        '" oninput="App.cartField(\'paid\',this.value)"></div>';
    }
    h += '</div><div id="cart-totals">' + cartTotalsHtml() + '</div>';
    h += dateField('sale-date', 'تاريخ البيع', cart.date);
    h += '<label for="sale-note">ملاحظة <span class="hint">(اختيارية)</span></label>' +
      '<input id="sale-note" type="text" value="' + esc(cart.note) + '">';
    h += '<button class="btn" id="sale-review" onclick="App.reviewSale()">مراجعة وتأكيد البيع</button>';
    if (cart.lines.length) h += '<button class="btn plain" onclick="App.clearCart()">إفراغ الفاتورة</button>';
    h += '<button class="btn plain" onclick="App.go(\'sales\')">سجل المبيعات</button>';
    return h;
  }
  function cartLinesHtml() {
    if (!cart.lines.length) return emptyBox('الفاتورة فارغة. اضغط أي صنف فوق لإضافته.');
    return cart.lines.map(function (l, idx) {
      var i = C.getItem(state, l.itemId);
      return '<div class="line-card"><div class="head"><span class="title">' + esc(i.name) +
        '</span><span class="muted small">متاح ' + qty(i.quantity) + ' ' + esc(i.unit) + '</span>' +
        '<button class="remove-btn" aria-label="حذف السطر" onclick="App.removeLine(\'sale\',' + idx + ')">✕</button></div>' +
        '<div class="fields"><div><label>الكمية (' + esc(i.unit) + ')</label>' +
        '<input id="line-qty-' + idx + '" type="number" inputmode="decimal" step="any" min="0" value="' + esc(l.quantity) +
        '" oninput="App.lineField(\'sale\',' + idx + ',\'quantity\',this.value)"></div>' +
        '<div><label>سعر الوحدة</label><input id="line-price-' + idx + '" type="number" inputmode="numeric" step="1" min="0" value="' +
        esc(l.unitPrice) + '" oninput="App.lineField(\'sale\',' + idx + ',\'unitPrice\',this.value)"></div></div>' +
        '<div class="line-total" id="line-total-' + idx + '">' + money(Math.round((Number(l.quantity) || 0) * (Number(l.unitPrice) || 0))) + '</div></div>';
    }).join('');
  }
  function cartTotalsHtml() {
    var t = cartTotals();
    return '<div class="total-box">' + kv('المجموع قبل الخصم', money(t.subtotal)) +
      kv('الخصم', money(t.discount)) + kv('الإجمالي', money(t.total), 'big') +
      kv(cart.type === 'cash' ? 'يدفع نقدًا' : 'دفع الآن', money(t.paid)) +
      (cart.type === 'credit' ? kv('يبقى دينًا', money(t.remaining), 'big') : '') + '</div>';
  }
  function syncCartDom() {
    if (el('sale-date')) cart.date = val('sale-date') || today();
    if (el('sale-note')) cart.note = val('sale-note');
    if (el('sale-customer')) cart.customerId = el('sale-customer').value;
  }
  function saleInput() {
    syncCartDom();
    if (!cart.lines.length) throw new Error('الفاتورة فارغة؛ أضف صنفًا واحدًا على الأقل.');
    var lines = cart.lines.map(function (l, idx) {
      var q = qtyVal('line-qty-' + idx, 'الكمية');
      var p = intVal('line-price-' + idx, 'سعر الوحدة');
      return { itemId: l.itemId, quantity: req(q, 'الكمية'), unitPrice: req(p, 'سعر الوحدة') };
    });
    var input = { type: cart.type, lines: lines,
      discount: intVal('sale-discount', 'الخصم') || 0, date: cart.date, note: cart.note };
    if (cart.customerId) input.customerId = cart.customerId;
    if (cart.type === 'credit') {
      if (!cart.customerId) throw new Error('البيع الآجل يحتاج اختيار الزبون.');
      input.paid = intVal('sale-paid', 'المقدم') || 0;
    }
    return input;
  }
  function invoiceText(s) {
    var lines = [];
    lines.push(state.shop.name || 'دفتر البقالة');
    if (state.shop.phone) lines.push('هاتف: ' + state.shop.phone);
    lines.push(humanDate(s.date) + ' · ' + (s.type === 'cash' ? 'نقدي' : 'آجل'));
    if (s.customerId) {
      var c = C.getCustomer(state, s.customerId);
      lines.push('الزبون: ' + c.name);
    }
    lines.push('----------------');
    s.lines.forEach(function (l) {
      lines.push(l.name + ' — ' + qty(l.quantity) + ' ' + l.unit + ' × ' + num(l.unitPrice) + ' = ' + money(l.lineTotal));
    });
    lines.push('----------------');
    lines.push('المجموع: ' + money(s.subtotal));
    if (s.discount) lines.push('الخصم: ' + money(s.discount));
    lines.push('الإجمالي: ' + money(s.total));
    lines.push('المدفوع: ' + money(s.paid));
    if (s.total - s.paid > 0) lines.push('المتبقي من هذه الفاتورة: ' + money(s.total - s.paid));
    if (s.customerId) lines.push('إجمالي دين الزبون الآن: ' + money(C.customerBalance(state, s.customerId)));
    if (s.note) lines.push('ملاحظة: ' + s.note);
    if (s.status === 'cancelled') lines.push('** هذا البيع ملغي: ' + s.cancelReason + ' **');
    lines.push('شكرًا لتعاملكم معنا');
    return lines.join('\n');
  }
  function viewInvoice() {
    var s = C.getSale(state, cur().p.id);
    return '<div class="alert info">تم تسجيل البيع وحفظه على الجهاز.</div>' +
      '<pre class="invoice" id="invoice-text">' + esc(invoiceText(s)) + '</pre>' +
      '<button class="btn" onclick="App.shareInvoice(\'' + s.id + '\')">مشاركة الفاتورة يدويًا</button>' +
      '<p class="muted small">المشاركة تفتح تطبيقات هاتفك وأنت من يختار ويرسل؛ التطبيق نفسه لا يرسل شيئًا.</p>' +
      '<button class="btn secondary" onclick="App.tab(\'sale\')">بيع آخر</button>' +
      '<button class="btn plain" onclick="App.tab(\'home\')">الرئيسية</button>';
  }
  function saleRow(s) {
    var who = s.customerId ? C.getCustomer(state, s.customerId).name : 'زبون عابر';
    var badge = s.status === 'cancelled' ? ' <span class="pill red">ملغي</span>'
      : (s.type === 'credit' ? ' <span class="pill amber">آجل</span>' : ' <span class="pill">نقدي</span>');
    return '<button class="list-item" onclick="App.openSale(\'' + s.id + '\')"><span class="main">' +
      '<span class="title">' + esc(who) + '</span>' + badge + '<br><span class="meta">' + esc(humanDate(s.date)) +
      ' · ' + s.lines.length + ' صنف' + (s.status === 'active' && s.total - s.paid > 0 ? ' · متبقي ' + money(s.total - s.paid) : '') +
      '</span></span><span class="amount">' + money(s.total) + '</span></button>';
  }
  function viewSales() {
    var sales = C.listSales(state);
    if (!sales.length) return emptyBox('لا مبيعات مسجلة بعد.') +
      '<button class="btn" onclick="App.tab(\'sale\')">بيع جديد</button>';
    return sales.map(saleRow).join('');
  }
  function viewSaleDetail() {
    var s = C.getSale(state, cur().p.id);
    var h = '<div class="card">' +
      kv('التاريخ', esc(humanDate(s.date))) +
      kv('النوع', s.type === 'cash' ? 'نقدي' : 'آجل') +
      kv('الزبون', s.customerId ? esc(C.getCustomer(state, s.customerId).name) : 'زبون عابر') +
      kv('الحالة', s.status === 'cancelled' ? '<span class="pill red">ملغي</span>' : '<span class="pill">ساري</span>') +
      (s.status === 'cancelled' ? kv('سبب الإلغاء', esc(s.cancelReason)) + kv('نقد أُعيد', money(s.cancellationCashRefund)) : '') +
      (s.note ? kv('ملاحظة', esc(s.note)) : '') + '</div><h2>الأصناف</h2>';
    h += s.lines.map(function (l) {
      return '<div class="card"><b>' + esc(l.name) + '</b><div class="muted">' + qty(l.quantity) + ' ' + esc(l.unit) +
        ' × ' + num(l.unitPrice) + ' = ' + money(l.lineTotal) +
        (l.returnedQuantity ? '<br>أُرجع منها ' + qty(l.returnedQuantity) + ' ' + esc(l.unit) : '') + '</div></div>';
    }).join('');
    h += '<div class="total-box">' + kv('المجموع قبل الخصم', money(s.subtotal)) + kv('الخصم', money(s.discount)) +
      kv('الإجمالي', money(s.total), 'big') + kv('المدفوع عند البيع', money(s.paid)) +
      kv('متبقي الفاتورة قبل المرتجعات', money(s.total - s.paid)) +
      (s.returnsNetTotal ? kv('صافي المرتجعات', money(s.returnsNetTotal)) : '') + '</div>';
    h += '<button class="btn secondary" onclick="App.shareInvoice(\'' + s.id + '\')">مشاركة الفاتورة يدويًا</button>';
    if (s.status === 'active') {
      var returnable = s.lines.some(function (l) { return l.quantity - l.returnedQuantity > 0; });
      if (returnable) h += '<button class="btn" onclick="App.go(\'ret\',{id:\'' + s.id + '\'})">تسجيل مرتجع</button>';
      else h += '<div class="alert info">أُرجعت كل أصناف هذا البيع.</div>';
      if (s.returnsNetTotal > 0 || s.lines.some(function (l) { return l.returnedQuantity > 0; })) {
        h += '<p class="muted small">لهذا البيع مرتجع، فلا يُلغى؛ التصحيح يكون بمرتجع إضافي.</p>';
      } else {
        h += '<button class="btn danger" onclick="App.go(\'cancelSale\',{id:\'' + s.id + '\'})">إلغاء بيع سُجّل بالخطأ</button>';
      }
    }
    return h;
  }
  function viewReturn() {
    var s = C.getSale(state, cur().p.id);
    var h = '<p class="muted">اكتب الكمية المرتجعة من كل صنف، واترك الباقي فارغًا. قيمة المرتجع تنقص دين الزبون أولًا، وما زاد يُرد نقدًا.</p>';
    h += s.lines.map(function (l, idx) {
      var left = Math.round((l.quantity - l.returnedQuantity) * 1000) / 1000;
      if (left <= 0) return '';
      return '<div class="line-card"><b>' + esc(l.name) + '</b><div class="muted small">القابل للإرجاع ' +
        qty(left) + ' ' + esc(l.unit) + ' بسعر وقت البيع ' + money(l.unitPrice) + '</div>' +
        '<label>الكمية المرتجعة</label><input id="ret-qty-' + idx + '" type="number" inputmode="decimal" step="any" min="0"></div>';
    }).join('');
    h += dateField('ret-date', 'تاريخ المرتجع') + noteField('ret-note') +
      '<button class="btn" onclick="App.submitReturn(\'' + s.id + '\')">تأكيد المرتجع</button>';
    return h;
  }
  function viewCancelSale() {
    var s = C.getSale(state, cur().p.id);
    return '<div class="alert warn">الإلغاء لتصحيح تسجيل خاطئ فقط، لا لمرتجع حقيقي. يعود المخزون كله، ويُرد المدفوع (' +
      money(s.paid) + ') نقدًا في تاريخ الإلغاء، ويبقى البيع موسومًا في السجل ولا يُحذف.</div>' +
      '<label for="cancel-reason">سبب الإلغاء *</label><input id="cancel-reason" type="text" placeholder="مثال: سُجّلت الفاتورة مرتين">' +
      dateField('cancel-date', 'تاريخ الإلغاء') +
      '<button class="btn danger-solid" onclick="App.submitCancel(\'' + s.id + '\')">إلغاء البيع نهائيًا</button>' +
      '<button class="btn plain" onclick="App.back()">رجوع</button>';
  }

  /* ---------- الزبائن ---------- */
  function customerRow(c, mode) {
    var action = mode === 'pay' ? "App.go('payment',{id:'" + c.id + "'})" : "App.openCustomer('" + c.id + "')";
    return '<button class="list-item" onclick="' + action + '"><span class="main">' +
      '<span class="title">' + esc(c.name) + '</span><br><span class="meta">' + esc(c.phone || 'بلا رقم هاتف') +
      (c.creditLimit != null ? ' · حد الدين ' + money(c.creditLimit) : '') + '</span></span>' +
      '<span class="amount' + (c.balance ? ' bad' : '') + '">' + (c.balance ? money(c.balance) : 'مسدد ✓') + '</span></button>';
  }
  function customersHtml(query, mode) {
    var q = (query || '').trim();
    var list = C.listCustomers(state).filter(function (c) {
      if (mode === 'pay' && c.balance <= 0) return false;
      return !q || c.name.indexOf(q) >= 0 || (c.phone || '').indexOf(q) >= 0;
    });
    if (!list.length) return emptyBox(mode === 'pay' ? 'لا زبون عليه دين الآن.' : (q ? 'لا زبون بهذا الاسم.' : 'لا زبائن بعد.'));
    return list.map(function (c) { return customerRow(c, mode); }).join('');
  }
  function viewCustomers() {
    return '<button class="btn big-btn" onclick="App.go(\'manualDebt\')">📒 سجل دين</button>' +
      '<input class="search" id="customer-search" type="search" placeholder="ابحث بالاسم…" ' +
      'oninput="App.filterCustomers(this.value,\'\')"><div id="customer-results">' + customersHtml('', '') + '</div>' +
      '<button class="btn plain" onclick="App.go(\'customerForm\')">+ زبون جديد ببيانات أكثر</button>';
  }
  function viewPickCustomer() {
    return '<p class="muted">اختر الزبون الذي سيدفع من دينه:</p>' +
      '<input class="search" type="search" placeholder="ابحث بالاسم…" oninput="App.filterCustomers(this.value,\'pay\')">' +
      '<div id="customer-results">' + customersHtml('', 'pay') + '</div>';
  }
  function statementHtml(entries, increaseLabel) {
    if (!entries.length) return emptyBox('لا حركات بعد.');
    return '<div class="card">' + entries.slice().reverse().map(function (e) {
      var amt = e.increase ? '<span class="plus">+' + num(e.increase) + '</span>'
        : (e.decrease ? '<span class="minus">−' + num(e.decrease) + '</span>' : '0');
      return '<div class="entry"><span class="main"><b>' + esc(cleanText(e.description)) + '</b><br>' +
        '<span class="muted small">' + esc(humanDate(e.date)) + ' · الرصيد بعدها ' + money(e.balanceAfter) +
        '</span></span><span class="amt">' + amt + '</span></div>';
    }).join('') + '</div><p class="muted small">+ يزيد ' + increaseLabel + '، − ينقصه. الأحدث أولًا.</p>';
  }
  function viewCustomer() {
    var st = C.customerStatement(state, cur().p.id);
    var c = st.customer;
    var h = '<div class="card"><div class="muted">الدين الحالي</div>' +
      '<div style="font-size:1.7rem;font-weight:900;color:' + (st.balance ? '#9a3b12' : '#0b7a4d') + '">' + money(st.balance) + '</div>' +
      kv('الاسم', esc(c.name)) + kv('الهاتف', esc(c.phone || '—')) +
      kv('حد الدين', c.creditLimit != null ? money(c.creditLimit) : 'بلا حد') +
      kv('رصيد افتتاحي', money(c.openingBalance)) +
      (c.note ? kv('ملاحظة', esc(c.note)) : '') + '</div>';
    if (st.balance > 0) h += '<button class="btn" id="btn-payment" onclick="App.go(\'payment\',{id:\'' + c.id + '\'})">💵 قبض من الزبون</button>' +
      '<button class="btn secondary" onclick="App.go(\'reminder\',{id:\'' + c.id + '\'})">نص تذكير بالدين</button>';
    h += '<button class="btn" onclick="App.go(\'manualDebt\',{customerId:\'' + c.id + '\'})">📒 سجل دينًا جديدًا</button>' +
      '<button class="btn plain" onclick="App.creditSaleFor(\'' + c.id + '\')">بيع بالأصناف آجلًا</button>' +
      '<button class="btn plain" onclick="App.go(\'customerForm\',{id:\'' + c.id + '\'})">تعديل بيانات الزبون</button>' +
      '<h2>كشف الحركات</h2>' + statementHtml(st.entries, 'الدين');
    return h;
  }
  function viewCustomerForm() {
    var c = cur().p.id ? C.getCustomer(state, cur().p.id) : null;
    return (c ? '' : '<p class="muted">الاسم يكفي للبدء؛ الباقي اختياري ويمكن تعديله لاحقًا.</p>') +
      textField('f-name', 'اسم الزبون *', c && c.name) +
      textField('f-phone', 'رقم الهاتف', c && c.phone, 'inputmode="tel" dir="ltr"') +
      moneyField('f-opening', 'دين سابق قبل التطبيق (ريال) <span class="hint">من الدفتر الورقي</span>', c ? c.openingBalance : '') +
      moneyField('f-limit', 'حد الدين (ريال) <span class="hint">فارغ = بلا حد</span>', c ? c.creditLimit : '') +
      textField('f-note2', 'ملاحظة', c && c.note) +
      '<button class="btn" onclick="App.submitCustomer(' + (c ? "'" + c.id + "'" : 'null') + ')">' +
      (c ? 'حفظ التعديل' : 'إضافة الزبون') + '</button>';
  }
  function viewPayment() {
    var c = C.getCustomer(state, cur().p.id);
    return '<div class="card">' + kv('الزبون', esc(c.name)) + kv('دينه الحالي', money(c.balance), 'big') + '</div>' +
      bigMoneyField('f-amount', 'كم دفع؟ (ريال)') +
      '<button class="btn plain" onclick="document.getElementById(\'f-amount\').value=' + c.balance + '">دفع الدين كاملًا (' + money(c.balance) + ')</button>' +
      optionalDate('f-date', noteField()) +
      '<button class="btn big-btn" id="payment-submit" onclick="App.submitPayment(\'' + c.id + '\')">احفظ القبض</button>';
  }
  function viewReminder() {
    var text;
    try { text = cleanText(C.reminderText(state, cur().p.id)); }
    catch (e) { return '<div class="alert info">' + esc(e.message) + '</div>'; }
    return '<pre class="invoice">' + esc(text) + '</pre>' +
      '<button class="btn" onclick="App.shareReminder(\'' + cur().p.id + '\')">مشاركة التذكير يدويًا</button>' +
      '<p class="muted small">أنت من يختار التطبيق والشخص ويرسل؛ دفتر البقالة لا يرسل شيئًا بنفسه.</p>';
  }

  /* ---------- الأصناف ---------- */
  function itemsHtml(query) {
    var items;
    try { items = C.searchItems(state, query || ''); } catch (e) { return emptyBox(e.message); }
    if (!items.length) return emptyBox(query ? 'لا صنف بهذا الاسم أو الباركود.' : 'لا أصناف بعد. أضف أول صنف.');
    return items.map(function (i) {
      var low = i.quantity <= i.lowStockThreshold;
      return '<button class="list-item" onclick="App.openItem(\'' + i.id + '\')"><span class="main">' +
        '<span class="title">' + esc(i.name) + '</span>' + (low ? ' <span class="pill amber">ناقص</span>' : '') +
        '<br><span class="meta">بقي ' + qty(i.quantity) + ' ' + esc(i.unit) + ' · بيع ' + num(i.salePrice) +
        ' · شراء ' + num(i.purchasePrice) + (i.barcode ? ' · ' + esc(i.barcode) : '') + '</span></span>' +
        '<span class="amount' + (low ? ' bad' : '') + '">' + qty(i.quantity) + '</span></button>';
    }).join('');
  }
  function viewItems() {
    return '<input class="search" id="item-search" type="search" placeholder="ابحث بالاسم أو اكتب الباركود…" ' +
      'oninput="App.filterItemList(this.value)"><div id="item-list">' + itemsHtml('') + '</div>' +
      '<button class="btn" onclick="App.go(\'itemForm\')">+ صنف جديد</button>' +
      '<button class="btn plain" onclick="App.go(\'lowStock\')">قائمة النواقص</button>';
  }
  function viewItem() {
    var i = C.getItem(state, cur().p.id);
    var h = '<div class="card"><div class="muted">في المخزون</div>' +
      '<div style="font-size:1.7rem;font-weight:900;color:#0b4f36">' + qty(i.quantity) + ' ' + esc(i.unit) + '</div>' +
      kv('الاسم', esc(i.name)) + kv('سعر البيع', money(i.salePrice)) +
      kv('آخر سعر شراء', money(i.purchasePrice)) + kv('حد تنبيه النقص', qty(i.lowStockThreshold) + ' ' + esc(i.unit)) +
      kv('الباركود', esc(i.barcode || '—')) + kv('تاريخ الانتهاء', esc(i.expiryDate || '—')) +
      (i.note ? kv('ملاحظة', esc(i.note)) : '') + '</div>';
    h += '<button class="btn" onclick="App.go(\'adjust\',{id:\'' + i.id + '\'})">جرد: تصحيح الكمية المعدودة</button>' +
      '<button class="btn plain" onclick="App.go(\'itemForm\',{id:\'' + i.id + '\'})">تعديل الصنف والأسعار</button>' +
      '<p class="muted small">الكمية لا تتغير من التعديل؛ تتغير بالبيع والشراء والمرتجع والجرد الموثق فقط.</p>';
    return h;
  }
  function viewItemForm() {
    var i = cur().p.id ? C.getItem(state, cur().p.id) : null;
    var h = textField('f-name', 'اسم الصنف *', i && i.name) +
      '<div class="fields"><div>' + textField('f-unit', 'الوحدة', i ? i.unit : 'حبة') + '</div>' +
      '<div>' + textField('f-barcode', 'الباركود <span class="hint">(اختياري)</span>', i && i.barcode, 'inputmode="numeric" dir="ltr"') + '</div></div>' +
      '<div class="fields"><div>' + moneyField('f-buy', 'سعر الشراء (ريال)', i ? i.purchasePrice : '') + '</div>' +
      '<div>' + moneyField('f-sell', 'سعر البيع (ريال)', i ? i.salePrice : '') + '</div></div>';
    if (!i) h += '<label for="f-quantity">الكمية الموجودة الآن</label>' +
      '<input id="f-quantity" type="number" inputmode="decimal" step="any" min="0">';
    h += '<label for="f-low">نبّهني إذا وصلت الكمية إلى</label>' +
      '<input id="f-low" type="number" inputmode="decimal" step="any" min="0" value="' + (i ? qty(i.lowStockThreshold) : '') + '">' +
      '<label for="f-expiry">تاريخ الانتهاء <span class="hint">(اختياري، واحد للصنف)</span></label>' +
      '<input id="f-expiry" type="date" value="' + esc(i && i.expiryDate || '') + '">' +
      textField('f-note2', 'ملاحظة', i && i.note) +
      '<button class="btn" onclick="App.submitItem(' + (i ? "'" + i.id + "'" : 'null') + ')">' +
      (i ? 'حفظ التعديل' : 'إضافة الصنف') + '</button>';
    return h;
  }
  function viewAdjust() {
    var i = C.getItem(state, cur().p.id);
    return '<div class="card">' + kv('الصنف', esc(i.name)) +
      kv('المسجل في الدفتر', qty(i.quantity) + ' ' + esc(i.unit)) + '</div>' +
      '<label for="f-counted">الكمية التي عددتها بنفسك *</label>' +
      '<input id="f-counted" type="number" inputmode="decimal" step="any" min="0">' +
      '<label for="f-reason">السبب *</label><input id="f-reason" type="text" placeholder="مثال: جرد آخر الشهر، أو هالك">' +
      dateField('f-date', 'تاريخ الجرد') +
      '<button class="btn" onclick="App.submitAdjust(\'' + i.id + '\')">تأكيد الجرد</button>' +
      '<p class="muted small">تسوية الجرد موثقة في سجل التدقيق، ولا تدخل الربح التقديري.</p>';
  }
  function lowStockText() {
    var list = C.lowStockItems(state);
    var lines = [(state.shop.name || 'البقالة') + ' — قائمة النواقص ' + today(), '----------------'];
    list.forEach(function (i) {
      lines.push(i.name + ' — بقي ' + qty(i.quantity) + ' ' + i.unit + ' (حد التنبيه ' + qty(i.lowStockThreshold) + ')');
    });
    return lines.join('\n');
  }
  function viewLowStock() {
    var list = C.lowStockItems(state);
    if (!list.length) return '<div class="alert info">لا نواقص الآن؛ كل صنف فوق حد تنبيهه.</div>';
    return list.map(function (i) {
      return '<button class="list-item" onclick="App.openItem(\'' + i.id + '\')"><span class="main">' +
        '<span class="title">' + esc(i.name) + '</span><br><span class="meta">حد التنبيه ' + qty(i.lowStockThreshold) +
        ' ' + esc(i.unit) + ' · آخر شراء ' + money(i.purchasePrice) + '</span></span>' +
        '<span class="amount bad">بقي ' + qty(i.quantity) + '</span></button>';
    }).join('') +
      '<button class="btn" onclick="App.shareLowStock()">مشاركة القائمة يدويًا</button>' +
      '<button class="btn secondary" onclick="App.exportLowStock()">تصدير القائمة ملفًا نصيًا</button>' +
      '<button class="btn plain" onclick="App.newPurchase()">📥 شراء جديد</button>';
  }

  /* ---------- الموردون والمشتريات ---------- */
  function viewSuppliers() {
    var list = C.listSuppliers(state);
    var h = list.length ? list.map(function (s) {
      return '<button class="list-item" onclick="App.openSupplier(\'' + s.id + '\')"><span class="main">' +
        '<span class="title">' + esc(s.name) + '</span><br><span class="meta">' + esc(s.phone || 'بلا رقم هاتف') +
        '</span></span><span class="amount' + (s.balance ? ' bad' : '') + '">' +
        (s.balance ? money(s.balance) : 'مسدد ✓') + '</span></button>';
    }).join('') : emptyBox('لا موردين بعد.');
    return '<button class="btn big-btn" onclick="App.go(\'manualPurchase\')">🚚 شراء بالمبلغ فقط</button>' + h +
      '<button class="btn plain" onclick="App.go(\'supplierForm\')">+ مورد جديد ببيانات أكثر</button>' +
      '<button class="btn plain" onclick="App.go(\'purchases\')">سجل شراء الأصناف</button>';
  }
  function viewSupplier() {
    var st = C.supplierStatement(state, cur().p.id);
    var s = st.supplier;
    var h = '<div class="card"><div class="muted">المستحق للمورد</div>' +
      '<div style="font-size:1.7rem;font-weight:900;color:' + (st.balance ? '#9a3b12' : '#0b7a4d') + '">' + money(st.balance) + '</div>' +
      kv('الاسم', esc(s.name)) + kv('الهاتف', esc(s.phone || '—')) +
      kv('رصيد افتتاحي', money(s.openingBalance)) + (s.note ? kv('ملاحظة', esc(s.note)) : '') + '</div>';
    h += '<button class="btn" onclick="App.go(\'manualPurchase\',{supplierId:\'' + s.id + '\'})">🚚 شراء بالمبلغ فقط</button>' +
      '<button class="btn plain" onclick="App.newPurchase(\'' + s.id + '\')">شراء بالأصناف</button>';
    if (st.balance > 0) h += '<button class="btn secondary" onclick="App.go(\'supplierPayment\',{id:\'' + s.id + '\'})">دفعة للمورد</button>';
    h += '<button class="btn plain" onclick="App.go(\'supplierForm\',{id:\'' + s.id + '\'})">تعديل بيانات المورد</button>' +
      '<h2>كشف الحركات</h2>' + statementHtml(st.entries, 'المستحق');
    return h;
  }
  function viewSupplierForm() {
    var s = cur().p.id ? C.getSupplier(state, cur().p.id) : null;
    return textField('f-name', 'اسم المورد *', s && s.name) +
      textField('f-phone', 'رقم الهاتف', s && s.phone, 'inputmode="tel" dir="ltr"') +
      moneyField('f-opening', 'مستحق سابق قبل التطبيق (ريال)', s ? s.openingBalance : '') +
      textField('f-note2', 'ملاحظة', s && s.note) +
      '<button class="btn" onclick="App.submitSupplier(' + (s ? "'" + s.id + "'" : 'null') + ')">' +
      (s ? 'حفظ التعديل' : 'إضافة المورد') + '</button>';
  }
  function viewSupplierPayment() {
    var s = C.getSupplier(state, cur().p.id);
    return '<div class="card">' + kv('المورد', esc(s.name)) + kv('المستحق له', money(s.balance), 'big') + '</div>' +
      moneyField('f-amount', 'مبلغ الدفعة (ريال) *') +
      '<button class="btn plain" onclick="document.getElementById(\'f-amount\').value=' + s.balance + '">تسديد الكل (' + money(s.balance) + ')</button>' +
      dateField('f-date', 'تاريخ الدفعة') + noteField() +
      '<button class="btn" onclick="App.submitSupplierPayment(\'' + s.id + '\')">تأكيد الدفعة</button>';
  }
  function freshBuy(supplierId) {
    return { supplierId: supplierId || '', lines: [], paid: '', date: today(), note: '' };
  }
  function buyTotal() {
    var t = 0;
    buyCart.lines.forEach(function (l) {
      var q = Number(l.quantity), c = Number(l.unitCost);
      if (isFinite(q) && isFinite(c)) t += Math.round(q * c);
    });
    var paid = /^\d+$/.test(String(buyCart.paid)) ? Number(buyCart.paid) : 0;
    return { total: t, paid: paid, remaining: t - paid };
  }
  function buyLinesHtml() {
    if (!buyCart.lines.length) return emptyBox('لا أصناف في الشراء بعد. اضغط أي صنف فوق لإضافته.');
    return buyCart.lines.map(function (l, idx) {
      var i = C.getItem(state, l.itemId);
      return '<div class="line-card"><div class="head"><span class="title">' + esc(i.name) + '</span>' +
        '<span class="muted small">عندك ' + qty(i.quantity) + ' ' + esc(i.unit) + '</span>' +
        '<button class="remove-btn" aria-label="حذف السطر" onclick="App.removeLine(\'buy\',' + idx + ')">✕</button></div>' +
        '<div class="fields3"><div><label>الكمية</label><input id="buy-qty-' + idx + '" type="number" inputmode="decimal" step="any" min="0" value="' +
        esc(l.quantity) + '" oninput="App.lineField(\'buy\',' + idx + ',\'quantity\',this.value)"></div>' +
        '<div><label>تكلفة الوحدة</label><input id="buy-cost-' + idx + '" type="number" inputmode="numeric" step="1" min="0" value="' +
        esc(l.unitCost) + '" oninput="App.lineField(\'buy\',' + idx + ',\'unitCost\',this.value)"></div>' +
        '<div><label>سعر بيع جديد؟</label><input id="buy-sell-' + idx + '" type="number" inputmode="numeric" step="1" min="0" placeholder="' +
        num(i.salePrice) + '" value="' + esc(l.salePrice) + '" oninput="App.lineField(\'buy\',' + idx + ',\'salePrice\',this.value)"></div></div>' +
        '<div class="line-total" id="buy-total-' + idx + '">' + money(Math.round((Number(l.quantity) || 0) * (Number(l.unitCost) || 0))) + '</div></div>';
    }).join('');
  }
  function buyTotalsHtml() {
    var t = buyTotal();
    return '<div class="total-box">' + kv('إجمالي الشراء', money(t.total), 'big') +
      kv('المدفوع الآن', money(t.paid)) + kv('يبقى للمورد', money(t.remaining), 'big') + '</div>';
  }
  function viewPurchase() {
    if (!buyCart) buyCart = freshBuy(cur().p.supplierId);
    var suppliers = C.listSuppliers(state);
    if (!suppliers.length) return '<div class="alert warn">الشراء يحتاج موردًا أولًا.</div>' +
      '<button class="btn" onclick="App.go(\'supplierForm\',{thenPurchase:1})">+ أضف موردًا</button>';
    var h = '<label for="buy-supplier">المورد *</label><select id="buy-supplier" onchange="App.buyField(\'supplierId\',this.value)">' +
      '<option value="">اختر المورد…</option>' + suppliers.map(function (s) {
        return '<option value="' + s.id + '"' + (buyCart.supplierId === s.id ? ' selected' : '') + '>' +
          esc(s.name) + (s.balance ? ' — له ' + money(s.balance) : '') + '</option>';
      }).join('') + '</select>';
    h += '<h2>أضف الأصناف المشتراة</h2><input class="search" id="buy-search" type="search" placeholder="ابحث بالاسم أو الباركود…" ' +
      'oninput="App.filterItems(this.value,\'buy\')"><div id="item-results">' + itemResultsHtml('', 'buy') + '</div>';
    h += '<h2>الشراء (' + buyCart.lines.length + ' صنف)</h2><div id="buy-lines">' + buyLinesHtml() + '</div>';
    h += '<label for="buy-paid">المدفوع الآن (ريال)</label>' +
      '<input id="buy-paid" type="number" inputmode="numeric" step="1" min="0" value="' + esc(buyCart.paid) +
      '" oninput="App.buyField(\'paid\',this.value)">';
    h += '<div id="buy-totals">' + buyTotalsHtml() + '</div>';
    h += dateField('buy-date', 'تاريخ الشراء', buyCart.date);
    h += '<label for="buy-note">ملاحظة <span class="hint">(اختيارية)</span></label><input id="buy-note" type="text" value="' + esc(buyCart.note) + '">';
    h += '<button class="btn" id="buy-review" onclick="App.reviewPurchase()">مراجعة وتأكيد الشراء</button>' +
      '<p class="muted small">الشراء المسجل لا يُلغى في هذه النسخة؛ راجع الأرقام قبل التأكيد، والتصحيح بعدها بجرد موثق.</p>';
    return h;
  }
  function viewPurchases() {
    var list = C.listPurchases(state);
    if (!list.length) return emptyBox('لا مشتريات مسجلة بعد.') +
      '<button class="btn" onclick="App.newPurchase()">شراء جديد</button>';
    return list.map(function (p) {
      return '<button class="list-item" onclick="App.go(\'purchaseDetail\',{id:\'' + p.id + '\'})"><span class="main">' +
        '<span class="title">' + esc(C.getSupplier(state, p.supplierId).name) + '</span><br><span class="meta">' +
        esc(humanDate(p.date)) + ' · ' + p.lines.length + ' صنف' +
        (p.total - p.paid > 0 ? ' · بقي ' + money(p.total - p.paid) : ' · مسدد عند الشراء') +
        '</span></span><span class="amount">' + money(p.total) + '</span></button>';
    }).join('');
  }
  function viewPurchaseDetail() {
    var p = C.listPurchases(state).filter(function (x) { return x.id === cur().p.id; })[0];
    if (!p) return emptyBox('لم يُوجد هذا الشراء.');
    var h = '<div class="card">' + kv('التاريخ', esc(humanDate(p.date))) +
      kv('المورد', esc(C.getSupplier(state, p.supplierId).name)) +
      (p.note ? kv('ملاحظة', esc(p.note)) : '') + '</div><h2>الأصناف</h2>';
    h += p.lines.map(function (l) {
      return '<div class="card"><b>' + esc(l.name) + '</b><div class="muted">' + qty(l.quantity) + ' ' + esc(l.unit) +
        ' × ' + num(l.unitCost) + ' = ' + money(l.lineTotal) + '</div></div>';
    }).join('');
    h += '<div class="total-box">' + kv('الإجمالي', money(p.total), 'big') +
      kv('المدفوع عند الشراء', money(p.paid)) + kv('متبقي هذا الشراء', money(p.total - p.paid)) + '</div>' +
      '<p class="muted small">لا إلغاء للشراء في هذه النسخة؛ صحّح الكمية بجرد موثق من شاشة الصنف.</p>';
    return h;
  }

  /* ---------- المصروفات والإغلاق ---------- */
  function viewExpenses() {
    var list = C.listExpenses(state);
    var h = list.length ? list.map(function (e) {
      return '<div class="card" style="display:flex;gap:10px;align-items:center"><span style="flex:1;min-width:0">' +
        '<b>' + esc(e.category) + '</b><br><span class="muted small">' + esc(humanDate(e.date)) +
        (e.note ? ' · ' + esc(e.note) : '') + '</span></span><b style="color:#9a3b12">' + money(e.amount) + '</b></div>';
    }).join('') : emptyBox('لا مصروفات مسجلة بعد.');
    return '<button class="btn" onclick="App.go(\'expenseForm\')">+ مصروف جديد</button>' + h;
  }
  function viewExpenseForm() {
    var cats = ['إيجار', 'كهرباء وماء', 'مواصلات', 'أكياس وتغليف', 'اتصالات', 'صيانة'];
    return bigMoneyField('f-amount', 'المبلغ (ريال)') +
      '<label for="f-category">على ماذا؟</label>' +
      '<input id="f-category" type="text" list="expense-cats" placeholder="مثال: كهرباء">' +
      '<datalist id="expense-cats">' + cats.map(function (c) { return '<option value="' + c + '">'; }).join('') + '</datalist>' +
      optionalDate('f-date', noteField()) +
      '<button class="btn big-btn" onclick="App.submitExpense()">احفظ المصروف</button>';
  }
  function closingPreview(date) {
    var closings = C.listClosings(state);
    var last = closings.length ? closings[0] : null;
    var from = last ? C.addDays(last.date, 1) : null;
    var flow = C.cashFlow(state, { from: from || undefined, to: date });
    return { last: last, from: from, flow: flow, opening: last ? last.countedCash : 0 };
  }
  function pastClosingsHtml() {
    var closings = C.listClosings(state);
    if (!closings.length) return '';
    return '<h2>الإغلاقات السابقة</h2>' + closings.map(function (c) {
      return '<div class="card"><b>' + esc(humanDate(c.date)) + '</b> <span class="muted small">' +
        (c.periodFrom ? ' · من ' + c.periodFrom : ' · من البداية') + '</span>' +
        kv('المتوقع / المعدود', num(c.expectedCash) + ' / ' + num(c.countedCash)) +
        kv('الفرق', (c.difference === 0 ? 'لا فرق ✓' : money(c.difference))) +
        (c.note ? kv('ملاحظة', esc(c.note)) : '') + '</div>';
    }).join('') +
    '<button class="btn danger" onclick="App.reopenClosing()">إعادة فتح آخر إغلاق</button>' +
    '<p class="muted small">إعادة الفتح تحذف آخر إغلاق وتُوثق في سجل التدقيق، لتصحيح خطأ فقط.</p>';
  }
  function viewClosing() {
    var date = cur().p.date || today();
    var done = C.listClosings(state);
    if (done.length && date <= done[0].date) {
      return '<div class="alert info">الفترة حتى ' + esc(done[0].date) +
        ' مغلقة. اختر تاريخًا بعدها لإغلاق جديد، أو أعد فتح آخر إغلاق لتصحيح خطأ.</div>' +
        '<label for="close-date">تاريخ الإغلاق</label>' +
        '<input id="close-date" type="date" value="' + esc(date) + '" onchange="App.closingDate(this.value)">' +
        pastClosingsHtml();
    }
    var pv;
    try { pv = closingPreview(date); }
    catch (e) { return '<div class="alert error">' + esc(e.message) + '</div>'; }
    var f = pv.flow;
    var h = '<p class="muted">عدّ النقد في الدرج بنفسك، والدفتر يقارنه بما يجب أن يكون. الإغلاق يغطي ' +
      (pv.from ? 'من ' + pv.from + ' حتى ' + date : 'كل الحركات حتى ' + date) +
      '، وبعده لا تُسجل حركة في هذه الفترة حتى إعادة الفتح.</p>';
    h += '<label for="close-date">تاريخ الإغلاق</label>' +
      '<input id="close-date" type="date" value="' + esc(date) + '" onchange="App.closingDate(this.value)">';
    h += '<div class="card"><h2 style="margin-top:0">نقد الفترة الفعلي</h2>' +
      kv('نقد من المبيعات', money(f.cashFromSales)) + kv('قبض ديون', money(f.customerPayments)) +
      kv('كل الداخل', money(f.cashIn)) + kv('مرتجعات نقدية', money(f.returnRefunds)) +
      kv('إلغاءات نقدية', money(f.cancellationRefunds)) + kv('مدفوع مشتريات', money(f.purchasePayments)) +
      kv('دفعات موردين', money(f.supplierPayments)) + kv('مصروفات', money(f.expenses)) +
      kv('كل الخارج', money(f.cashOut)) + '</div>';
    h += moneyField('close-opening', 'نقد بداية الفترة <span class="hint">افتراضيًا معدود الإغلاق السابق؛ عدّله إن سحبت نقدًا</span>', pv.opening);
    h += '<div id="close-expected"></div>';
    h += moneyField('close-counted', 'النقد الذي عددته في الدرج *');
    h += '<div id="close-diff"></div>' + noteField('close-note');
    h += '<button class="btn" id="close-submit" onclick="App.submitClosing()">إغلاق الفترة</button>';
    h += pastClosingsHtml();
    setTimeout(function () { App.closingLive(); }, 0);
    return h;
  }

  /* ---------- التقارير ---------- */
  function viewReports() {
    var p = cur().p;
    var from = p.from !== undefined ? p.from : C.addDays(today(), -29);
    var to = p.to !== undefined ? p.to : today();
    var r;
    try { r = C.periodReport(state, { from: from || undefined, to: to || undefined }); }
    catch (e) { return '<div class="alert error">' + esc(e.message) + '</div>' + reportForm(from, to); }
    var h = reportForm(from, to);
    h += '<div class="btn-row">' +
      '<button class="btn plain" onclick="App.reportPreset(0)">اليوم</button>' +
      '<button class="btn plain" onclick="App.reportPreset(6)">٧ أيام</button>' +
      '<button class="btn plain" onclick="App.reportPreset(29)">٣٠ يومًا</button></div>';
    var mDebt = Number(r.manualDebtTotal) || 0;
    var mCash = Number(r.manualCashSalesTotal) || 0;
    var mSales = r.manualSalesTotal != null ? Number(r.manualSalesTotal) || 0 : mDebt + mCash;
    var mPurchases = Number(r.manualPurchasesTotal) || 0;
    var mCount = Number(r.manualEntriesCount) || 0;
    var hasItemSales = (r.salesCount || 0) > 0 || (r.returnsCount || 0) > 0;
    if (mCount > 0 || mSales > 0 || mPurchases > 0) {
      h += '<h2>بيعك بالمبلغ فقط</h2><div class="card">' +
        kv('ديون سجلتها بالمبلغ', money(mDebt)) +
        kv('بيع نقدي بالمبلغ', money(mCash)) +
        kv('مجموع بيع المبلغ فقط', money(mSales), 'big') +
        (mPurchases ? kv('شراء من موردين بالمبلغ', money(mPurchases)) : '') +
        kv('عدد الحركات', mCount) + '</div>' +
        '<div class="alert warn">هذه مبيعات بالمبلغ فقط: تكلفتها غير معروفة، لذلك لا تدخل في الربح التقديري.</div>';
    }
    if (hasItemSales) {
      h += '<div class="total-box"><div class="k" style="color:#cfe5da">ربح بيع الأصناف التقديري</div>' +
        '<div style="font-size:1.7rem;font-weight:900">' + money(r.estimatedProfit) + '</div>' +
        '<div class="small" style="color:#cfe5da">صافي مبيعات الأصناف ' + num(r.netSales) + '، ناقص تكلفة المباع ' +
        num(r.costOfGoodsSold) + '، ناقص المصروفات ' + num(r.expensesTotal) + '</div></div>';
      h += '<p class="muted small">' + (mSales > 0
        ? 'هذا ليس ربح المحل كله: بيع المبلغ فقط خارج هذا الرقم لأن تكلفته غير معروفة، والمصروفات كلها محسوبة هنا. '
        : '') + 'تقديري وليس محاسبة قانونية: بلا ضرائب أو إهلاك، والتكلفة آخر سعر شراء وقت البيع، وتسويات الجرد والهالك خارج الربح.</p>';
      h += '<h2>مبيعات الأصناف في الفترة</h2><div class="card">' +
        kv('قبل الخصم', money(r.grossSales)) + kv('الخصومات', money(r.discounts)) +
        kv('إجمالي البيعات السارية', money(r.salesTotal)) +
        kv('منها نقدي / آجل', num(r.cashSalesTotal) + ' / ' + num(r.creditSalesTotal)) +
        kv('صافي المرتجعات', money(r.returnsNet)) + kv('صافي مبيعات الأصناف', money(r.netSales), 'big') +
        kv('عدد البيعات / المرتجعات', r.salesCount + ' / ' + r.returnsCount) +
        kv('شراء الأصناف', money(r.purchasesTotal)) + '</div>';
    } else if (mSales > 0) {
      h += '<div class="alert info">لا رقم ربح هنا، وبصدق: سجّلت المبالغ فقط، فالتكلفة غير معروفة، وأي رقم ربح سيكون تخمينًا. ما تعرفه يقينًا هو بيعك ونقدك وديونك في هذه الصفحة.</div>';
    }
    h += '<h2>النقد الفعلي في الفترة</h2><div class="card">' +
      kv('نقد من المبيعات', money(r.cashFromSales)) + kv('قبض ديون', money(r.customerPayments)) +
      kv('كل الداخل', money(r.cashIn)) + kv('كل الخارج', money(r.cashOut)) +
      kv('صافي النقد', money(r.netCash), 'big') + '</div>' +
      '<p class="muted small">أرقام النقد حركات فعلية في الدرج؛ الديون التي لم تُقبض ليست نقدًا بعد.</p>';
    h += '<h2>الحسابات في نهاية الفترة</h2><div class="grid2">' +
      stat('ديون الزبائن', r.customerDebtsAtEnd, r.customerDebtsAtEnd > 0) +
      stat('للموردين', r.supplierDuesAtEnd, r.supplierDuesAtEnd > 0) + '</div>';
    if (r.topDebts.length) h += '<h2>أكبر الديون</h2>' + r.topDebts.map(function (c) {
      return '<button class="list-item" onclick="App.openCustomer(\'' + c.customerId + '\')"><span class="main">' +
        '<span class="title">' + esc(c.name) + '</span><br><span class="meta">' + esc(c.phone || 'بلا رقم') +
        '</span></span><span class="amount bad">' + money(c.balance) + '</span></button>';
    }).join('');
    if (r.supplierDues.length) h += '<h2>المستحق للموردين</h2>' + r.supplierDues.map(function (s) {
      return '<button class="list-item" onclick="App.openSupplier(\'' + s.supplierId + '\')"><span class="main">' +
        '<span class="title">' + esc(s.name) + '</span></span><span class="amount bad">' + money(s.balance) + '</span></button>';
    }).join('');
    h += r.topItems.length ? '<h2>الأصناف الأكثر مبيعًا</h2>' : '';
    h += r.topItems.length ? r.topItems.map(function (i) {
      return '<div class="card"><b>' + esc(i.name) + '</b><div class="muted">صافي الكمية ' + qty(i.netQuantity) +
        ' ' + esc(i.unit) + ' (بيع ' + qty(i.soldQuantity) + ' − مرتجع ' + qty(i.returnedQuantity) +
        ')<br>مبيعات الصنف قبل الخصم ' + money(i.grossRevenue) + '</div></div>';
    }).join('') : '';
    return h;
  }
  function reportForm(from, to) {
    return '<div class="fields"><div><label for="rep-from">من</label><input id="rep-from" type="date" value="' + esc(from || '') + '"></div>' +
      '<div><label for="rep-to">إلى</label><input id="rep-to" type="date" value="' + esc(to || '') + '"></div></div>' +
      '<button class="btn secondary" id="report-apply" onclick="App.applyReport()">اعرض الفترة</button>';
  }

  /* ---------- المزيد والإعدادات ---------- */
  function menuBtn(ico, title, meta, onclick) {
    return '<button class="menu-btn" onclick="' + onclick + '"><span class="ico">' + ico + '</span><span>' +
      esc(title) + '<span class="meta">' + esc(meta) + '</span></span></button>';
  }
  function viewMore() {
    var h = '<p class="muted">شغلك اليومي كله في الرئيسية. هنا ما تحتاجه أحيانًا فقط.</p>' +
      '<h2>الموردون والشراء</h2>' +
      menuBtn('🚚', 'شراء بالمبلغ فقط', 'بضاعة وصلتك: المبلغ وما دفعته', "App.go('manualPurchase')") +
      menuBtn('📒', 'الموردون', 'ما لهم عندك ودفعاتك لهم', "App.go('suppliers')") +
      '<h2>حساباتك</h2>' +
      menuBtn('📊', 'التقارير', 'بيعك ونقدك وديونك لأي فترة', "App.go('reports')") +
      menuBtn('🧾', 'المصروفات', 'كل ما صرفته', "App.go('expenses')") +
      menuBtn('🧮', 'إغلاق اليوم والصندوق', 'قارن نقد الدرج بالدفتر', "App.go('closing')") +
      '<h2>إن كنت تسجّل الأصناف <span class="hint">(اختياري)</span></h2>' +
      menuBtn('🛒', 'بيع بالأصناف', 'أصناف وكميات وخصم وفاتورة', "App.go('sale')") +
      menuBtn('📦', 'الأصناف والمخزون', 'الأسعار والكميات والجرد', "App.go('items')") +
      menuBtn('📥', 'شراء بالأصناف', 'أدخل بضاعة صنفًا صنفًا', 'App.newPurchase()') +
      menuBtn('⚠️', 'النواقص', 'ما قارب يخلص', "App.go('lowStock')") +
      menuBtn('🗂️', 'سجل مبيعات الأصناف', 'مرتجع أو إلغاء بيع خاطئ', "App.go('sales')") +
      menuBtn('📋', 'سجل شراء الأصناف', 'كل طلبية ومدفوعها ومتبقيها', "App.go('purchases')") +
      '<h2>الدفتر</h2>' +
      menuBtn('💾', 'النسخة الاحتياطية والتصدير', 'احفظ دفترك خارج الهاتف', "App.go('backup')") +
      menuBtn('🏪', 'بيانات المحل', 'الاسم والمالك والهاتف والعنوان', "App.go('settings')") +
      menuBtn('🕘', 'سجل التدقيق', 'كل عملية موثقة بتاريخها', "App.go('audit')") +
      menuBtn('ℹ️', 'عن التطبيق وحدوده', 'ما يفعله وما لا يفعله بصدق', "App.go('about')");
    if (state.demo) h += '<button class="btn danger" onclick="App.deleteDemo()">حذف البيانات التجريبية</button>';
    return h;
  }
  function viewSettings() {
    var s = state.shop;
    return textField('s-name', 'اسم المحل', s.name) + textField('s-owner', 'اسم المالك', s.owner) +
      textField('s-phone', 'رقم الهاتف', s.phone, 'inputmode="tel" dir="ltr"') +
      textField('s-address', 'العنوان', s.address) +
      '<div class="card">' + kv('العملة', 'ريال يمني (YER) فقط') + kv('بداية الدفتر', esc(state.createdDate)) + '</div>' +
      '<button class="btn" onclick="App.submitShop()">حفظ بيانات المحل</button>';
  }
  function viewAudit() {
    var list = C.listAuditLog(state);
    if (!list.length) return emptyBox('لا عمليات موثقة بعد.');
    return '<p class="muted small">الأحدث أولًا. لا تُحذف سجلات مالية؛ التصحيح بمرتجع أو إلغاء موثق أو جرد.</p>' +
      '<div class="card">' + list.slice(0, 300).map(function (a) {
        return '<div class="entry"><span class="main"><b>' + esc(cleanText(a.summary)) + '</b><br>' +
          '<span class="muted small">' + esc(humanDate(a.date)) +
          '</span></span>' + (a.amount != null ? '<span class="amt">' + num(a.amount) + '</span>' : '') + '</div>';
      }).join('') + '</div>' +
      (list.length > 300 ? '<p class="muted small">يُعرض أحدث ٣٠٠ سجل من ' + list.length + '.</p>' : '');
  }
  var CSV_LABELS = { customers: 'الزبائن', items: 'الأصناف', sales: 'المبيعات',
    expenses: 'المصروفات', suppliers: 'الموردون', purchases: 'المشتريات' };
  function viewBackup() {
    var h = '<div class="alert warn">بياناتك على هذا الهاتف فقط، بلا سحابة. حذف التطبيق أو ضياع الهاتف يضيع الدفتر إن لم تحفظ نسخة خارجه. خذ نسخة كل أسبوع على الأقل.</div>';
    h += '<button class="btn" onclick="App.exportBackup()">💾 تصدير نسخة احتياطية كاملة</button>' +
      '<button class="btn secondary" onclick="App.startImport()">استعادة نسخة احتياطية</button>' + importFileInput() +
      '<p class="muted small">الاستعادة تستبدل الدفتر الحالي كله بعد فحص الملف وتأكيدك الصريح. النسخة ملف JSON مكشوف غير مشفر؛ احفظه في مكان آمن.</p>';
    h += '<h2>تصدير CSV لإكسل</h2>' + C.CSV_TYPES.map(function (k) {
      return '<button class="menu-btn" onclick="App.exportCsv(\'' + k + '\')"><span class="ico">📄</span><span>' +
        esc(CSV_LABELS[k] || k) + '<span class="meta">ملف CSV بعناوين عربية</span></span></button>';
    }).join('');
    return h;
  }
  function viewAbout() {
    var version = bridge ? (bridge.appVersion() || 'غير معروف') : 'متصفح محلي للاختبار';
    return '<div class="card">' + kv('التطبيق', 'دفتر البقالة') + kv('الإصدار', esc(version)) +
      kv('الإنترنت', 'لا يحتاجه ولا يطلبه') + kv('البيانات', 'على هذا الجهاز فقط') + '</div>' +
      '<h2>ما يفعله</h2><div class="card">الأصل هو دفترك الورقي: دين وبيع نقدي وشراء ومصروف بالمبلغ فقط. وإن أردت أكثر، ففي «المزيد» بيع نقدي وآجل متعدد الأصناف، ديون زبائن بحد اختياري وكشوف، مخزون ونواقص وانتهاء وجرد، موردون ومشتريات ودفعات، مصروفات، إغلاق صندوق، تقارير فترة، سجل تدقيق، ونسخة احتياطية وCSV بيدك.</div>' +
      '<h2>حدوده بصدق</h2><div class="card">عملة واحدة (ريال يمني) ودفتر واحد ومستخدم واحد. لا حذف أو تعديل لفواتير مسجلة، ولا إلغاء شراء، ولا دفعات مخصصة لفاتورة، ولا دفع مسبق فوق الدين، ولا وحدات متعددة للصنف، وتاريخ انتهاء واحد للصنف لا لكل دفعة. مبيعات المبلغ فقط تكلفتها غير معروفة فلا تدخل الربح التقديري، والتكلفة آخر سعر شراء لا متوسط مرجح، والربح تقديري تشغيلي لا محاسبة قانونية، وتسويات الجرد خارجه. لا مزامنة ولا شبكة ولا تشفير، والنسخة الاحتياطية JSON مكشوفة. الباركود يُكتب أو يُلصق نصًا؛ لا مسح بالكاميرا في هذه النسخة.</div>' +
      '<div class="alert warn">لا نسخ سحابي تلقائي: نسختك اليدوية من شاشة النسخة الاحتياطية هي حمايتك الوحيدة عند ضياع الهاتف.</div>';
  }

  /* ---------- الاستيراد ---------- */
  function receiveImport(text) {
    var imported;
    try { imported = C.parseBackup(text); if (C.migrateState) C.migrateState(imported); C.validateState(imported); }
    catch (e) { showError(e); return; }
    pendingImport = imported;
    var summary = '<div class="card">' + kv('المحل في النسخة', esc(imported.shop.name || 'بلا اسم')) +
      kv('زبائن / أصناف / موردون', imported.customers.length + ' / ' + imported.items.length + ' / ' + imported.suppliers.length) +
      kv('مبيعات / مشتريات', imported.sales.length + ' / ' + imported.purchases.length) +
      kv('تجريبية؟', imported.demo ? 'نعم' : 'لا') + '</div>';
    if (state) {
      summary += '<div class="alert error">هذا يستبدل دفترك الحالي (' + esc(state.shop.name || 'بلا اسم') + '، ' +
        state.sales.length + ' بيع) كله، ولا تراجع بعدها إلا بنسخة أخرى. صدّر نسخة حالية أولًا إن شككت.</div>';
    }
    confirmModal('استعادة النسخة الاحتياطية؟', summary, 'نعم، استبدل الدفتر', true, function () {
      var s = pendingImport; pendingImport = null;
      adoptState(s, 'تمت استعادة النسخة الاحتياطية وحفظها.');
    });
  }

  /* ---------- الرسم ---------- */
  var VIEWS = {
    home: viewHome, manualDebt: viewManualDebt, manualCash: viewManualCash,
    manualPurchase: viewManualPurchase, sale: viewSale, sales: viewSales, saleDetail: viewSaleDetail,
    invoice: viewInvoice, ret: viewReturn, cancelSale: viewCancelSale,
    customers: viewCustomers, customer: viewCustomer, customerForm: viewCustomerForm,
    payment: viewPayment, reminder: viewReminder, pickCustomer: viewPickCustomer,
    items: viewItems, item: viewItem, itemForm: viewItemForm, adjust: viewAdjust,
    lowStock: viewLowStock, suppliers: viewSuppliers, supplier: viewSupplier,
    supplierForm: viewSupplierForm, supplierPayment: viewSupplierPayment,
    purchase: viewPurchase, purchases: viewPurchases, purchaseDetail: viewPurchaseDetail,
    expenses: viewExpenses, expenseForm: viewExpenseForm, closing: viewClosing,
    reports: viewReports, more: viewMore, settings: viewSettings, audit: viewAudit,
    backup: viewBackup, about: viewAbout
  };
  function render() {
    closeModal();
    if (!state) { el('app').innerHTML = viewOnboarding(); return; }
    var view = VIEWS[cur().name] || viewHome;
    var body;
    try { body = view(); }
    catch (e) { body = '<div class="alert error">' + esc(e.message || String(e)) + '</div>' +
      '<button class="btn" onclick="App.tab(\'home\')">العودة للرئيسية</button>'; }
    el('app').innerHTML = shell(body);
  }

  /* ---------- الإجراءات ---------- */
  function afterOk(r, fn) { if (r.ok) fn(r.value); }
  var App = {
    go: go, back: back, tab: tab, closeModal: closeModal,
    doConfirm: function () {
      var fn = pendingConfirm;
      closeModal();
      if (fn) fn();
    },
    goSetup: function () { stack.push({ name: 'setup', p: {} }); render(); },
    finishSetup: function () {
      try {
        if (!val('s-name')) throw new Error('اكتب اسم المحل.');
        adoptState(C.createState({ shop: { name: val('s-name') } }),
          'أهلًا بك. سجّل أول دين أو بيع بالمبلغ فقط.');
      } catch (e) { showError(e); }
    },
    startBlank: function () { adoptState(C.createState({}), 'دفتر فارغ جاهز.'); },
    startDemo: function () { adoptState(C.createDemoState({}), 'بيانات تجريبية للتجربة فقط.'); },
    deleteDemo: function () {
      confirmModal('حذف البيانات التجريبية؟',
        '<p>تُحذف البقالة التجريبية كلها ويبدأ دفتر فارغ. دفتر حقيقي لا يُحذف بهذا الزر أبدًا.</p>',
        'احذف التجريبية وابدأ فارغًا', true, function () {
          afterOk(mutate(function () { return C.clearDemoData(state, {}); }), function () {
            cart = null; buyCart = null; tab('home'); toast('حُذفت التجريبية؛ دفترك فارغ الآن.');
          });
        });
    },
    openCustomer: function (id) { go('customer', { id: id }); },
    openItem: function (id) { go('item', { id: id }); },
    openSupplier: function (id) { go('supplier', { id: id }); },
    openSale: function (id) { go('saleDetail', { id: id }); },
    filterCustomers: function (q, mode) { el('customer-results').innerHTML = customersHtml(q, mode); },
    filterItemList: function (q) { el('item-list').innerHTML = itemsHtml(q); },
    filterItems: function (q, mode) { el('item-results').innerHTML = itemResultsHtml(q, mode); },
    manualSuggest: function (kind, q) {
      if (kind === 'customer') manualPick.customerId = ''; else manualPick.supplierId = '';
      el('m-suggest').innerHTML = suggestHtml(kind, q);
    },
    manualPick: function (kind, id) {
      var x = findIn(kind === 'customer' ? state.customers : state.suppliers, id);
      if (!x) return;
      if (kind === 'customer') manualPick.customerId = id; else manualPick.supplierId = id;
      el('m-name').value = x.name;
      el('m-suggest').innerHTML = suggestHtml(kind, x.name);
      var amount = el('m-amount'); if (amount) amount.focus();
    },
    submitManualDebt: function () {
      try {
        var input = resolveManualName('customer', {
          amount: req(intVal('m-amount', 'المبلغ'), 'المبلغ'),
          note: val('m-note'), date: val('m-date') || today() });
        afterOk(mutate(function () { return C.recordManualDebt(state, input); }), function (e) {
          tab('home');
          toast(e && e.customerId
            ? 'تم ✓ دين ' + customerName(e.customerId) + ' الآن ' + money(C.customerBalance(state, e.customerId)) + '.'
            : 'تم تسجيل الدين ✓');
        });
      } catch (e) { showError(e); }
    },
    submitManualCash: function () {
      try {
        var input = { amount: req(intVal('m-amount', 'المبلغ'), 'المبلغ'),
          note: val('m-note'), date: val('m-date') || today() };
        afterOk(mutate(function () { return C.recordManualCashSale(state, input); }), function () {
          tab('home'); toast('تم تسجيل البيع النقدي ✓');
        });
      } catch (e) { showError(e); }
    },
    submitManualPurchase: function () {
      try {
        var input = resolveManualName('supplier', {
          amount: req(intVal('m-amount', 'قيمة البضاعة'), 'قيمة البضاعة'),
          paid: intVal('m-paid', 'المدفوع الآن') || 0,
          note: val('m-note'), date: val('m-date') || today() });
        afterOk(mutate(function () { return C.recordManualSupplierPurchase(state, input); }), function (e) {
          tab('home');
          toast(e && e.supplierId
            ? 'تم ✓ الباقي لـ' + supplierName(e.supplierId) + ' ' + money(C.supplierBalance(state, e.supplierId)) + '.'
            : 'تم تسجيل الشراء ✓');
        });
      } catch (e) { showError(e); }
    },
    creditSaleFor: function (id) {
      cart = freshCart({ type: 'credit', customerId: id });
      tab('sale');
    },
    newPurchase: function (supplierId) {
      buyCart = freshBuy(supplierId || '');
      go('purchase', {});
    },
    saleType: function (t) { syncCartDom(); cart.type = t; render(); },
    cartField: function (k, v) {
      cart[k] = v;
      if (el('cart-totals')) el('cart-totals').innerHTML = cartTotalsHtml();
    },
    buyField: function (k, v) {
      buyCart[k] = v;
      if (el('buy-totals')) el('buy-totals').innerHTML = buyTotalsHtml();
    },
    addLine: function (mode, itemId) {
      var i = C.getItem(state, itemId);
      if (mode === 'sale') {
        syncCartDom();
        var found = cart.lines.filter(function (l) { return l.itemId === itemId; })[0];
        if (found) found.quantity = String(Math.round(((Number(found.quantity) || 0) + 1) * 1000) / 1000);
        else cart.lines.push({ itemId: itemId, quantity: '1', unitPrice: String(i.salePrice) });
        render();
        var box = el('cart-lines'); if (box) box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      } else {
        if (el('buy-date')) buyCart.date = val('buy-date') || today();
        if (el('buy-note')) buyCart.note = val('buy-note');
        if (el('buy-supplier')) buyCart.supplierId = el('buy-supplier').value;
        var f2 = buyCart.lines.filter(function (l) { return l.itemId === itemId; })[0];
        if (f2) f2.quantity = String(Math.round(((Number(f2.quantity) || 0) + 1) * 1000) / 1000);
        else buyCart.lines.push({ itemId: itemId, quantity: '1', unitCost: String(i.purchasePrice), salePrice: '' });
        render();
        var b2 = el('buy-lines'); if (b2) b2.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    },
    removeLine: function (mode, idx) {
      if (mode === 'sale') { syncCartDom(); cart.lines.splice(idx, 1); }
      else buyCart.lines.splice(idx, 1);
      render();
    },
    lineField: function (mode, idx, k, v) {
      if (mode === 'sale') {
        cart.lines[idx][k] = v;
        var l = cart.lines[idx];
        if (el('line-total-' + idx)) el('line-total-' + idx).textContent =
          money(Math.round((Number(l.quantity) || 0) * (Number(l.unitPrice) || 0)));
        if (el('cart-totals')) el('cart-totals').innerHTML = cartTotalsHtml();
      } else {
        buyCart.lines[idx][k] = v;
        var b = buyCart.lines[idx];
        if (el('buy-total-' + idx)) el('buy-total-' + idx).textContent =
          money(Math.round((Number(b.quantity) || 0) * (Number(b.unitCost) || 0)));
        if (el('buy-totals')) el('buy-totals').innerHTML = buyTotalsHtml();
      }
    },
    clearCart: function () { cart = freshCart({}); render(); },
    reviewSale: function () {
      var input;
      try { input = saleInput(); } catch (e) { showError(e); return; }
      var t = cartTotals();
      var who = input.customerId ? C.getCustomer(state, input.customerId).name : 'زبون عابر';
      var body = '<div class="card">' + kv('النوع', input.type === 'cash' ? 'نقدي' : 'آجل') +
        kv('الزبون', esc(who)) + kv('التاريخ', input.date) +
        input.lines.map(function (l) {
          var i = C.getItem(state, l.itemId);
          return kv(i.name + ' × ' + qty(l.quantity), money(Math.round(l.quantity * l.unitPrice)));
        }).join('') + kv('الخصم', money(t.discount)) + kv('الإجمالي', money(t.total), 'big') +
        kv('المدفوع الآن', money(t.paid)) +
        (input.type === 'credit' ? kv('يبقى دينًا', money(t.remaining), 'big') : '') + '</div>';
      confirmModal('تأكيد البيع', body, 'تأكيد وحفظ البيع', false, function () {
        afterOk(mutate(function () { return C.createSale(state, input); }), function (sale) {
          cart = null;
          stack = [{ name: 'home', p: {} }, { name: 'invoice', p: { id: sale.id } }];
          render(); window.scrollTo(0, 0);
        });
      });
    },
    shareInvoice: function (id) { shareText(invoiceText(C.getSale(state, id))); },
    submitReturn: function (saleId) {
      try {
        var s = C.getSale(state, saleId);
        var lines = [];
        s.lines.forEach(function (l, idx) {
          if (!el('ret-qty-' + idx)) return;
          var q = qtyVal('ret-qty-' + idx, 'كمية مرتجع ' + l.name);
          if (q) lines.push({ itemId: l.itemId, quantity: q });
        });
        if (!lines.length) throw new Error('اكتب كمية مرتجعة لصنف واحد على الأقل.');
        var input = { saleId: saleId, lines: lines, date: val('ret-date') || today(), note: val('ret-note') };
        confirmModal('تأكيد المرتجع',
          '<p>يعود المخزون فورًا. صافي المرتجع ينقص دين الزبون أولًا، وما زاد يُرد نقدًا، وسترى الرقمين بعد الحفظ.</p>',
          'تأكيد وحفظ المرتجع', false, function () {
            afterOk(mutate(function () { return C.createReturn(state, input); }), function (r) {
              stack.pop(); render();
              toast('تم المرتجع: صافي ' + money(r.netValue) +
                '، نقص الدين ' + money(r.debtReduction) + '، نقد يُرد ' + money(r.cashRefund) + '.');
            });
          });
      } catch (e) { showError(e); }
    },
    submitCancel: function (saleId) {
      var reason = val('cancel-reason'), date = val('cancel-date') || today();
      if (!reason) { toast('اكتب سبب الإلغاء؛ الإلغاء بلا سبب مرفوض.', true); return; }
      confirmModal('إلغاء البيع نهائيًا؟',
        '<p>يعود المخزون ويُرد المدفوع نقدًا ويبقى البيع موسومًا ملغيًا في السجل. لا تراجع.</p>',
        'نعم، ألغِ البيع', true, function () {
          afterOk(mutate(function () { return C.cancelSale(state, saleId, { reason: reason, date: date }); }),
            function () { stack.pop(); render(); toast('أُلغي البيع ووُثق السبب.'); });
        });
    },
    submitCustomer: function (id) {
      try {
        var data = { name: val('f-name'), phone: val('f-phone'), note: val('f-note2'),
          openingBalance: intVal('f-opening', 'الدين السابق') || 0,
          creditLimit: intVal('f-limit', 'حد الدين') };
        var returnToSale = cur().p.returnToSale;
        afterOk(mutate(function () {
          return id ? C.updateCustomer(state, id, data) : C.addCustomer(state, data);
        }), function (c) {
          if (returnToSale && !id) {
            if (!cart) cart = freshCart({ type: 'credit' });
            cart.customerId = c.id; cart.type = 'credit';
            stack.pop(); render();
          } else if (id) { stack.pop(); render(); toast('حُفظ تعديل الزبون.'); }
          else replace('customer', { id: c.id });
        });
      } catch (e) { showError(e); }
    },
    submitPayment: function (id) {
      try {
        var input = { customerId: id, amount: req(intVal('f-amount', 'المبلغ المقبوض'), 'المبلغ المقبوض'),
          date: val('f-date') || today(), note: val('f-note') };
        afterOk(mutate(function () { return C.recordCustomerPayment(state, input); }), function () {
          var left = C.customerBalance(state, id);
          tab('home');
          toast(left > 0 ? 'تم القبض ✓ الباقي على ' + customerName(id) + ' ' + money(left) + '.'
            : 'تم القبض ✓ ' + customerName(id) + ' سدّد دينه كاملًا.');
        });
      } catch (e) { showError(e); }
    },
    shareReminder: function (id) {
      try { shareText(cleanText(C.reminderText(state, id))); } catch (e) { showError(e); }
    },
    submitItem: function (id) {
      try {
        var data = { name: val('f-name'), unit: val('f-unit') || 'حبة',
          barcode: val('f-barcode') || null,
          purchasePrice: intVal('f-buy', 'سعر الشراء') || 0,
          salePrice: intVal('f-sell', 'سعر البيع') || 0,
          lowStockThreshold: qtyVal('f-low', 'حد التنبيه') || 0,
          expiryDate: val('f-expiry') || null, note: val('f-note2') };
        if (!id) data.quantity = qtyVal('f-quantity', 'الكمية') || 0;
        afterOk(mutate(function () {
          return id ? C.updateItem(state, id, data) : C.addItem(state, data);
        }), function (i) {
          if (id) { stack.pop(); render(); toast('حُفظ تعديل الصنف.'); }
          else replace('item', { id: i.id });
        });
      } catch (e) { showError(e); }
    },
    submitAdjust: function (id) {
      try {
        var input = { itemId: id, countedQuantity: req(qtyVal('f-counted', 'الكمية المعدودة'), 'الكمية المعدودة'),
          reason: val('f-reason'), date: val('f-date') || today() };
        if (!input.reason) throw new Error('اكتب سبب الجرد.');
        afterOk(mutate(function () { return C.adjustStock(state, input); }), function (a) {
          stack.pop(); render();
          toast('تم الجرد: من ' + qty(a.quantityBefore) + ' إلى ' + qty(a.countedQuantity) + '.');
        });
      } catch (e) { showError(e); }
    },
    shareLowStock: function () { shareText(lowStockText()); },
    exportLowStock: function () { exportFile('nawaqis-' + today() + '.txt', lowStockText(), 'text/plain'); },
    submitSupplier: function (id) {
      try {
        var data = { name: val('f-name'), phone: val('f-phone'), note: val('f-note2'),
          openingBalance: intVal('f-opening', 'المستحق السابق') || 0 };
        var thenPurchase = cur().p.thenPurchase;
        afterOk(mutate(function () {
          return id ? C.updateSupplier(state, id, data) : C.addSupplier(state, data);
        }), function (s) {
          if (thenPurchase && !id) { buyCart = freshBuy(s.id); replace('purchase', {}); }
          else if (id) { stack.pop(); render(); toast('حُفظ تعديل المورد.'); }
          else replace('supplier', { id: s.id });
        });
      } catch (e) { showError(e); }
    },
    submitSupplierPayment: function (id) {
      try {
        var input = { supplierId: id, amount: req(intVal('f-amount', 'مبلغ الدفعة'), 'مبلغ الدفعة'),
          date: val('f-date') || today(), note: val('f-note') };
        confirmModal('تأكيد الدفعة', '<div class="card">' +
          kv('المورد', esc(C.getSupplier(state, id).name)) + kv('المبلغ', money(input.amount), 'big') +
          '</div>', 'تأكيد وحفظ الدفعة', false, function () {
            afterOk(mutate(function () { return C.recordSupplierPayment(state, input); }), function () {
              stack.pop(); render(); toast('تمت الدفعة. الباقي للمورد ' + money(C.supplierBalance(state, id)) + '.');
            });
          });
      } catch (e) { showError(e); }
    },
    reviewPurchase: function () {
      try {
        if (el('buy-supplier')) buyCart.supplierId = el('buy-supplier').value;
        if (!buyCart.supplierId) throw new Error('اختر المورد.');
        if (!buyCart.lines.length) throw new Error('أضف صنفًا واحدًا على الأقل.');
        var lines = buyCart.lines.map(function (l, idx) {
          var line = { itemId: l.itemId,
            quantity: req(qtyVal('buy-qty-' + idx, 'الكمية'), 'الكمية'),
            unitCost: req(intVal('buy-cost-' + idx, 'تكلفة الوحدة'), 'تكلفة الوحدة') };
          var sell = intVal('buy-sell-' + idx, 'سعر البيع الجديد');
          if (sell !== null) line.salePrice = sell;
          return line;
        });
        var input = { supplierId: buyCart.supplierId, lines: lines,
          paid: intVal('buy-paid', 'المدفوع الآن') || 0,
          date: val('buy-date') || today(), note: val('buy-note') };
        var t = buyTotal();
        var body = '<div class="card">' + kv('المورد', esc(C.getSupplier(state, input.supplierId).name)) +
          lines.map(function (l) {
            return kv(C.getItem(state, l.itemId).name + ' × ' + qty(l.quantity), money(Math.round(l.quantity * l.unitCost)));
          }).join('') + kv('الإجمالي', money(t.total), 'big') + kv('المدفوع الآن', money(input.paid)) +
          kv('يبقى للمورد', money(t.total - input.paid), 'big') + '</div>' +
          '<p class="muted small">الشراء المسجل لا يُلغى في هذه النسخة.</p>';
        confirmModal('تأكيد الشراء', body, 'تأكيد وحفظ الشراء', false, function () {
          afterOk(mutate(function () { return C.createPurchase(state, input); }), function (p) {
            buyCart = null;
            replace('purchaseDetail', { id: p.id });
            toast('تم الشراء وزاد المخزون.');
          });
        });
      } catch (e) { showError(e); }
    },
    submitExpense: function () {
      try {
        var input = { category: val('f-category'),
          amount: req(intVal('f-amount', 'المبلغ'), 'المبلغ'),
          date: val('f-date') || today(), note: val('f-note') };
        if (!input.category) throw new Error('اكتب على ماذا كان المصروف.');
        afterOk(mutate(function () { return C.addExpense(state, input); }), function () {
          tab('home'); toast('تم تسجيل المصروف ✓');
        });
      } catch (e) { showError(e); }
    },
    closingDate: function (d) { cur().p.date = d || today(); render(); },
    closingLive: function () {
      var opening = el('close-opening'), counted = el('close-counted');
      if (!opening || !counted) return;
      function update() {
        var pv = closingPreview(val('close-date') || today());
        var open = /^-?\d+$/.test(opening.value.trim()) ? Number(opening.value) : pv.opening;
        var expected = open + pv.flow.cashIn - pv.flow.cashOut;
        el('close-expected').innerHTML = '<div class="total-box">' +
          kv('النقد المتوقع في الدرج', money(expected), 'big') +
          '<div class="small" style="color:#cfe5da">بداية ' + num(open) + '، زائد داخل ' + num(pv.flow.cashIn) +
          '، ناقص خارج ' + num(pv.flow.cashOut) + '</div></div>';
        if (/^-?\d+$/.test(counted.value.trim())) {
          var diff = Number(counted.value) - expected;
          el('close-diff').innerHTML = '<div class="alert ' + (diff === 0 ? 'info' : 'warn') + '">' +
            (diff === 0 ? 'الدرج يطابق الدفتر تمامًا ✓'
              : diff > 0 ? 'في الدرج زيادة ' + money(diff) + ' عن الدفتر.'
              : 'في الدرج نقص ' + money(-diff) + ' عن الدفتر.') + '</div>';
        } else el('close-diff').innerHTML = '';
      }
      opening.oninput = update; counted.oninput = update; update();
    },
    submitClosing: function () {
      try {
        var input = { countedCash: req(intVal('close-counted', 'النقد المعدود'), 'النقد المعدود'),
          openingCash: req(intVal('close-opening', 'نقد البداية'), 'نقد البداية'),
          date: val('close-date') || today(), note: val('close-note') };
        confirmModal('إغلاق الفترة؟',
          '<p>بعد الإغلاق لا تُسجل أي حركة مالية أو مخزون بتاريخ ' + esc(input.date) +
          ' أو قبله، حتى تعيد فتح آخر إغلاق.</p><div class="card">' +
          kv('المعدود في الدرج', money(input.countedCash), 'big') + '</div>',
          'تأكيد الإغلاق', false, function () {
            afterOk(mutate(function () { return C.closeDay(state, input); }), function (c) {
              cur().p.date = today(); render();
              toast('تم الإغلاق. الفرق ' + money(c.difference) + '.');
            });
          });
      } catch (e) { showError(e); }
    },
    reopenClosing: function () {
      confirmModal('إعادة فتح آخر إغلاق؟',
        '<p>يُحذف آخر إغلاق وتعود الفترة قابلة للتسجيل، ويُوثق ذلك في سجل التدقيق.</p>',
        'نعم، أعد الفتح', true, function () {
          afterOk(mutate(function () { return C.reopenLastClosing(state, {}); }), function () {
            render(); toast('أُعيد فتح آخر إغلاق.');
          });
        });
    },
    applyReport: function () {
      cur().p = { from: val('rep-from'), to: val('rep-to') };
      render();
    },
    reportPreset: function (days) {
      cur().p = { from: C.addDays(today(), -days), to: today() };
      render();
    },
    submitShop: function () {
      afterOk(mutate(function () {
        return C.updateShop(state, { name: val('s-name'), owner: val('s-owner'),
          phone: val('s-phone'), address: val('s-address') });
      }), function () { stack.pop(); render(); toast('حُفظت بيانات المحل.'); });
    },
    exportBackup: function () {
      try {
        exportFile('grocery-ledger-backup-' + today() + '.json',
          C.serializeBackup(state, {}), 'application/json');
      } catch (e) { showError(e); }
    },
    exportCsv: function (kind) {
      try { exportFile('grocery-' + kind + '-' + today() + '.csv', C.exportCSV(state, kind), 'text/csv'); }
      catch (e) { showError(e); }
    },
    startImport: function () {
      if (bridge) { bridge.importTextFile(); return; }
      var f = el('import-file');
      if (f) f.click();
    },
    browserImport: function (input) {
      var file = input.files && input.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () { receiveImport(String(reader.result || '')); };
      reader.onerror = function () { toast('تعذّر قراءة الملف.', true); };
      reader.readAsText(file, 'utf-8');
      input.value = '';
    }
  };
  window.App = App;
  load();
  render();
})();
