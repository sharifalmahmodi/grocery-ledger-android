# GroceryCore — واجهة نواة الحسابات والمخزون

`app/src/main/assets/core.js` — JavaScript خالص، بلا تبعيات وبلا شبكة وبلا تخزين.
في المتصفح/WebView: `window.GroceryCore`. في Node: `require('../app/src/main/assets/core.js')`.
الحفظ (localStorage/ملف) مسؤولية الواجهة: احفظ `JSON.stringify(state)` بعد كل عملية
معدِّلة ناجحة فقط. **عند التحميل نادِ `migrateState(state)` أولا ثم احفظ الحالة
المرحَّلة** — يرحّل بيانات الإصدار 1 (نسخة 0.1.0) إلى 2 في مكانها دون فقد، ويترك
الإصدار 2 كما هو بعد فحصه. النواة ترحّل أيضا دفاعيا في نقاط الدخول، لكن نداء
الواجهة الصريح هو ما يضمن حفظ الإصدار الجديد فورا.

## قواعد لا تتغير

- **العملة ريال يمني (YER) فقط، وكل مبلغ عدد صحيح** (`Number.isSafeInteger`). لا كسور، لا نصوص رقمية:
  على الواجهة تحويل حقول الإدخال إلى `Number` قبل النداء.
- **الكميات** موجبة، وتسمح بثلاث خانات عشرية كحد أقصى (وزن: `1.25` كجم، `0.375`).
  حسابات الكمية تُقرَّب دائما إلى 3 خانات، ومبلغ كل سطر `Math.round(quantity × unitPrice)` ريال صحيح.
- **التواريخ** نصوص `YYYY-MM-DD` حقيقية. كل حقل `date` اختياري افتراضيا اليوم المحلي.
- **الذرّية**: كل عملية معدِّلة تُنفَّذ على نسخة وتُفحص الحالة كاملة قبل الكتابة.
  عند أي خطأ تبقى الحالة الأصلية كما كانت بايت ببايت — لا تعديل جزئي أبدا.
- **الأخطاء**: `Error` برسالة عربية جاهزة للعرض في `err.message` ورمز ثابت في `err.code` (جدول أدناه).
- **المخرجات نسخ عميقة**: تعديل ما تعيده الدوال لا يمس الحالة. لا تعدّل `state` مباشرة من الواجهة.
- حقول التعديل (`patch`) غير المعروفة تُرفض، حتى تظهر أخطاء الواجهة فورا.
- **الربح تقديري تشغيلي**، وليس محاسبة قانونية: لا ضرائب، لا إهلاك، لا تقييم مخزون،
  وتسويات الجرد لا تدخل الربح (الهالك يظهر في الجرد والتدقيق فقط).
- **عمليات «مبلغ فقط»** (`manualEntries`) للبقالة اليدوية بجانب فواتير الأصناف:
  دين وبيع نقدي وشراء مورد بالمبلغ وحده، بلا أصناف ولا مخزون ولا تكلفة معروفة.
  أرقامها في التقارير منفصلة، و**لا تدخل `estimatedProfit` ولا `costOfGoodsSold`**
  فلا يُخترع لها ربح، لكن ديونها ومستحقاتها ونقدها حقيقية في الأرصدة والصندوق.
- لا حذف لسجلات مالية: التصحيح بمرتجع أو إلغاء موثق أو تسوية جرد أو إعادة فتح إغلاق.

## نموذج البيانات

حالة JSON واحدة قابلة للتسلسل كما هي:

```js
state = {
  version: 2, demo: false, createdDate: 'YYYY-MM-DD',
  shop: { name, owner, phone, address, currency: 'YER' },
  counters: { customer, item, sale, return, payment, supplier, purchase,
              supplierPayment, expense, adjustment, closing, manual, audit },
  seq,                 // تسلسل عام لترتيب حركات اليوم الواحد
  customers: [], items: [], sales: [], returns: [], customerPayments: [],
  suppliers: [], purchases: [], supplierPayments: [], expenses: [],
  adjustments: [], manualEntries: [], closings: [], auditLog: []
}
```

المعرفات مقروءة متسلسلة: `CUS-0001 ITM-0001 SALE-0001 RET-0001 PAY-0001 SUP-0001
PUR-0001 SPAY-0001 EXP-0001 ADJ-0001 CLOSE-0001 MAN-0001 AUD-0001`. كل سجل يحمل `id` و`seq`.
المعرفات داخلية: لا تظهر في وصف الكشوف ولا في `summary` التدقيق، وتبقى في CSV
التقني وفي حقول الربط (`refId` وأمثالها) فقط.

