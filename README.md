# Local Ledger

[![CI](https://github.com/sHyanorn/local-ledger/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/sHyanorn/local-ledger/actions/workflows/ci.yml?query=branch%3Amain)

A personal finance desktop app for macOS, Windows and Linux that keeps everything on your computer, in an encrypted database. Import bank CSV, OFX and QFX files, categorize transactions with rules, set monthly budgets, see charts, export a month to Excel or PDF, and export every transaction to CSV. The app makes no network requests. Files you export are not encrypted.

![Overview in light mode](docs/screenshots/overview-light.png)

| | |
| --- | --- |
| ![Transactions](docs/screenshots/transactions-light.png) | ![Reports in dark mode](docs/screenshots/reports-dark.png) |

![Importing a bank file](docs/screenshots/import.gif)

The screenshots show made-up data from `npm run seed`.

## What it does

- **Encrypted vault.** One master password derives a key with Argon2id that unlocks the data key; the database is encrypted with SQLCipher. The vault locks after a set idle time (1 to 30 minutes), when the screen locks, and when the computer sleeps.
- **Import.** CommBank, NAB, ANZ and Westpac CSV files are recognized; files in other layouts go through a column wizard, and the page asks when a date could be read two ways. OFX and QFX statements need no wizard, and their rows are matched to earlier imports by the bank's transaction ID. Of a brokerage or cash management account's investment statement, the cash transactions are imported, and the import page counts the trades and other investment transactions it leaves out. Choose a file or drop it on the window. Duplicates are skipped, likely duplicates are left unselected, and an import can be undone.
- **Balance check.** On the import page, following the rows you select, and after the import, the ledger's balance is compared with the one a CommBank, NAB or Westpac file states for its last day, or an OFX or QFX statement states as its closing balance. A first import into a new account can set its opening balance from the file. An older file imported later can move it back. While the balance differs, the import page lists the ledger's transactions that match no row of the file. On an account's page, the check takes a balance you type. A balance that matches is kept: the page says to which day the account is checked, and adding, editing or deleting a transaction asks first when it would move a checked balance.
- **Categories and rules.** A new vault starts with common categories you can rename or delete. Rules categorize imported rows by their description, and you can set the category of many transactions at once. A transaction can be split into lines in several categories, each counted in its own. Transfers between your own accounts are paired and left out of income and spending.
- **Scheduled transactions.** Rent, subscriptions and pay that repeat every so many days, weeks, months or years are added when due, each time the vault opens. A matching transaction the account already has within 4 days is taken in place of a new one, and on import the bank's row of an added one starts unselected as a likely duplicate.
- **Budgets and reports.** A monthly budget per category in your home currency, twelve months of income and spending, spending by category, and a category's trend.
- **Exports.** A month's statement as an Excel workbook or a PDF, and every transaction of the ledger as one CSV file with each account's opening balance, to open in a spreadsheet or another app.
- **Backups.** An encrypted `.llbackup` file of the whole vault, which opens only with the master password it was made under. Turned on in Settings, one is saved to a folder you choose each time the vault locks, keeping the newest 20. Restoring one keeps the replaced vault beside it. A locked vault, or one that no longer opens, can be replaced from a backup with the backup's password.

The [specification](docs/SPEC.md) and the [security design](docs/SECURITY_DESIGN.md) describe it.

## Install

Download the installer for your system from [Releases](https://github.com/shyanorn/local-ledger/releases): `mac-arm64.dmg` for Macs with an M-series chip, `mac-x64.dmg` for Intel Macs, `windows-x64-setup.exe` for Windows. Linux packages start with version 0.5.0, and earlier releases have none: `linux-x64.deb` for Ubuntu and Debian, `linux-x64.AppImage` for other distributions. This page describes version 0.5.0; [what it changed](docs/TASKS.md#050---2026-12-23), such as OFX and QFX import, balance checks, split and scheduled transactions, automatic backups and the CSV export, is not in 0.4.1 or earlier. The builds are not signed with a paid developer certificate ([D006](docs/DECISIONS.md#d006-unsigned-releases-without-auto-update)), so macOS and Windows warn the first time you open the app.

**macOS.** Opening the app the first time shows "Local Ledger" cannot be opened, or that it could not be verified, with no option to open it. Close the message, then go to System Settings → Privacy & Security, scroll to Security, and click **Open Anyway** next to the message about Local Ledger. Confirm with your login password. After that, the app opens normally.

**Windows.** The installer shows "Windows protected your PC" (Microsoft Defender SmartScreen). Click **More info**, check that the app is `local-ledger-…-setup.exe`, then **Run anyway**. If Smart App Control is on, Windows blocks unsigned apps entirely and offers no way to allow just this one.

**Linux.** On Ubuntu and Debian, install the deb with `sudo apt install ./local-ledger-*-linux-x64.deb`. On other distributions, run `chmod +x local-ledger-*-linux-x64.AppImage`, then open the file; it needs FUSE 2 (`libfuse2t64` on Ubuntu 24.04). If the AppImage says it cannot start because of `--no-sandbox`, see the Linux line under Limits.

Help → Check for Updates… opens the Releases page.

### Verify a download

Each release lists the SHA-256 of every file in `SHA256SUMS` and carries a build provenance attestation that ties each file to the workflow run that built it:

```bash
sha256sum -c SHA256SUMS --ignore-missing          # macOS: shasum -a 256 -c SHA256SUMS --ignore-missing
gh attestation verify local-ledger-<version>-mac-arm64.dmg --repo shyanorn/local-ledger
```

On Windows, `Get-FileHash .\local-ledger-<version>-windows-x64-setup.exe` in PowerShell prints the SHA-256 to compare with the line in `SHA256SUMS`.

## Development

Needs Node 24.12 or later (`.nvmrc` pins 24).

```bash
npm ci && npm run setup:electron   # install scripts are off (.npmrc)
npm run dev
npm test                           # unit tests
npm run test:e2e                   # end-to-end, Playwright for Electron
npm run lint && npm run typecheck && npm run format:check
npm run seed && npm run demo       # the app on a vault of made-up data
npm run build                      # installers: dmg on macOS, NSIS on Windows, deb and AppImage on Linux
npm run screenshots                # the images above, from made-up data
```

On Linux, run the end-to-end tests as a non-root user under `xvfb-run`. If a bank file is not read correctly, `npm run csv:shape -- <file.csv>` prints a report of its structure (columns, date and amount formats, encoding) that contains none of its data, to attach to an issue.

## Limits

- If you forget the master password, the recovery key lets you set a new one. Without the key there is no recovery. The key opens the vault or a copy of its folder; a backup opens only with the password it was made under.
- Version 0.3.0 and earlier report a vault that has a recovery key as damaged.
- A vault made by version 0.3.0 or earlier has no recovery key until you create one in Settings.
- **Exported files are not encrypted.** They, and the bank files you import, stay unencrypted wherever you keep them.
- The CommBank, NAB, ANZ and Westpac layouts come from open-source parsers and their published sample files, since the banks do not document them. They have not been checked against real exports; a file the app does not recognize opens in the column wizard.
- The CSV reader takes amounts written with a decimal point and at most a $, A$ or AUD sign. For amounts with a decimal comma, such as 12,50, tick Amounts use a decimal comma in the column wizard, which then also takes € and £; other currency signs are refused.
- Undoing an import keeps the transactions a later import also contained, provided that import added at least one new transaction. Imports made before version 0.2.0 kept no record of the rows they skipped as duplicates: undoing an earlier import still removes the transactions such an import also contained.
- Budgets count one home currency; amounts in other currencies are listed, never converted.
- There is no automatic update.
- On Linux the AppImage opens only where unprivileged user namespaces are allowed, since the app's sandbox needs them and it does not start without the sandbox ([D010](docs/DECISIONS.md#d010-the-chromium-sandbox-stays-on)). Ubuntu 23.10 and later restrict them by default; there the AppImage shows that it cannot start, and closes. The deb installs an AppArmor profile that allows them for the app.
- Excel and Numbers have not been tried with exported workbooks; LibreOffice opens them correctly.
- The macOS translucent sidebar has not been seen on a real Mac.
- A vault opened by version 0.2.0 no longer opens in 0.1.0: its database moves to schema version 8 and `vault.json` gains a checksum the older version refuses. Make a backup with 0.1.0 before upgrading.
- A vault opened by version 0.5.0 no longer opens in 0.4.1 or earlier, nor do its backups restore there: its database moves to schema version 14. Make a backup with the version you have before upgrading (Settings → Back Up…). To go back to 0.4.1, install it again and restore that backup from the locked page: the newer vault is moved to a folder beside it, and the backup lacks what you changed in 0.5.0.

## Docs and licence

[Specification](docs/SPEC.md) · [Security design](docs/SECURITY_DESIGN.md) · [Design decisions](docs/DECISIONS.md) · [Tasks](docs/TASKS.md)

MIT licence.
