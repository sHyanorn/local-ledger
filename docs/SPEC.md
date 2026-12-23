# local-ledger Specification

## 1. One-line summary

A personal finance desktop app whose data stays on the local machine in a database encrypted as a whole, beside a plaintext header that holds the key derivation settings and the sealed key: import bank CSV, OFX and QFX files, categorize automatically, set budgets, view monthly charts, and export to Excel, PDF and CSV.

## 2. Components

| Component | Contents |
|---|---|
| Desktop shell | Electron main, preload and renderer processes, a utility process for the vault, typed IPC, native menus, macOS, Windows and Linux packaging |
| Security | Whole-database encryption, Argon2id key derivation, Electron hardening, auto-lock |
| Interface | React + Zustand, macOS-style design, dark mode, keyboard shortcuts |
| Data processing | CSV parsing and column mapping, OFX reading, deduplication, rule-based categorization, export |

## 3. Scope

### Must have

- Set a master password on first launch and save the recovery key shown; unlock on every launch after that, or set a new password with the recovery key
- Account management: multiple bank or cash accounts
- CSV, OFX and QFX import
  - Built-in templates for common Australian bank formats (CommBank, NAB, ANZ, Westpac), plus a generic column-mapping wizard, which finds the columns of other layouts by their names and values (D078), below any lines above the table (D077), and leaves out rows the bank has not posted
  - OFX 1.x and 2.x statements and QFX files, one account per statement, with dates as the bank wrote them; a row in another currency than the account's is not imported (D058); of an investment statement only its cash rows (`INVBANKTRAN`), with a count of the investment transactions left out (D065)
  - Date and amount format detection, with a preview before import. When a file's dates fit two orders of day and month and the app does not know the bank, the page asks before the import (D072)
  - Money out and in by the sign of one column, by a column that says debit or credit, or by separate columns, also where one is written below zero (D074); the page says when a file it reads by the sign is all or mostly money in (D073)
  - Duplicate transaction detection: matches on date, amount and description (case and spacing aside), or on the bank's transaction ID (FITID), date and amount for a row that has one, and likely duplicates of the same amount within 4 days: any transaction entered by hand or imported with a FITID, another imported one whose payee shares its words, or one that an earlier version imported from the same row with another column as its description; for a row with a FITID, the transaction with that FITID whatever its date and amount, or else any transaction without one (D025, D052, D058)
  - Balance check: on the import page, following the rows selected, and after the import, the ledger's balance compared with the one a CommBank, NAB or Westpac file, or another CSV file with a balance after each row (D076), states at the end of its last day, or an OFX or QFX statement states as its closing balance; a first import into an account with no transactions and no opening balance can set its opening balance to the bank's before the file, and an older file imported later can replace the one an import set (D068); while the balance differs, the import page lists the account's transactions from the file's first day to that of the bank's balance that no row of the file matches (D069); on an account's page, with a balance and date the user types (D054, D055, D059). A balance that matches is kept with its day: the account's page says to which day it is checked, or how far its latest check is off, and adding, editing or deleting a transaction asks first when it would end a match; D066 says which other changes ask
- A new vault starts with 16 common categories, which the user can rename or delete (D070)
- Automatic categorization
  - User rules: if the description, or its payee without card and reference numbers, contains, starts with or is some text, assign it to a category (D067)
  - When the user changes a category manually, offer to create a new rule
- The category of many transactions set at once: picked in the list, or all that match the filter; it can be undone until the next such change (D071)
- Split transactions: an amount divided into 2 to 20 lines, each with its own category and note, counted by line in reports, budgets, the category filter and exports (D061)
- Scheduled transactions: one account's transaction repeated every 1 to 99 days, weeks, months or years, added when due each time the vault opens, unless the account already has it within 4 days (D064); many at once, or far ahead, only after a question (D083)
- Budgets: monthly budgets per category, with overspending alerts
- Charts: monthly income and expenses, category breakdown, trends
- Search and filtering
- Export: monthly reports in Excel and PDF; every transaction, with each account's opening balance, as one CSV file (D056)
- Auto-lock when idle
- Encrypted backup and restore; automatic backups at each lock to a folder the user chooses, the newest 20 kept (D057)
- Dark mode

### Nice to have

- Multiple currencies (AUD, CNY), with manually entered exchange rates
- Local machine-learning categorization (naive Bayes, fully offline)
- Update notice: a menu item that opens the GitHub Releases page (implemented: Help → Check for Updates…, D036)

### Out of scope

- Cloud sync
- Bank API connections

## 4. Architecture