| السجل | الحقول |
|---|---|
| customer | `name, phone, note, openingBalance, creditLimit\|null, createdDate` — الدين **محسوب** دائما، لا يُخزَّن |
| item | `name, unit, barcode\|null, purchasePrice, salePrice, quantity, lowStockThreshold, expiryDate\|null, note, createdDate` |
| sale | `date, type:'cash'\|'credit', customerId\|null, lines[], subtotal, discount, total, paid, returnsGrossTotal, returnsNetTotal, status:'active'\|'cancelled', cancelledDate\|null, cancelReason, cancellationCashRefund, cancelSeq\|null, note` |
| sale line | `itemId, name, unit, quantity, unitPrice, unitCost, lineTotal, lineCost, returnedQuantity, returnedGross, returnedCost` — الاسم والسعر والتكلفة لقطة وقت البيع |
| return | `saleId, date, lines[{itemId,name,unit,quantity,unitPrice,unitCost,lineTotal,lineCost}], grossValue, netValue, debtReduction, cashRefund, note` |
| customerPayment | `customerId, date, amount, note` |
| supplier | `name, phone, note, openingBalance, createdDate` — المستحق محسوب |
| purchase | `date, supplierId, lines[{itemId,name,unit,quantity,unitCost,lineTotal}], total, paid, note` |
| supplierPayment | `supplierId, date, amount, note` |
| expense | `date, category, amount, note` |
| adjustment | `itemId, date, quantityBefore, countedQuantity, delta, reason` |
| manualEntry | `date, type:'debt'\|'cash_sale'\|'supplier_purchase', customerId\|null, supplierId\|null, amount>0, paid, note` — دين: زبون و`paid=0`؛ نقدي: بلا طرف و`paid=amount`؛ شراء: مورد و`0<=paid<=amount` |
| closing | `date, periodFrom\|null, periodTo, openingCash, cashFromSales, customerPayments, returnRefunds, cancellationRefunds, purchasePayments, supplierPayments, expenses, cashIn, cashOut, expectedCash, countedCash, difference, note` |
| audit | `date, type, entityId\|null, summary` (عربي جاهز للعرض)`, amount\|null` |

مشتقات للواجهة: متبقي بيع قبل المرتجعات `total - paid`؛ متبقي شراء `total - paid`؛
القابل للإرجاع من سطر `quantity - returnedQuantity`. رصيد الزبون/المورد من دوالهما فقط.

## المنطق المالي (اقرأه قبل بناء الشاشات)

**دين الزبون** = الافتتاحي + Σ(بيعات أصناف نشطة: `total - paid`) − Σ(`debtReduction`
للمرتجعات) − Σ القبض + Σ ديون المبلغ فقط. ومستحق المورد بالمثل يضم متبقي شراء
المبلغ فقط (`amount - paid`). لا يصير رصيد سالبا أبدا (ثابت يُفحص في كل عملية).
القبض والدفع عامان على الزبون/المورد، لا مخصصان لفاتورة، فيعملان على دين
الأصناف والمبلغ فقط معا.

**المبلغ فقط**: `recordManualDebt` يزيد الدين بلا نقد ويحترم حد ائتمان مضبوطا
مسبقا؛ `recordManualCashSale` نقد داخل كاملا؛ `recordManualSupplierPurchase`
مدفوعه يخرج من الصندوق ومتبقيه مستحق. الاسم بلا معرف يطابق موجودا واحدا بعد
تطبيع عربي معقول (همزات/ة/ى/تشكيل/مسافات زائدة)، وإن لم يوجد يُنشأ الزبون/المورد
بالاسم فقط (بلا هاتف ولا حد ولا افتتاحي) داخل العملية الذرّية نفسها، وإن وُجد
أكثر من واحد بالاسم المطبَّع نفسه تُرفض العملية (`INVALID_INPUT`) حتى تختار
الواجهة الشخص بمعرفه. الفترة المغلقة تحرس الثلاث، وعملية مرفوضة لا تُنشئ أحدا.
لا إلغاء ولا تعديل لعملية مبلغ فقط مسجلة في هذه النسخة.

