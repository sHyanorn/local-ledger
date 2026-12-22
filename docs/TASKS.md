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

## 0.5.0
- [x] A vault opened by 0.5.0 no longer opens in 0.4.1 or earlier, nor do its backups restore there: its database moves to schema version 11. Make a backup with 0.4.1 before upgrading
- [x] OFX and QFX statements open in the import page with no column wizard, and a row is a duplicate when the account holds its FITID, date and amount (D058)
- [x] A CSV row is a likely duplicate of a transaction imported with a FITID by amount and date alone (D058)
- [x] A row whose FITID the account holds under another date or amount is a likely duplicate of that transaction and starts unselected (D058)
- [x] The column wizard reads amounts with a decimal comma, such as 12,50 or 1.250,00 €, when asked (D060)
- [x] After an import, the ledger's balance is compared with the closing balance a CommBank, NAB, Westpac, OFX or QFX file states (D054, D059)
- [x] The import page shows the balance check for the selected rows before Import (D055)
- [x] A first import into an empty account can set its opening balance from the file, and undoing the import puts back the one it replaced unless the user has changed it since (D055)
- [x] No opening balance is offered for an account the file gives a row that cannot be read, since it would take in that row (D055)
- [x] Check Balance… compares an account's balance with one the user types for a date (D054)
- [x] Export every transaction of every account to one CSV file (D056)
- [x] Automatic backups to a chosen folder at each lock that follows a change, keeping the newest 20 (D057)
- [x] A failed automatic backup deletes no earlier file, and the next unlock tries again and says if that fails (D057)
- [x] While automatic backups are off, Settings says that changes since the last backup are only on this computer (D057)
- [x] While automatic backups are off, the overview says so (D057)
- [x] A release page lists what its version changed (D038)
- [x] The test that keeps likely duplicates from comparing every pair of rows counts the candidates read, not the time taken, so a busy machine does not fail it
- [x] Tests of backups after a password change, a recovery or a restore allow 30 s on a busy machine, and the test of the notice after a failed backup leaves no directory behind; a test checks that each sealing of a key draws a new nonce
- [x] A CSV file of 50,000 rows and a header opens; the header no longer counts against the limit (D023)
- [x] Electron 45.3.1, which no longer trusts certificates from eMudhra's revoked RSA intermediates
- [x] An OFX or QFX file with text in CDATA sections, or a closing balance without an amount, opens; such a balance is not checked (D059)
- [x] Tests check that an account given the rows of two statements gets no balance check or opening balance, and that the release workflow stops a tag while Unreleased lists a change
- [x] An OFX row whose amount's sign contradicts its DEBIT or CREDIT type is listed as unreadable, and its account is offered no opening balance (D058)
- [x] A CSV row that a line break in quotes spans is reported at its first line, and a CRLF in quotes counts as one line

## Unreleased
- [x] A vault opened by 0.6.0 no longer opens in 0.5.0 or earlier, nor do its backups restore there: its database moves to schema version 14. Make a backup with 0.5.0 before upgrading
- [x] Split a transaction into 2 to 20 lines in their own categories that add up to its amount; reports, budgets, the category filter, search and exports count each line in its category (D061)
- [x] A Linux x64 AppImage on the Releases page, listed in `SHA256SUMS`; CI builds it and runs the packaged app's checks against it (D062)
- [x] A Linux x64 deb for Ubuntu and Debian, whose AppArmor profile lets the app start sandboxed where Ubuntu restricts user namespaces; CI installs it on Ubuntu 24.04 and runs its self-test there (D063)
- [x] Started with a switch it refuses, the app shows an error box before it closes, where it only printed a line (D010)
- [x] Schedule a transaction that repeats every 1 to 99 days, weeks, months or years; each time the vault opens, the app adds what is due, or takes a transaction the account already has within 4 days, and says how many of each (D064)
- [x] OFX and QFX investment statements open: their cash transactions are imported and matched by FITID, and the import page counts the investment transactions left out; a file with only investment transactions is refused with a reason that says so (D065)
- [x] plist, which writes the macOS app's Info.plist at build time, held at 5.1.2 by an override for a published advisory (D011)
- [x] A balance that matches the bank's is kept: the account's page says to which day it is checked, or how far its latest check is off, and adding, editing or deleting a transaction asks first when it would move a checked balance; D066 says which other changes ask
- [x] A rule also matches the payee without its numbers, so one is offered for a payee such as WOOLWORTHS 1111 NEWTOWN and matches its other stores; existing rules may match more rows of the next import, and no category already set changes (D067)
- [x] An older file imported after a newer one offers its opening balance in place of the one the newer import set, so both orders end at the same balance; one the user typed is never replaced (D068)
- [x] While the balance differs from the bank's, the import page lists the account's transactions from the file's first day to that of the bank's balance that no row of the file matches, such as a purchase in the ledger twice (D069)
- [x] The transaction search also finds amounts: 75.85 finds both signs and -75.85 money out (D018)
- [x] The setup page and the backup dialog say that a backup opens only with the password it was made under, and what the recovery key opens (D050)
- [x] A new vault starts with 16 common categories (D070)
- [x] In a narrow window the transaction list drops the account and then the category, where the description had no width and the amount lay outside the window (D018)
- [x] Select many transactions in the list, or all that match the filter, and set their category at once, with Undo; split transactions and transfers keep theirs (D071)
- [x] A release also starts by hand on GitHub's Actions page: on main the run makes the version's tag and drafts its release, on another branch it publishes nothing (D038)

## Nice to have
- [ ] Open an exported workbook in Excel and Numbers, which have not been tried (D030); and see the sidebar vibrancy on a real Mac (D037)
- [ ] Check the bank layouts against real exports, should any become available (D024): every check so far used public, made-up samples