```
┌───────── Renderer process (sandbox) ─────────┐
│ React + Zustand                              │
│ window.ledger.* (typed API from preload)     │
└──────────┬───────────────────────┬───────────┘
           │ port (zod-validated)  │ IPC: port, lock, page
┌──────────▼─────────────────┐ ┌───▼────────────────────────┐
│ Vault host (utility)       │ │ Main process               │
│  vault: password →         │ │  windows, menus, auto-lock │
│   Argon2id → sealed DB key │◄┤  dialogs and PDF printing  │
│  db: SQLCipher-compatible  │ │   for the host             │
│   encrypted SQLite         │ │  starts the host, ends it  │
│  import / export / rules / │ │   at every lock            │
│   backup                   │ │                            │
└────────────────────────────┘ └────────────────────────────┘
```

The vault host opens and reads the vault, and every lock ends it; the next page gets a new one (D047).

Encryption scheme:

- The whole database is encrypted with `better-sqlite3-multiple-ciphers` (SQLCipher v4 scheme) under a random 32-byte data key
- A key derived from the master password with Argon2id seals the data key (AES-256-GCM); when the vault has a recovery key, a key derived the same way from it seals the data key again; `vault.json` holds the salts, the Argon2id parameters and the sealed keys, in plaintext
- Changing the master password, recovering with the recovery key, or making or removing one draws a new data key and re-encrypts the database into a new file; replacing `vault.json` commits the change (D013, D050)
- A backup file is the encrypted database itself plus version information
- Details and limits: `docs/SECURITY_DESIGN.md`

## 5. Data model

```
accounts(id, name, type, currency, opening_balance_cents, archived, created_at)
transactions(id, account_id, date, amount_cents, description, category_id,
             import_batch_id, hash, fitid, notes, edited, created_at)
split_lines(transaction_id, position, amount_cents, category_id, note)
categories(id, name, parent_id, color, icon)
rules(id, pattern, match_type, category_id, priority)
rule_dismissals(key)
budgets(id, category_id, month, amount_cents)
import_batches(id, file_name, row_count, imported_at)
import_skips(batch_id, transaction_id)
import_openings(batch_id, account_id, replaced_cents, set_cents)
import_mappings(signature, mapping)
transfer_links(out_id, in_id, status)
schedules(id, account_id, description, amount_cents, category_id, notes,
          unit, every, first_date, end_date, times)
schedule_occurrences(schedule_id, date, transaction_id)
balance_checks(account_id, date, bank_cents, import_batch_id)
settings(key, value)
category_amounts: each transaction without lines, and the lines of each split one
report_transactions: category_amounts minus both sides of confirmed transfers
```

All amounts are stored as integers (cents). An imported transaction's `hash` is its fingerprint, which starts with `fitid:` when it comes from a FITID, and `fitid` holds that FITID (D025, D058); `edited` marks a change by the user. An archived account leaves the sidebar's list of accounts and the account pickers, except for a transaction already in it; its transactions still count everywhere (D048). Rules match by "contains", "starts with" or "is" (D026). Transfers are pairs of transactions (D027). A split transaction keeps its own row and has no category of its own; its lines in `split_lines` add up to its amount, and reports and budgets read them through `category_amounts` (D061). `import_skips` names the transactions an import left out because an earlier import had brought them in (D042). `import_openings` holds the opening balance an import set for an account and the one it replaced, which undoing the import puts back unless the user has changed it since (D055). Each date a schedule has handled is a row of `schedule_occurrences`, with the transaction it added or took, or none once that transaction is deleted or while the account is archived (D064). `balance_checks` holds the bank's balance of an account at the end of a day, kept when the ledger's matched it, with the import that brought it, if any (D066). Preferences are rows of `settings`, read with defaults for missing keys (D032). `categories.color`, `categories.icon` and `import_batches.row_count` are in the schema but unused: an import writes `row_count`, and nothing reads any of them.

## 6. Interface

- Sidebar: Overview, Transactions, Transfers (pairs to review), Scheduled, Budgets, Reports, Settings
- Overview: with no account yet, the first step and its button (D080); this month's income and expense cards, how many possible transfers they count (D079), budget progress, recent transactions
- Style: modeled on native macOS apps, with the system font, a translucent sidebar, subtle animations and keyboard shortcuts
- All demo screenshots use fake data

## 7. Testing strategy

- Unit tests: CSV parsing (sample files for each bank), OFX reading (sample files of each version and damaged copies of them), deduplication, rule matching, amount calculations
- Security tests: the renderer cannot access `require` or `process`; invalid IPC arguments are rejected; data is unreadable after locking
- Encryption tests: the database file cannot be opened with plain SQLite; a wrong password cannot unlock it
- End-to-end tests: the full flow of setting a password, importing, categorizing, budgeting and exporting

## 8. Deliverables

- macOS and Windows installers and a Linux deb and AppImage (GitHub Releases), unsigned (D006), with SHA-256 checksums and a build provenance attestation
- English README: screenshots, GIFs, security design notes, download links, first-launch steps on each platform, and how to verify a download
- `docs/SECURITY_DESIGN.md`: Electron hardening checklist and encryption scheme