**المرتجع** (`createReturn`): من بيع محدد نشط فقط، بكميات لا تتجاوز المتبقي غير المرتجع.
قيمة السطر قبل الخصم بسعر وقت البيع، وآخر مرتجع يُكمل السطر يأخذ الباقي بالضبط فلا تضيع
ريالات التقريب (وكذلك التكلفة). الصافي يراعي خصم البيع تناسبيا على التراكم:
`cumNet = round(cumGross × total ÷ subtotal)`، وإرجاع البيع كاملا يعيد `total` بالضبط.
الصافي يُخصم **أولا من دين الزبون الحالي كله** (`debtReduction`) وما زاد يُرد **نقدا**
(`cashRefund`)؛ بيع بلا زبون كله نقد. هكذا يصح المرتجع ولو سُدد الدين قبل الإرجاع.
المخزون يعود فورا، والتكلفة بتكلفة وقت البيع. اعرض للمالك الرقمين قبل التأكيد إن أمكن:
هما في السجل المُعاد.

**إلغاء البيع** (`cancelSale`): لتصحيح تسجيل خاطئ، لا لمرتجع حقيقي، وبسبب إلزامي.
يعيد كل المخزون، ويرد `paid` نقدا في تاريخ الإلغاء، ويحذف دين البيع. ممنوع إن كان
للبيع مرتجع (`SALE_HAS_RETURNS`)، وممنوع إن كان دين الزبون الحالي أقل من دين هذا البيع
— أي سُدد منه شيء — (`CANCEL_WOULD_BREAK_BALANCE`)؛ الطريق عندها مرتجع الأصناف.
البيع الملغي يبقى موسوما في السجل والكشف وCSV، ويخرج من مبيعات التقارير في فترته الأصلية،
لكن نقده الداخل (تاريخ البيع) والخارج (تاريخ الإلغاء) يبقيان في الصندوق.

**الصندوق** (`cashFlow`/`closeDay`): نقد فعلي بتاريخ كل حركة، لا مبالغ فواتير.
داخل = `paid` كل بيع أصناف في تاريخه (نقدي كاملا، آجل بمقدمه، وحتى بيع أُلغي لاحقا)
+ بيع المبلغ فقط النقدي + قبض الزبائن.
خارج = نقد المرتجعات + نقد الإلغاءات بتاريخ الإلغاء + مدفوع مشتريات الأصناف
والمبلغ فقط + دفعات الموردين + المصروفات.
النقد اليدوي يدخل حقول الصندوق نفسها مرة واحدة فقط: النقدي في `cashFromSales`
ومدفوع شراء المورد في `purchasePayments`؛ دين المبلغ فقط لا نقد فيه وقبضه اللاحق
قبض زبون، ومتبقي الشراء لا يخرج إلا بدفعة مورد. فلا حقول إغلاق جديدة في الإصدار 2،
وإغلاقات الإصدار 1 صالحة كما هي.
الأرصدة الافتتاحية وتسويات الجرد لا تمس الصندوق.
الإغلاق يغطي من اليوم التالي لآخر إغلاق حتى تاريخه (أول إغلاق: كل ما قبله، `periodFrom:null`)،
فلا تضيع أيام لم تُغلق. `openingCash` افتراضيا معدود الإغلاق السابق أو صفر، ويجوز تمريره
صراحة (سحب المالك نقدا). `expectedCash = openingCash + cashIn - cashOut`،
`difference = countedCash - expectedCash` (قد يكون سالبا، و`expectedCash` أيضا إن صُرف أكثر مما في الدرج).
**بعد الإغلاق لا تُسجل حركة مالية/مخزون في تاريخه أو قبله** (`PERIOD_CLOSED`) حتى
`reopenLastClosing`. إضافة زبون/مورد بلا رصيد افتتاحي وصنف بلا كمية مسموحة دائما.

**الربح التقديري لفترة** = صافي مبيعات الأصناف (بيعات نشطة بعد الخصم − صافي
مرتجعات الفترة) − تكلفة المباع (تكلفة أسطر البيعات النشطة − تكلفة مرتجعات
الفترة، بتكلفة وقت البيع) − مصروفات الفترة. **مبيعات ومشتريات المبلغ فقط خارجة
منه كله** (وخارجة من `salesTotal` وأخواتها ومن `purchasesTotal`) لأن تكلفتها
غير معروفة؛ لها أرقامها المنفصلة `manual*`، واعرضها للمالك على أنها مبيعات
بمبلغ فقط لا ربحا. المرتجع يُحسب في فترة وقوعه ولو كان بيعه أقدم؛ والبيع الملغي
يخرج من فترته الأصلية. ديون/مستحقات التقرير **كما في نهاية الفترة** (`to`)،
لا كما اليوم، وتشمل المبلغ فقط.

