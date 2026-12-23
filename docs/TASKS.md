# Tasks

## M0 Setup
- [x] Scaffold a React + TypeScript project with electron-vite and add Zustand
- [x] Configure oxlint, Prettier, Vitest and Playwright
- [x] Apply the Electron security configuration from CLAUDE.md and write tests for it
- [x] Open an encrypted database under Electron on Ubuntu, Windows and macOS; package Windows and macOS and check the result
- [x] CI: lint, type check, unit tests, e2e tests and the native checks

## M1 Encrypted storage
- [x] Argon2id key derivation and parameter configuration
- [x] Open the encrypted database, create tables, run migrations
- [x] First-run password setup and unlock screen
- [x] Idle auto-lock
- [x] Change the master password
- [x] Encryption tests
- [x] Keep keys in Buffers and zero them after use; state in `docs/SECURITY_DESIGN.md` what cannot be wiped (the master password arrives over IPC as a string)

## M2 Data core
- [x] Typed IPC API with zod validation
- [x] CRUD for accounts and categories
- [x] Transaction list, search, filtering and editing; extend the lock test to check that no fake transaction text survives a lock
- [x] `npm run seed` fake data generator

## M3 Import and categorization
- [x] CSV parsing and generic column-mapping wizard
- [x] Templates for the four Australian banks (tested with hand-made sample files)
- [x] Cross-check the bank templates with public sample files; state that they are unverified against real exports (D024)
- [x] Import preview and duplicate detection
- [x] Rule engine and "create a rule after a manual change" prompt
- [x] Deleting a category that rules point to: say how many, and what happens to them
- [x] Transfers: when both accounts' CSVs are imported, one transfer appears twice (out of one, into the other); detect the pair and keep it out of M4's income and spending

## M4 Budgets and reports
- [x] Budget setup and overspending alerts
- [x] Overview and report charts, reading income and spending from `report_transactions` so paired transfers stay out (D027)
- [x] Excel and PDF export, preferring options with few dependencies; text cells written as text, and any CSV export escaping cells that start with `=`, `+`, `-`, `@`, a tab or a line break, full-width forms included (SECURITY_DESIGN)

## M5 Polish and release
- [x] UI polish in a restrained, native-feeling style, dark mode, keyboard shortcuts; a setting for the auto-lock time; dropping a CSV file on the window to import it (D032, D036, D037)
- [x] Import preview at the 50,000-row limit: it took about 4 s to show and up to 1 s per checkbox; now about 0.2 s and 15 ms (D035)
- [x] Delimiter detection: a two-line tab-separated file with comma thousands separators was read as comma-separated, and a semicolon file with unquoted semicolons in descriptions split wrongly
- [x] A home-currency setting for budgets (D028, D032)
- [x] Encrypted backup and restore (D033, D034)
- [x] Release workflow: macOS and Windows installers, checksums and provenance attestation (D006)
- [x] Playwright end-to-end tests, including the whole flow from setting a password to exporting
- [x] Complete `docs/SECURITY_DESIGN.md`
- [x] English README, screenshots and GIFs; publish the first release

## 0.2.0 Hardening
- [x] Migrations run beside a copy of the database, with foreign keys off (D039)
- [x] Backups and exports are saved through a temporary file (D040)
- [x] Restore from the locked page; a checksum in `vault.json` tells damage from a wrong password (D034, D041)
- [x] Undoing an import keeps the rows a later import also held (D042)
- [x] A note after a password change; AA contrast; axe-core in the end-to-end tests (D043, D044)
- [x] Docs: what is and is not encrypted, the sealed layouts, the limits of upgrading

## 0.2.1
- [x] An import pairs a transfer on its own only when the descriptions show one (D046)
- [x] Unit tests on Windows and macOS in CI
- [x] The same `app.asar` from any build path, checked in CI (D038)
- [x] Docs: what an import fingerprint is (D025); why the database keeps SQLCipher 4's own format (D002)

## 0.3.0 Vault host
- [x] The vault, its database, imports, exports and backups run in a utility process that ends at every lock (D047)
- [x] A lock lets the calls under way settle for at most 30 s, then kills the host (D047)
- [x] A memory test reads every process of the app on Linux, Windows and macOS, unlocked, after a lock and 30 s later, and fails if the main process, or any process after a lock, holds vault data, the password or a key beyond the copies SECURITY_DESIGN lists
- [x] Docs: what each process holds in memory, and what 0.2.1 left there after a lock

