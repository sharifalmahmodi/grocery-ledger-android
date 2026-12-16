# دفتر البقالة — Offline Grocery Ledger for Yemen

An Arabic, RTL Android ledger for a small grocery shop, built to work
**entirely offline**: the APK requests no permissions at all, including no
`INTERNET` permission, and the ledger lives in app-private storage on the
phone.

> **Status: test build 0.2.0, not a final release.** Version 0.1.0 was
> installed on the developer's phone on 16 December 2026 and an expense was
> recorded successfully; that real test showed item/invoice-style accounting
> was too heavy for a manual Yemeni grocery, so 0.2.0 makes the paper-ledger
> flow primary. After receiving 0.2.0, the developer said the app is now good
> and asked for it to be uploaded; the specific checks behind that verdict
> were not itemized. It has no shop users or sales, and is debug-signed, not
> signed for distribution.

## Screenshots

Real captures of the interface running in a local headless Chromium browser
at a 390×844 phone viewport, with clearly labelled demo data. They are not
phone screenshots.

| Home | Record a debt | Debts | Reports |
|---|---|---|---|
| ![Home with demo data](docs/screenshots/01-home-demo.png) | ![Name and amount only](docs/screenshots/02-manual-debt.png) | ![Open debts](docs/screenshots/03-debts.png) | ![Period report](docs/screenshots/04-reports.png) |

## What it does

Yemeni riyal only, integer money amounts, and plain Arabic aimed at a
shopkeeper who keeps a paper notebook. The home screen is one number (cash
in today), four large buttons — **record a debt (name + amount + optional
note), collect a debt, cash sale by amount, expense** — and the latest
movements. No item, stock, barcode, invoice number, phone, or credit limit
is required for daily use, and internal IDs never appear in the interface or
shared texts. Itemised sales, stock, suppliers, and advanced reports remain
available under "More" for shops that want them; supplier purchases can also
be recorded by amount alone. Amount-only sales are reported separately with
their cost explicitly unknown, so they never enter an invented profit figure.
Version 0.1.0 data migrates in place without loss.

- **Customers and debt** — opening balances, optional credit limits,
  statements with the balance after every movement, collections, and a
  manual reminder text the owner sends themselves.
- **Sales** — multi-item cash or credit sales with search and text barcode,
  discount, amount paid now and remaining balance, a text invoice, item
  returns from a specific sale, and documented sale cancellation.
- **Items and stock** — units, purchase and sale prices, low-stock limits,
  optional expiry dates and unique text barcodes, documented stock counts,
  low-stock and expiry lists.
- **Suppliers** — opening balances, multi-item purchases that increase stock
  and update the last purchase price, payments and statements.
- **Cash** — expenses and a daily closing that compares expected cash with
  counted cash and shows the difference.
- **Reports** — period sales, purchases, expenses, debts as of the period
  end, largest debts, best-selling items, and an explicitly *estimated*
  operating profit: net sales after returns and discounts, minus the cost
  of goods sold recorded at sale time, minus expenses.
- **Data safety** — an audit log, manual JSON backup and restore with
  structural validation, and CSV exports. Demo data is labelled on every
  screen and can be deleted to start empty.

## Invariants

The accounting core is deliberately strict, because this is money data:

- Every operation is atomic: it runs on a copy, validates the whole state,
  and writes back only on success. A rejected operation leaves the state
  byte-for-byte unchanged, and the tests prove that.
- No sale above available stock, no collection larger than the debt, no
  negative or fractional money, no exceeding a customer's credit limit.
- Returns allocate the original discount proportionally and never drive a
  debt negative; cancellation is refused when it would corrupt balances.
- Closed days refuse back-dated movements until the closing is reopened.
- On Android, saving is an atomic file write with a previous-version
  fallback; if the write fails, the interface rolls back instead of showing
  a ledger that is not on disk.

## Architecture

No dependencies anywhere.

- `app/src/main/java/.../MainActivity.java` — a single native Java activity
  hosting a locked-down WebView that can only load bundled assets, plus a
  small bridge for atomic storage, Storage Access Framework export/import,
  and manual text sharing. See [docs/BRIDGE.md](docs/BRIDGE.md).
- `app/src/main/assets/core.js` — the pure accounting and inventory core,
  shared unchanged between the WebView and Node tests. See
  [docs/CORE-API.md](docs/CORE-API.md).
- `app/src/main/assets/index.html`, `app.js`, `styles.css` — the Arabic RTL
  interface, with no network resources, fonts, or libraries.
- `tests/` — 51 tests on Node's built-in test runner.

`minSdk 24` (Android 7.0) because old shop phones are the target;
`targetSdk 35`. The JavaScript avoids very modern syntax, but an old WebView
engine has not been tested on real hardware yet.

## Build and test

```bash
node --test tests/*.test.js        # 51 core tests, nothing to install
./gradlew --no-daemon assembleDebug
```

See [docs/BUILDING.md](docs/BUILDING.md) for toolchain versions and an honest
note on what was proven locally: the first development environment could not
let Gradle download the Android Gradle Plugin, so the inspected debug APK was
built directly with the official SDK tools via `tools/build_debug_apk.sh`.
The Gradle path is exercised by CI in
[`.github/workflows/android.yml`](.github/workflows/android.yml), which also
fails the build if an `INTERNET` permission ever appears.

## Known limits

One shop, one currency, one user. No purchase cancellation (correct a
purchase with a documented stock count), no editing recorded invoices,
collections are not allocated to a specific invoice, one expiry date per
item rather than per batch, cost is the last purchase price rather than a
weighted average, stock adjustments sit outside estimated profit, and the
JSON backup is unencrypted — keep it somewhere private. This is a shop
ledger, not legal or tax accounting.

Developed with AI assistance. No licence has been chosen yet.