**المشتريات**: تزيد المخزون وتجعل `unitCost` آخر سعر شراء للصنف (تكلفة البيعات القادمة؛
لا متوسط مرجح)، و`salePrice` في السطر اختياري يحدّث سعر البيع. لا إلغاء شراء في هذه
النسخة: صحّح بتسوية جرد موثقة ودفعة/ملاحظة — لا تعرض زر إلغاء شراء.

## الدوال

ثوابت ومساعدات: `VERSION` (2)، `CURRENCY` (`'YER'`)، `CSV_TYPES`، `todayISO()`،
`addDays(date, n)`، `isValidDate(s)`.

### الحالة والمحل والنسخ

| الدالة | المدخلات | المخرج / ملاحظات |
|---|---|---|
| `createState(opts?)` | `{date?, shop?{name,owner,phone,address}}` | حالة فارغة جديدة |
| `updateShop(state, patch)` | `name, owner, phone, address` | `shop`؛ عملة غير YER تُرفض |
| `validateState(state)` | — | `true` أو يرمي `INVALID_STATE`/`UNSUPPORTED_VERSION`: بنية، مراجع، باركود فريد، أرقام متسقة (منها أنواع/أطراف/مدفوع المبلغ فقط)، لا أرصدة سالبة. حالة إصدار 1 تُرحَّل في مكانها دفاعيا |
| `migrateState(state)` | — | يرحّل إصدار 1 إلى 2 **في مكانه دون فقد أي سجل** (تُضاف `manualEntries: []` و`counters.manual` فقط؛ لا حقول إغلاق جديدة) ويعيد `state`. إصدار 2 يُفحص ويُعاد كما هو (النداء المتكرر آمن)، وغيرهما `UNSUPPORTED_VERSION`، والفاسد `INVALID_STATE` بلا لمس الأصل. نادِها عند تحميل الحالة المحفوظة ثم احفظ الناتج |
| `isEmpty(state)` | — | كل القوائم فارغة |
| `serializeBackup(state, {exportedAt?}?)` | — | نص JSON: `{app:'grocery-ledger', backupVersion:2, exportedAt, state}` (حالة إصدار 1 تُرحَّل قبل التصدير) |
| `parseBackup(text)` | نص الملف | يقبل نسخ `backupVersion` 1 و2: القديمة تُرحَّل دون فقد والحالية تُفحص، ويعيد حالة إصدار 2 مفحوصة كاملة؛ `INVALID_BACKUP` لغير JSON/غير هذا التطبيق، `UNSUPPORTED_VERSION` لغيرهما، `INVALID_STATE` للعبث. لا تستبدل الحالة الحالية إلا بعد نجاحها |
| `createDemoState({date?}?)` | تاريخ «اليوم» | بقالة يمنية تجريبية كاملة (`demo:true`): 9 أصناف، 3 زبائن، موردان، مشتريات وبيعات وقبض ومرتجع ومصروفات خلال 14 يوما، بلا إغلاق |
| `loadDemoData(state, {date?}?)` | — | يملأ حالة **فارغة فقط** في مكانها (`NOT_EMPTY`) ويعيدها |
| `clearDemoData(state, opts?)` | خيارات `createState` | يصفّر التجريبية فقط في مكانها؛ دفتر حقيقي يُرفض (`NOT_DEMO`) |

اعرض شارة «بيانات تجريبية» ما دام `state.demo`، وزر حذفها ينادي `clearDemoData`.

### الزبائن