## 0.4.0 Archiving and the recovery key
- [x] Archive an account: hide it from lists while keeping its transactions (D048)
- [x] Recovery key: a random key, shown once, that also seals the data key (D049, D050)
- [x] A form that takes a password overwrites what Chromium and Windows keep of it, and, but for Restore at setup, closes with a new page (D051)
- [x] The code review's fixes: `vault.json` is written whole, and tests and checks fail when what they name breaks

## 0.4.1
- [x] An imported transaction is a likely duplicate only when the words of one payee include all of the other's; the import page counts the likely duplicates left unselected and asks before importing without them (D052)
- [x] Reports count uncategorized money in as income and money out as spending (D052)
- [x] cross-spawn, vite and tar updated for published advisories, with an override that holds tar at 8.1.9 (D011)

## 0.5.0 - 2026-12-23
Changes since 0.4.1. D numbers name entries of [DECISIONS.md](https://github.com/sHyanorn/local-ledger/blob/main/docs/DECISIONS.md).

### Before you upgrade from 0.4.1 or earlier
- [x] A vault opened by 0.5.0 no longer opens in 0.4.1 or earlier, nor do its backups restore there: its database moves to schema version 14. Make a backup with the version you have before upgrading. To go back to 0.4.1, install it again and restore that backup from the locked page; it lacks what you changed in 0.5.0. Vaults and backups of every earlier version open in 0.5.0
- [x] A rule also matches the payee without its numbers, so a rule for WOOLWORTHS NEWTOWN matches WOOLWORTHS 1111 NEWTOWN and one is offered for such a payee; existing rules may match more rows of the next import, and no category already set changes (D067)
- [x] In a comma-separated file, an amount with an unquoted decimal comma, such as -12,50, is listed as unreadable, where 0.4.1 imported -12.00. The column wizard reads amounts with a decimal comma, such as 12,50 or 1.250,00 €, when asked (D060)

### Added
- [x] OFX and QFX statements open in the import page with no column wizard. A row is a duplicate when the account holds its transaction ID (FITID), date and amount, and a likely duplicate, left unselected, when the account holds the ID under another date or amount; between such a file and a CSV file, amount and date alone make a likely duplicate (D058)
- [x] OFX and QFX investment statements open too: their cash transactions are imported, and the import page counts the investment transactions left out (D065)
- [x] The ledger's balance is compared with the balance a CommBank, NAB, Westpac, OFX or QFX file states, on the import page for the selected rows and again after Import; Check Balance… on an account's page compares it with a balance you type (D054, D055, D059)
- [x] While the balance differs from the bank's, the import page lists the account's transactions that no row of the file matches, such as a purchase in the ledger twice (D069)
- [x] A balance that matches the bank's is kept: the account's page says to which day it is checked, or how far its latest check is off, and adding, editing or deleting a transaction asks first when it would move a checked balance; D066 says which other changes ask
- [x] A first import into an empty account can set its opening balance from the file, and an older file imported later can move it back; an opening balance you typed is never replaced, and undoing the import puts back the one before unless you changed it since (D055, D068)
- [x] Split a transaction into 2 to 20 lines in their own categories that add up to its amount; reports, budgets, the category filter, search and exports count each line in its category (D061)
- [x] Schedule a transaction that repeats every 1 to 99 days, weeks, months or years; each time the vault opens, the app adds what is due, or takes a transaction the account already has within 4 days, and says how many of each (D064)
- [x] Automatic backups to a folder you choose at each lock that follows a change, keeping the newest 20; they are off until you turn them on in Settings, and while they are off the overview says so (D057)
- [x] Export every transaction of every account to one CSV file (D056)
- [x] Select many transactions in the list, or all that match the filter, and set their category at once, with Undo; split transactions and transfers keep theirs (D071)
- [x] The transaction search also finds amounts: 75.85 finds both signs and -75.85 money out (D018)
- [x] A new vault starts with 16 common categories; an existing vault gets none (D070)
- [x] Linux x64 packages: a deb for Ubuntu and Debian, whose AppArmor profile lets the app start sandboxed where Ubuntu restricts user namespaces, and an AppImage for other distributions (D062, D063)

### Changed and fixed
- [x] In a narrow window the transaction list drops the account and then the category, where the description had no width and the amount lay outside the window (D018)
- [x] A category set in the transaction list while a search or another account is still loading stays in the row, where the row went back to the category before until the list loaded again, though the new one was saved
- [x] A CSV file of 50,000 rows and a header opens; the header no longer counts against the limit (D023)
- [x] A CSV row that a line break in quotes spans is reported at its first line, and a CRLF in quotes counts as one line
- [x] The setup page and the backup dialog say that a backup opens only with the password it was made under, and what the recovery key opens (D050)
- [x] Started with a switch it refuses, the app shows an error box before it closes, where it only printed a line (D010)
- [x] Electron 45.3.1

## 0.5.1 - 2026-12-23
Changes since 0.5.0. D numbers name entries of [DECISIONS.md](https://github.com/sHyanorn/local-ledger/blob/main/docs/DECISIONS.md).

- [x] If 0.5.0 or earlier read wrong amounts from a CSV file, undo that import before you import the file again: open Settings and choose Undo… beside the file under Imports. Otherwise 0.5.1 adds the rows it now reads right as new ones beside the wrong ones, and does not say so. This concerns files with debit or credit in a separate column, files whose account number was read as the amount, and files whose amount before the fee was read in place of the net amount
- [x] A CSV file whose dates fit two orders of day and month asks which is right before it can be imported, where a file of an unknown bank was read day first without a word (D072)
- [x] A CSV file that writes amounts without a sign and debit or credit in another column is read by those words, where every purchase was read as money in; the column can be changed under Columns…, and the import page says when a file's rows are all or mostly money in (D073)
- [x] A CSV file with separate columns for money out and in whose debits are written below zero, such as -24.00, is read, where each such row was unreadable; and the message after an import says how many rows could not be read and were left out (D074)
- [x] A row to import is matched to the nearest transaction of its amount first over the whole file, where a row some days off could take the transaction of another row's own day, which was then imported a second time; a file that an earlier version imported with other descriptions is found too, even where you have changed them (D058); dates of scheduled transactions had the same fault (D075)
- [x] A CSV file of any bank that states the balance after each row is compared with the ledger and can set the opening balance, as those of CommBank, NAB and Westpac are; the import page says when the balance moves against the amounts, and Columns… shows the balance column. A fee in a column of its own is taken off the amount where the balance proves it, and the page says when it is not (D076)
- [x] Lines above the table of a CSV file, such as an account's name and a period, are found and left out, where no row of such a file could be read; the import page says how many, and Columns… can change it (D077)
- [x] In a CSV file of another bank, the amount and description columns are found by their names first, where an account number could be read as the amount, and the import page says which of several amounts it reads; a row in another currency than the account's is not imported; tried on made-up files in the layouts of 25 other banks and card issuers. Rows the bank gives as pending or reverted are left out and counted, unless the balance shows that they moved the account, and € and £ are read with a decimal point too (D078)
- [x] The overview, the reports and a month's Excel and PDF statement say how many possible transfers still count as income and spending (D079)
- [x] The overview of a vault with no account says to add one first, and has the button for it (D080)
- [x] An import that finds the drive full says so, where it only said that the rows could not be imported (D081)
- [x] The sidebar no longer scrolls sideways; a long account name is shortened and its balance stays whole

## 0.5.2 - 2026-12-23
Changes since 0.5.1. D numbers name entries of [DECISIONS.md](https://github.com/sHyanorn/local-ledger/blob/main/docs/DECISIONS.md).

- [x] A transaction opened just after a change of many categories showed its old category, and Save wrote it back. It now opens as it is stored, with its payee, note and split lines
- [x] A CSV file with the columns Amount and AUD Equivalent had 15,000 yen imported as 15,000 dollars. The amount in the account's currency is now read where every row has it, and otherwise the import page says which column is read. If you imported such a file before, undo that import in Settings first (D082)
- [x] The Budgets page now says how many possible transfers still count, as the overview and the reports do (D079)
- [x] With the computer's clock years ahead, opening the vault added every scheduled transaction up to then. The app now asks before it adds more than three of one schedule, or one more than a year after your newest transaction (D083)
- [x] The preview of a file with thousands of equal amounts on one day took from many seconds to many minutes. 10,000 such rows now take less than a second

## Nice to have
- [ ] Open an exported workbook in Excel and Numbers, which have not been tried (D030); and see the sidebar vibrancy on a real Mac (D037)
- [ ] Check the bank layouts against real exports, should any become available (D024): every check so far used public, made-up samples