| الدالة | المدخلات | المخرج / أخطاء خاصة |
|---|---|---|
| `addCustomer(state, input)` | `{name*, phone, note, openingBalance=0, creditLimit\|null, date}` | الزبون |
| `updateCustomer(state, id, patch)` | `name, phone, note, openingBalance, creditLimit (null=إزالة الحد), date` | افتتاحي يقلب الدين سالبا يُرفض؛ تخفيض الحد تحت الدين الحالي مسموح ويمنع آجلا جديدا |
| `getCustomer / listCustomers` | — | مع `balance` محسوب؛ القائمة بالأكبر دينا ثم الاسم |
| `customerBalance(state, id)` | — | الدين الحالي (ريال صحيح ≥ 0) |
| `customerStatement(state, id)` | — | `{customer, entries[], balance}`؛ كل حركة `{date, seq, type, refId, description, increase, decrease, balanceAfter}` مرتبة بالتاريخ ثم التسلسل. الأنواع: `opening, sale, sale.cancelled, return, payment, manual_debt` |
| `recordCustomerPayment(state, input)` | `{customerId*, amount*>0, date, note}` | `NO_DEBT`، `PAYMENT_EXCEEDS_DEBT` |
| `reminderText(state, id, {date?}?)` | — | نص تذكير عربي جاهز للنسخ/المشاركة اليدوية؛ `NO_DEBT` إن لا دين. النواة لا ترسل شيئا |

### الأصناف والمخزون

| الدالة | المدخلات | المخرج / أخطاء خاصة |
|---|---|---|
| `addItem(state, input)` | `{name*, unit='حبة', barcode, purchasePrice=0, salePrice=0, quantity=0, lowStockThreshold=0, expiryDate, note, date}` | `DUPLICATE_BARCODE` |
| `updateItem(state, id, patch)` | كل ما سبق عدا `quantity`، مع `date` | الكمية مباشرة تُرفض؛ تغيير الأسعار يُدقَّق؛ `barcode:null` و`expiryDate:null` يزيلان |
| `getItem / listItems` | — | القائمة بالاسم العربي |
| `searchItems(state, query)` | نص | باركود مطابق تماما يعيد صنفه وحده؛ وإلا بحث اسم متسامح عربيا (همزات/ة/ى/تشكيل) وباركود جزئي؛ فارغ = الكل |
| `adjustStock(state, input)` | `{itemId*, countedQuantity*≥0, reason*, date}` | سجل تسوية فيه قبل/بعد/`delta` |
| `lowStockItems(state)` | — | `quantity <= lowStockThreshold`، الأقل أولا |
| `expiringItems(state, {date?, withinDays=30}?)` | — | مع `daysLeft` و`expired`، تشمل المنتهية، الأقرب أولا |

### البيع والمرتجع والإلغاء

| الدالة | المدخلات | المخرج / أخطاء خاصة |
|---|---|---|
| `createSale(state, input)` | `{type*:'cash'\|'credit', customerId (إلزامي للآجل، جائز للنقدي), lines*[{itemId, quantity, unitPrice?}], discount=0, paid, date, note}` | البيع كاملا. نقدي: `paid` افتراضيا المجموع ويجب أن يساويه. آجل: `paid` مقدم افتراضيا 0. `INSUFFICIENT_STOCK`، `CREDIT_LIMIT_EXCEEDED` (الدين الحالي + متبقي البيع > الحد)، `DUPLICATE_LINE` (ادمج الصنف في سطر)، خصم/مدفوع زائد `INVALID_AMOUNT` |
| `getSale / listSales(state, {from,to,customerId,status}?)` | — | الأحدث أولا |
| `createReturn(state, input)` | `{saleId*, lines*[{itemId, quantity}], date, note}` | سجل مرتجع فيه `netValue, debtReduction, cashRefund`. `SALE_CANCELLED`، `RETURN_EXCEEDS_SALE`، تاريخ قبل البيع `INVALID_DATE` |
| `cancelSale(state, id, {reason*, date?})` | — | البيع الملغي. `SALE_CANCELLED`، `SALE_HAS_RETURNS`، `CANCEL_WOULD_BREAK_BALANCE` |

`unitPrice` في سطر البيع سعر خاص لهذه الفاتورة فقط ولا يغيّر الصنف. خصم يساوي المجموع
(بيع بصفر) مسموح. بيع آجل مدفوع كاملا مسموح ودينه صفر.

### الموردون والمشتريات والمصروفات

| الدالة | المدخلات | المخرج / أخطاء خاصة |
|---|---|---|
| `addSupplier / updateSupplier` | `{name*, phone, note, openingBalance, date}` / patch مماثل | افتتاحي يقلب المستحق سالبا يُرفض |
| `getSupplier / listSuppliers / supplierBalance` | — | مع `balance` = المستحق للمورد |
| `supplierStatement(state, id)` | — | `{supplier, entries[], balance}`؛ الأنواع `opening, purchase, payment, manual_purchase` |
| `createPurchase(state, input)` | `{supplierId*, lines*[{itemId, quantity, unitCost?, salePrice?}], paid=0, date, note}` | الشراء؛ `unitCost` افتراضيا سعر شراء الصنف الحالي؛ مدفوع زائد يُرفض |
| `listPurchases(state, {from,to,supplierId}?)` | — | الأحدث أولا |
| `recordSupplierPayment(state, input)` | `{supplierId*, amount*>0, date, note}` | `NO_DEBT`، `PAYMENT_EXCEEDS_DEBT` |
| `addExpense(state, input)` | `{category*, amount*>0, date, note}` | المصروف؛ البند نص حر |
| `listExpenses(state, {from,to}?)` | — | الأحدث أولا |

### عمليات مبلغ فقط

| الدالة | المدخلات | المخرج / أخطاء خاصة |
|---|---|---|
| `recordManualDebt(state, input)` | `{customerId?, customerName?, amount*>0, note?, date?}` | سجل `debt` بـ`paid=0`. بلا معرف فالاسم إلزامي: مطابقة مطبَّعة لموجود واحد أو إنشاء بالاسم فقط ذرّيا. `CREDIT_LIMIT_EXCEEDED` لحد مضبوط مسبقا، `PERIOD_CLOSED`، `NOT_FOUND` لمعرف غير موجود، `INVALID_INPUT` لاسم مفقود أو لأكثر من زبون بالاسم نفسه |
| `recordManualCashSale(state, input)` | `{amount*>0, note?, date?}` | سجل `cash_sale` بـ`paid=amount` يدخل الصندوق |
| `recordManualSupplierPurchase(state, input)` | `{supplierId?, supplierName?, amount*>0, paid?=0, note?, date?}` | سجل `supplier_purchase` بلا أصناف؛ إنشاء/مطابقة مورد بالاسم كالزبون؛ `paid` خارج `0..amount` يُرفض |
| `listManualEntries(state, {from?, to?, type?}?)` | `type` من `debt, cash_sale, supplier_purchase` | الأحدث أولا، نسخ عميقة؛ نوع غير معروف `INVALID_INPUT` |

كل عملية تُدقَّق (`manual.debt` / `manual.cashSale` / `manual.supplierPurchase`،
وإنشاء الزبون/المورد الضمني له سطر إنشائه) بوصف عربي بلا معرف داخلي. القبض
والدفع اللاحقان `recordCustomerPayment` / `recordSupplierPayment` كالمعتاد.

### الصندوق والتقارير والتدقيق وCSV

| الدالة | المدخلات | المخرج |
|---|---|---|
| `cashFlow(state, {from?, to?}?)` | فترة شاملة الطرفين؛ غياب حد = مفتوح | `{from, to, cashFromSales, customerPayments, returnRefunds, cancellationRefunds, purchasePayments, supplierPayments, expenses, cashIn, cashOut, net}` — `cashFromSales` يشمل نقد المبلغ فقط و`purchasePayments` مدفوع شرائه، مرة واحدة لكل منهما |
| `closeDay(state, input)` | `{countedCash*, openingCash?, date, note}` | سجل إغلاق (أعلاه)؛ تاريخ ≤ آخر إغلاق `PERIOD_CLOSED` |
| `reopenLastClosing(state, {date?}?)` | — | الإغلاق المحذوف؛ `NOT_FOUND` إن لا إغلاق. يُدقَّق |
| `listClosings(state)` | — | الأحدث أولا |
| `dashboard(state, {date?}?)` | — | `{date, demo, salesToday, returnsToday, netSalesToday, salesCountToday, cashInToday, cashOutToday, netCashToday, expensesToday, estimatedProfitToday, manualDebtToday, manualCashSalesToday, manualSalesToday, totalCustomerDebts, debtorsCount, topDebts[≤5], totalSupplierDues, customersCount, itemsCount, suppliersCount, lowStock[], expiringSoon[] (30 يوما), lastClosing\|null}` — الديون والمستحقات حالية، وباقي «اليوم» لتاريخه |
| `periodReport(state, {from?, to?, topLimit=10}?)` | — | أدناه |
| `listAuditLog(state, {from?, to?}?)` | — | الأحدث أولا؛ كل عملية مالية/مخزون وأسعار وإغلاق وافتتاحيات |
| `exportCSV(state, kind)` | `customers, items, sales, expenses, suppliers, purchases` | نص CSV بـBOM وCRLF لExcel، عناوين عربية، هروب اقتباس/فواصل/أسطر، وحماية من صيغ Excel في النصوص. الأعمدة كما كانت: دين/نقد المبلغ فقط أسطر موسومة «آجل/نقدي (مبلغ فقط)» في `sales` وشراؤه في `purchases`، بعمود أصناف «مبلغ فقط — بلا أصناف»؛ المعرف يبقى في هذا التصدير التقني |

`periodReport` يعيد: `from, to, grossSales` (قبل الخصم)`, discounts, salesTotal,
cashSalesTotal, creditSalesTotal, salesCount, returnsCount, returnsNet, netSales,
costOfGoodsSold, expensesTotal, estimatedProfit, purchasesTotal,
manualDebtTotal, manualCashSalesTotal, manualSalesTotal` (= الدين + النقدي)`,
manualPurchasesTotal, manualEntriesCount` (كل عمليات المبلغ فقط في الفترة، شراؤها معها)`,
cashFromSales,
customerPayments, collected` (= `cashIn`)`, returnRefunds, cancellationRefunds,
purchasePayments, supplierPayments, cashIn, cashOut, netCash, customerDebtsAtEnd,
supplierDuesAtEnd, topDebts[{customerId,name,phone,balance}],
supplierDues[{supplierId,name,phone,balance}],
topItems[{itemId,name,unit,soldQuantity,returnedQuantity,netQuantity,grossRevenue}]`.
تنبيهات للعرض: أرقام المبيعات لبيعات الأصناف النشطة وحدها، وأرقام `manual*`
للمبلغ فقط وحدها، وأرقام النقد لحركات فعلية (تشمل مدفوع بيع أُلغي لاحقا ونقد
المبلغ فقط) — لا تجمعها في رقم واحد ولا تسمِّ مبيعات المبلغ فقط ربحا.
و`grossRevenue` للصنف قبل خصم الفاتورة ناقص مرتجعاته قبل الخصم، فسمّه
«مبيعات الصنف قبل الخصم».

## رموز الأخطاء

`INVALID_INPUT, INVALID_AMOUNT, INVALID_QUANTITY, INVALID_DATE, NOT_FOUND,
DUPLICATE_BARCODE, DUPLICATE_LINE, INSUFFICIENT_STOCK, CREDIT_LIMIT_EXCEEDED,
NO_DEBT, PAYMENT_EXCEEDS_DEBT, RETURN_EXCEEDS_SALE, SALE_CANCELLED,
SALE_HAS_RETURNS, CANCEL_WOULD_BREAK_BALANCE, PERIOD_CLOSED, INVALID_STATE,
INVALID_BACKUP, UNSUPPORTED_VERSION, NOT_EMPTY, NOT_DEMO`

كلها برسائل عربية تسمي الرقم والسبب؛ الواجهة تعرض `err.message` كما هي ولا تخترع بديلا.

## مثال

```js
const C = window.GroceryCore;
let state = C.createState({ shop: { name: 'بقالة النور' } });
const rice = C.addItem(state, { name: 'أرز بسمتي', unit: 'كجم',
  purchasePrice: 900, salePrice: 1100, quantity: 50, lowStockThreshold: 10 });
const c = C.addCustomer(state, { name: 'محمد الحمادي', creditLimit: 60000 });
try {
  const sale = C.createSale(state, { type: 'credit', customerId: c.id,
    lines: [{ itemId: rice.id, quantity: 2.5 }], paid: 1000 });
  save(state); // بعد النجاح فقط
} catch (e) { showError(e.message); } // الحالة لم تتغير
```

## حدود النسخة 2

عملة واحدة ودفتر واحد ومستخدم واحد؛ لا حذف/تعديل فواتير أو عمليات مبلغ فقط
مسجلة، لا إلغاء شراء، لا ربح ولا تكلفة لمبيعات المبلغ فقط،
لا دفعات مخصصة لفاتورة، لا دفع مسبق يتجاوز الدين، لا وحدات متعددة للصنف،
تاريخ انتهاء واحد للصنف لا لكل دفعة، التكلفة آخر سعر شراء لا متوسط مرجح،
تسويات الجرد خارج الربح، ولا مزامنة أو شبكة أو تشفير — النسخة الاحتياطية JSON مكشوفة.

الاختبارات: `node --test tests/*.test.js`.
