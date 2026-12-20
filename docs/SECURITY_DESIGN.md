# Security Design

Local Ledger keeps personal finance data on one computer, encrypted at rest. This document describes the encryption, what each part protects against, and what it does not. Electron hardening is summarized here and recorded in DECISIONS (D009, D010, D012).

## Threat model

Protected against:

- Someone who obtains the vault files: a copied or stolen disk, a backup, a synced folder. Without the master password or the recovery key the files reveal nothing but their size, the key derivation settings, whether a recovery key exists, and the generation number, which counts password changes, recoveries and new or removed recovery keys since the vault was made or last restored; a backup's header also shows the database's schema version and the SHA-256 of the encrypted database, and the folder a restore sets aside is named with the date and time of the restore. A folder of automatic backups also shows, from the names, how many a vault has, the local date and time of the lock or open that saved each, and a random tag that tells one vault's files from another's (D057).
- Someone at the computer after the app locked itself (idle, screen lock, sleep).
- Web content: the app loads none. The renderer is sandboxed, has no Node.js, and reaches the vault host and the main process only through a fixed, validated API.

Not protected against:

- Malware running as the same user. While the vault is unlocked it can read process memory or the screen; while it is locked it can record the password at the next unlock. The packaged app refuses the debugging entry points (fuses, remote debugging switches), which closes the easiest route but not every one.
- A weak master password. Argon2id slows guessing; it does not make a guessable password safe.
- Someone with the recovery key and the vault files. The key opens the vault as the master password does.
- A forgotten master password when there is no recovery key: lost, removed, or never made, as for a vault from 0.3.0 or earlier until one is created in Settings. There is then no recovery.
- Files the user exports or imports. They are plaintext wherever the user keeps them.
- Old copies: a backup, made by hand or automatically, still opens with the password it was made under, and a vault replaced by a restore with the password and the recovery key it had.

## Key hierarchy

```
master password
  → NFKC normalization, UTF-8
  → Argon2id (m=64 MiB, t=3, p=4, 16-byte random salt)  → 32-byte sealing key
  → AES-256-GCM, authenticated header                    → seals the data key
recovery key (130 random bits, 26 base32 characters)
  → Argon2id (the app's settings, a salt of its own)     → 32-byte sealing key
  → AES-256-GCM, authenticated record                    → seals the data key again
data key (32 random bytes)
  → SQLCipher v4 raw key                                 → encrypts every database page
```

- `vault/vault.json` (plaintext): format version, generation, Argon2id settings and salt, the GCM nonce and the sealed data key, and a SHA-256 checksum of these (D041). With a recovery key it also holds a `recovery` record: Argon2id settings and a salt of its own, a nonce, the data key sealed under the recovery key, and a SHA-256 checksum of the record and the generation (D049). The header (generation, settings, salt) is GCM associated data, under a first line that names the format and its version, so editing any of it makes unsealing fail. Settings outside fixed bounds are rejected before any work is done.
- `vault/ledger-<generation>.db`: the database, every page encrypted with the data key (SQLite3 Multiple Ciphers, `cipher=sqlcipher`, `legacy=4`). The rollback journal is encrypted the same way. Temporary storage stays in memory.
- The vault directory is created owner-only (0700 on macOS and Linux); `vault.json` is written 0600.

A wrong password fails the GCM check without touching the database. When unsealing fails and `vault.json` does not match its checksum, the vault is damaged, so damage to the salt, the nonce or the sealed key is not reported as a wrong password. A key that unseals is whole even if the checksum does not match, and the checksum is then written again. The checksum is not keyed and adds nothing against someone who can write the file. Files from before 0.2.0 have no checksum and gain one after their first unlock. A recovery key that does not unseal the record is a wrong key when the record matches its own checksum, and the record is damaged when it does not. A damaged record leaves the password working, and the first page after each unlock says so. A sealing key that opens `vault.json` but a database that does not decrypt, is empty, or fails `quick_check` means a damaged vault. These checks run before migrations, so nothing is written to a damaged file. A migration runs beside a copy of the encrypted database file, with foreign keys off and `foreign_key_check` before each commit; the copy is removed once the migrated database passes `integrity_check` and `foreign_key_check`, and is put back if anything fails. A ledger that failed `integrity_check` before the migration is held to `quick_check` after it, and one that came with broken references to no more of them (D039).

### What the sealing covers

AES-256-GCM seals the data key with a 12-byte random nonce; the stored value is the ciphertext followed by the 16-byte tag. The associated data is the lines below, joined by a line feed, numbers in decimal and bytes in base64.

`vault.json`:

```
local-ledger vault v1
<generation>
argon2id
<memory in KiB>
<iterations>
<parallelism>
<salt>
```

Its `check` field is SHA-256 over these bytes, then the nonce, then the sealed key.

The recovery record:

```
local-ledger recovery v1
<generation>
argon2id
<memory in KiB>
<iterations>
<parallelism>
<salt>
```

Its `check` field is SHA-256 over these bytes, then its nonce, then its sealed key.

A backup's header:

```
local-ledger backup v1
<schema version>
<database length in bytes>
<SHA-256 of the database>
argon2id
<memory in KiB>
<iterations>
<parallelism>
<salt>
```

A backup file is the 8 bytes `LLBACKUP`, the header's length as a 4-byte big-endian integer, the header as JSON (format, version, schema, size, sha256, kdf, key), then the encrypted database.

## Lifecycle

- **Create**: the vault is built in a staging directory and renamed into place, so a crash leaves no vault or a whole one. The setup page shows a new recovery key before the vault is created, and the vault's `vault.json` holds its record. If the rename was lost (a power cut after a failed directory flush), the app finds the whole vault in its staging directory at startup and puts it back.
- **Unlock**: derive the sealing key in a worker thread, unseal the data key, open the current generation and run `quick_check`. Only then, and once a directory flush shows that `vault.json` names that generation on disk, are leftovers of an interrupted change removed. With automatic backups on, this and every other open saves one if the newest does not hold the database (Backups).
- **Lock**: close the database at once, without waiting for other vault operations; SQLite3 Multiple Ciphers wipes its key schedule when it frees the cipher context, but in 0.2.1 half of the data key still outlived a lock (Memory). The vault host takes no new call and exits once the calls under way have settled; if one is still running 30 s after the lock, the host is killed (D047). The page is replaced, and its renderer process exits; this happens on every lock, also when the vault was already locked, so a password typed but not submitted does not survive it in the page's process, though copies of it can stay in the main process (Memory). A lock also cancels an unlock, create, password change, recovery or recovery key change that is still deriving a key. With automatic backups on, once the database has closed and the page has been replaced, the host that is ending saves one from the closed file before it exits, within the same 30 s (Backups).
- **Auto-lock**: after the system has been idle for the time set in Settings (1, 5, 15 or 30 minutes; 5 by default, with no option to turn it off), when the screen locks, when the computer sleeps, when the window closes. Closing the window also ends its page process.
- **Change password**: a new data key under the new password and, when the vault has a recovery key, under a new one, which the change's page shows before the change; the old recovery key stops opening the vault. The database is copied, the copy re-encrypted, checked with `integrity_check`, flushed and renamed to the next generation. Renaming the new `vault.json` over the old one is the single commit point: a crash before it leaves the old password working, after it the new one. A failure without a crash reopens whichever generation `vault.json` on disk names: before the commit the page reports the failure and the old password stays, after it the change stands. The old generation is deleted only after a later directory flush succeeds; Windows cannot flush a directory and relies on NTFS. Copies of the old generation, in backups, synced folders or unallocated disk blocks, still open with the old password, and the app says so once after the change (D043). Tests copy the disk at each of the five steps of a change and check that exactly one password and one recovery key work, and fail the change at each step without a crash and check the same.
- **Recover**: from the locked page when the vault has a recovery record, whole or damaged, or from the damaged page when `vault.json` still parses and its recovery record is whole, with the recovery key and then a new password. The key unseals the data key, the database opens and passes `quick_check`, and the vault is re-encrypted into the next generation under the new password and the same recovery key, as a password change does; the copy must pass `integrity_check`, or `quick_check` for a ledger that already failed it. A recovery that fails before its commit leaves the vault locked.
- **New or removed recovery key**: from Settings, with the master password. The database is re-encrypted into the next generation under the same password, with a new recovery key, shown first, or none, so no copy of `vault.json` with the old record opens it. Copies from earlier generations keep their record and, with the old key, open their own generation's database.
- **Damaged vault**: a missing or invalid `vault.json`, one that does not match its checksum and whose key does not unseal, a missing current database, or one that is empty or fails `quick_check`, is reported and nothing is deleted. A damaged recovery record does not make the vault damaged.

On Windows, a directory cannot be flushed; renames rely on NTFS `MoveFileEx` semantics.

## Memory

The vault and its database are opened, queried and read only in the vault host, a utility process that each page calls over a port of its own; a page gets what it shows, and the main process the page of a PDF export. The main process starts a host when a page asks for one and none is running, the locked or setup page after each lock; that host serves the pages that follow until the next lock ends it, and what it held goes with it (D047). The main process keeps the windows and replaces their page, shows the dialogs, prints PDFs and handles the lock.

What the app does:

- The data key, the sealing keys, the encoded password and recovery key, and the raw key literal live in buffers the app owns and fills with zeros after use, also when an operation fails or is cancelled. While unlocked, the data key is only inside SQLite, in the vault host. One sealing key is held longer: the vault host keeps a copy of the key the password derived for the open generation, from the open until the lock, and zeroes it once the lock's automatic backup is saved, or at the lock when there is none; a change that closes the database zeroes it too, and the generation it opens brings its own. It seals the automatic backups (D057). It unseals that generation's data key and nothing else, since every generation draws a new salt, and while unlocked the host already holds the data key and the master password as a string. Copies made outside these buffers, by the key derivation or by SQLite, are not wiped by the app; they go when the vault host ends.
- Argon2id runs in a worker thread that ends after each derivation, releasing its 64 MiB.
- On unlock, lock, and a password change, recovery or recovery key change that commits, the renderer process that showed the previous page ends, as it does when a form that takes a password closes, but for Restore on the setup page (below).
- A form that refuses a password keeps its page so it can say so, with its fields emptied before the password was sent; the typed passwords stay in that process as strings until the page is replaced: when the form closes or succeeds, or at the next lock, and on the setup page when setup creates the vault.
- Text typed into a field also leaves copies in the main process that the page cannot clear. Chromium keeps there, for each field, the last text the field showed while it had the focus, and a copy it empties in place keeps all but its first character. On Windows the system's text input framework, loaded into the main process, keeps the last text it read from a focused field while the window was active, until it reads other text; emptying a field or locking does not change it. While a page is shown, memory it shares with the main process for messages can hold a password typed into it. The copies of Chromium and of the framework take the next text a focused field shows, and the shared memory goes with the page. So a form that takes a password flushes before it sends one or closes: every field of the form typed into since its last flush shows a run of `x` as long as the longest text typed into the form, drawn transparent; each of these fields has the focus in turn for two frames; then the fields are emptied, and the first one has the focus, shows the run of `x` for two frames and is emptied again. A form closed with Cancel or Escape, a recovery that finds the vault damaged, and Back Up once the backup is saved then have the main process replace the page, which opens where the form was opened: in Settings with the focus on the button that opened it, or on the locked or the damaged page. The main process replaces only the page its window shows. A form that succeeds otherwise is replaced as before, and one refused keeps its page. The locked page and the setup page flush their own fields before a form opens over them, and the setup page before it creates the vault; the setup page's Restore form flushes when it closes and keeps the page, since a new setup page would show a new recovery key.
- Measured on Windows and Linux, with the system's key input and with the test driver's, the window active, 5 runs of each of 14 ways to close the forms of Settings, the locked page and the setup page (cancelled or closed with Escape, some after a refusal; refused and then sent again; done): once the page that held the form had been replaced, after the main process then collected garbage, and after a lock, the main process held no copy of any password typed, whole or either half (for the seeded vault's password, its first two words and its last two), as UTF-16 or one byte per character. Without the flush, which 0.3.0 and earlier do not have, a password typed into a form on the unlocked page stayed there: on Windows three or four whole copies after the form closed, and one after a lock, in the text input framework, with two copies of its second half in Change Password, the one form whose halves were counted; on Linux up to two, until the page was replaced.
- The data handlers keep no reference to rows between calls. A test shows a transaction, locks, and checks that the host that read it has ended, that its text is gone from the pages, and that it is not reachable in the main process heap: a heap snapshot collects garbage first and here keeps strings whole. It does not see the contents of Buffers and other binary arrays, nor memory already freed.
- A file being imported waits in the vault host until it is imported, another is chosen, or the vault locks or unlocks; then its bytes are zeroed and its parsed rows dropped. Bytes read but refused are zeroed too. A test imports one file, leaves another waiting, locks, and checks that the host that read them has ended and that neither file's text is reachable in the main process. A test exports a workbook and a PDF, locks, and checks that the host has ended and that the exported text is not reachable in the main process heap; copies of the printed page still stay in its memory (below).
- A test reads the memory of every process of the app on Linux, Windows and macOS: unlocked; after a lock, once the host and the page have exited and the main process has collected garbage; and 30 s later. It locks with no call under way, with automatic backups on, so the host that ends at the lock has saved one. It counts copies of a typed description, two imported ones, one of them in a page printed to PDF, the 40 seeded descriptions, the master password, a recovery key typed on the locked page and its sealing key, a new recovery key shown in Settings, the sealing key and the data key, and fails if the main process holds any of them, or if any process does after a lock, but for the copies in the main process listed below. On macOS it reads the pages the system counts as modified or compressed, not memory a process has released to the system, so its counts there are a lower bound. In 0.2.1, as before, the main process held the vault, and after a lock this test found there, on Linux, 38 copies of the imported text, 36 of the 40 seeded descriptions, the master password, the sealing key and the second half of the data key, and 30 s later 8 copies of the imported text and the half key. Windows and macOS also kept the imported text and the half key after the lock and 30 s later.
- A second test types passwords key by key, with the window active, into the forms of the locked page and of Settings, a new random one for each but where the vault's own is needed, and closes each: a recovery key refused, then the right one and a new password, cancelled; a password left in the unlock field as Restore opens, cancelled; a master password refused, then the right one; Back Up refused, then saved; New Recovery Key refused, then cancelled; Restore with a backup password refused, then cancelled; Change Password refused, then done. After each new page and after a lock it reads the main process, once it has collected garbage, and fails on any copy of these passwords, whole or either half as above, in either encoding. A third types a backup password into Restore on the setup page and fails on any copy once setup has created the vault and its page has been replaced. Both pass on Linux, Windows and macOS (a lower bound there, as above), and on Windows the second fails on a build whose flush only empties the fields.

What it cannot do, and does not claim:

- JavaScript strings are immutable and cannot be wiped. The master password exists as strings in the renderer that took it (the input's value, React state) until that process ends, and in the vault host after crossing its port, until the host ends at the next lock. V8 may have copied it while compacting the heap. The recovery key is a string in the page that shows or takes it and in the vault host, which keeps none between calls, until that page ends or the next lock ends both. The field that takes it is a password field. Copying it hands it to the system clipboard through the main process.
- Memory that is released, by a worker, the vault host or a renderer process, is returned to the operating system, not overwritten by the app.
- Decrypted data read from the database becomes JavaScript strings in the vault host and stays there until garbage collection, or until the host ends. A call under way at a lock keeps its data there until it settles, for at most 30 s (D047).
- While unlocked, SQLite keeps up to 16 MB of decrypted pages in its page cache in the vault host. Closing the database frees them without overwriting; this build of SQLite3 Multiple Ciphers leaves its secure memory option off.
- A PDF export hands the page of the month's statement to the main process, which prints it, and copies of its text stay there after a lock.
- Copies of a description typed into the page also appear in the main process, though the app's calls do not carry it there. They come from Chromium or from the test driver that types it; the test does not tell which. The test reports both kinds of copy and asserts neither. Copies in the main process, one byte per character / UTF-16; the typed rows give the range over 12 CI runs on Linux and Windows (12 to 14 test runs, counting runs repeated) and over the 2 test runs of one CI run on macOS, the printed rows one CI run, and the local rows runs outside CI:

  | Main process | Unlocked | After a lock | 30 s later |
  | --- | --- | --- | --- |
  | Typed, Linux | 3-6 / 1-2 | 3-8 / 0 | 2-8 / 0 |
  | Typed, Windows | 3-4 / 4 | 3-4 / 3 | 2-4 / 3 |
  | Typed, macOS | 2-6 / 2 | 1-3 / 0 | 1-3 / 0 |
  | Typed, Linux, local | 0-4 / 1 | 0-4 / 0 | 0-3 / 0 |
  | Printed, Linux | 2 / 0 | 2 / 0 | 1 / 0 |
  | Printed, Windows | 6 / 0 | 2 / 0 | 0 / 0 |
  | Printed, macOS | 9 / 0 | 4 / 0 | 3 / 0 |
  | Printed, Linux, local | 2 / 0 | 2 / 0 | 1 / 0 |

- On Windows the text input framework should then hold the last text the flush showed, a run of `x` as long as the longest password typed into the form, until it reads other text. It appears to read only while the window is active, so a flush that runs while the window is not active would not reach it, and it would keep the last text it read from the form. Both follow from what it was seen to keep; neither the run of `x` nor a window that is not active was measured.
- While a page that refused a password is shown, the memory it shares with the main process for messages can still hold a password typed into it, whole or in part, for some forms in all 5 runs of 5. None was found once the page had been replaced. The setup page stays when its Restore form closes, and until setup creates the vault that memory can hold the backup password typed there: on Linux in 1 or 2 runs of 5 in each set, on Windows in none of 10.
- A lock or an auto-lock replaces the page, and closing the window closes it, with no flush, so a password typed into a form and neither sent nor cancelled leaves what Chromium and the system's text input keep of it. In runs where Change Password closed without the flush and the vault then locked, Windows kept one whole copy and two of its second half, and Linux none.
- With a screen reader, the flush gives each field typed into a focus event, and a value read as dots as long as the longest password typed into the form, a length the reader already received as it was typed; as the page is replaced, a few focus events cannot be read, since their element is gone. No event recorded from the close on carried a password, either half of one, or the run of `x`. This was recorded on Windows with a UI Automation client, the interface Narrator reads; NVDA and JAWS read IAccessible2, which was not recorded, and VoiceOver and Orca were not tried.
- The operating system may write any of this memory to swap or a hibernation file. The app does not lock pages in memory.

## Importing files

- Only the system open dialog, shown by the main process, picks a file by path; the page cannot name a path, and its calls carry no paths. A file dropped on the window is read by the page, which can read only what the user dropped, and its bytes (at most 10 MB, checked again in the vault host) go through the same reading as a chosen file. Only a regular file is read: the path is checked before it is opened, without waiting, and the open handle must be that same file. It is read through that handle, never past the limit, whatever size the file system reports; if the vault locked while the dialog was open, nothing is read.
- A file is refused whole past 10 MB or 50,000 rows besides a header, and a CSV file past 64 columns or 64 KB in one record. Fields are split by `csv-parse`. An OFX or QFX file is read by the app's own reader, which decodes only the five XML entities and character references, reads no document type, holds open elements in a list instead of recursing, and refuses the file whole when its tags do not nest; a test gives it 2,100 damaged copies of the sample files. Dates and amounts are read strictly. Every request from the page is validated with zod, and an import is computed again in the vault host from the settings of the last preview, refusing any others, before anything is written.
- Text from a file is stored without control characters, bidirectional controls or zero-width spaces, and shown only as text, so a cell such as `=HYPERLINK(...)` does nothing in the app. Exports neutralize such text for spreadsheets (below).
- The source file stays where it is, unencrypted, and its name is stored inside the vault for the import history. Deleting or protecting the original is up to the user.

## Backups and restores

- A backup (`.llbackup`) is the encrypted database exactly as the vault holds it, plus a header that seals the data key under the master password the way `vault.json` does. The sealing's associated data covers the format, the schema version, the database's length and SHA-256, and the Argon2id settings, so a cut or altered file, or a header and database from different backups, do not open. Making one asks for the current master password; nothing is decrypted, and the file is written owner-only where the user picks: to a temporary file beside it, flushed and renamed into place, so a save that fails leaves a backup that was already there as it was (D040). Exports are saved the same way. A backup carries no recovery record and opens only with the password it was made under.
- SQLCipher authenticates each page with the data key, but not the database as a whole against an older copy of the same pages; the SHA-256 in the sealed header binds a backup's pages together.
- A restore checks the backup with its own password (key, schema version, and `integrity_check`, or `quick_check` for a ledger that came failing the first) before anything changes, and stages it in a separate directory that a later start removes if the restore does not happen. The staged copy is re-encrypted under a fresh data key, so the backup's key, which the backup file and old copies of `vault.json` still unseal, never opens the restored vault. When the vault it replaces has a recovery key, whole or damaged, when it starts from the page for a vault that no longer opens, and always on the setup page, the restored vault gets a new recovery key, shown in the restore's confirmation; on the setup page it is the key that page already shows. On confirmation the current vault is renamed to `vault-before-restore-<date and time>` and never deleted by the app; deleting it is up to the user. A crash leaves either the old vault in use, with the staged vault beside it until the next restore or create, or, at the next start, the restored one. A failure without a crash puts the old vault back and reopens it.
- From Settings, the restored vault keeps the current master password: the user enters it, and the fresh data key is sealed under it. The backup file still opens with the password it was made with. From the setup page, the locked page, or the page for a vault that no longer opens, the restored vault opens with the backup's password, its key sealed again under a new salt as the backup is checked; an open vault is replaced only with its own. A restore from the locked page needs no password of the vault it replaces: it moves that vault aside unopened and deletes nothing, which anyone who can use the computer could also do by moving the folder (D034). Whoever restores still needs a backup file and its password.
- Every lock, including one at the setup page, and every unlock drop a chosen or checked backup: the staged copy is removed and its key zeroed.
- Automatic backups (D057) are off until the user chooses a folder in Settings, in the system dialog the main process shows; a folder inside the user data directory is refused, since it would go with the vault. The folder and the vault's tag are kept in the vault's encrypted settings, so a restored vault saves to the folder its backup named, under a new tag drawn as the backup is staged, and never removes the files of the vault the backup came from; a folder it names inside the user data directory is refused as a chosen one is, which leaves automatic backups off until the user chooses another. Each file is a backup as above, sealed under the sealing key the vault host holds while the vault is open (Memory), so it opens with the password in use when it was saved. Before sealing, the host checks that this key unseals `vault.json`'s, so a key that does not match makes no backup. At a lock the file is read once the database has closed, which leaves every committed change in it: the database keeps a rollback journal, and no transaction stays open across a wait. The file is saved as a backup made by hand is, read back and opened, and removed if it does not open; only then are the vault's files beyond the newest 20 removed, with temporary files a save cut short left, so a failure deletes no earlier file and never leaves fewer good backups. A file that cannot be removed, such as one another program holds open on Windows, stays until the next save. Only names of exactly the form the app gives count, so files of other names, copies and renamed backups among them, and files of other tags are never touched. A save that fails is said on the first page after the next open and in Settings.

## Exporting

- An export is a month's statement in one currency, as an Excel workbook or a PDF, or every transaction of the ledger as a CSV file. It is not encrypted. The export dialog says so before the user goes on, and the file is written only where the user picks in the system save dialog, shown by the main process; the page cannot name a path. The file is made readable by the user only (mode 0600 where the file system has modes), also when it replaces an existing file. The app keeps no list of exported files and never deletes or changes them.
- Nothing else is written: the workbook and the CSV file are built in memory, and the PDF is printed from a page served from memory at a random `app://` path that exists only while it prints, marked `no-store`, by a hidden window made for that export with no preload and JavaScript off; its process ends after printing. The PDF's bytes are zeroed in the main process once sent to the vault host, and the file's in the host once written. The statement's text, as for any query, stays as strings in the vault host until garbage collection or the next lock; copies of the page printed stay in the main process (Memory).
- A lock or unlock while the save dialog is open, or while the PDF prints, cancels the export, and nothing is written.
- Spreadsheet formulas: every text cell is an inline string, so the file holds no formula. Text that starts like one, once characters XML cannot hold are dropped (`=`, `+`, `-`, `@`, tab, carriage return, line feed, or the full-width `＝＋－＠`, following OWASP) is also marked with the cell's quote prefix, and all text cells use the Text format, so editing a cell does not turn it into a formula. Checked in LibreOffice; Excel and Numbers have not been tried (D030). In the CSV file every field is quoted and the same text gets a leading apostrophe; dates and amounts never do, so a negative amount stays a number (D056).
- The PDF's title is fixed text. The PDF records the time it was made.

## Electron hardening

- Renderer: `contextIsolation`, `sandbox` (checked at the OS level in tests), no Node.js integration, no webview, spellcheck off. The page is served from `app://local-ledger` with a strict CSP on every response.
- New windows, navigation, redirects and permission requests are refused; the session cancels every request outside the app. Tests read a Chromium net log and fail on any network request.
- The only messages from the main process to the page are its port to the vault host, sent once, and menu commands, sent while the vault is open; preload passes on a command's name only if it is on a fixed list.
- IPC: the main process takes three requests from the app's own pages, a port to the vault host, a lock, and a new page in place of the one asking, at a place from a fixed list, which it grants only to the page its window shows; and it serves the host's requests for the open and save dialogs and for printing a PDF. Over its port a page calls the host, which validates each payload with zod (D017); the data channels need the vault unlocked. A failure reaches the page as a code only; the host logs the channel and an error code, never a message or the payload.
- The app refuses to start with any switch that weakens the Chromium sandbox and, when packaged, with a remote debugging port.
- Fuses: no `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS` or `--inspect`; the app loads only from an integrity-checked `app.asar`; `file://` gets no extra privileges. The native SQLite binary sits in `app.asar.unpacked`, outside the integrity check.

## Releases and supply chain

- Releases are not code signed (D006): macOS builds carry an ad-hoc signature and Windows installers none, so neither system can name a publisher, and both warn at first launch (README). In their place, each release lists the SHA-256 of every file in `SHA256SUMS` and carries a GitHub build provenance attestation that ties each file to the commit and workflow run that built it (D038); `gh attestation verify` checks one.
- Each installer is built on a runner of its own platform and architecture, which first runs the self-test of the unpackaged app and then checks the packaged one: fuses, ASAR integrity, the files in `app.asar`, and that the app starts its self-test (D012).
- There is no auto-update; the app never connects to a release feed. Check for Updates opens the releases page in the browser.
- npm dependencies are pinned to exact versions with a lockfile, and their install scripts do not run (`.npmrc`); the Electron binary is fetched by a separate step that checks it against Electron's published checksums. GitHub Actions are pinned to commit SHAs. Dependabot proposes updates weekly; CI runs `npm audit --audit-level=high` (D011). Runtime dependencies: SQLite3 Multiple Ciphers, hash-wasm (Argon2id), zod, csv-parse and fflate.
- The SQLite native module sits in `app.asar.unpacked`, outside the ASAR integrity check, as native modules must; replacing it needs write access to the installed app, which this design does not protect against (Threat model).

## Known limits

- Malware running as the user, a weak master password, a forgotten one with no recovery key: see the threat model.
- The recovery key opens the vault as the password does. Copies of `vault.json` from while a key was current keep its record, and a backup has none.
- Decrypted data lives in memory while the vault is open: as JavaScript strings until garbage collection in the vault host and in the page that shows it, and in SQLite's page cache in the host, which can keep it up to 30 s after a lock while calls under way settle. It may reach swap or a hibernation file. The main process keeps copies of a page printed to PDF and of text typed into the page. Of a password typed into a form, measured on Windows and Linux and tested on all three systems, it keeps none once the form has closed and its page has been replaced, and on Windows a run of `x` as long as the longest password typed into the form should stay in its place. Until then, and when a lock comes before the form is sent or closed, or on Windows when the window is not active as the form flushes, copies can stay (Memory).
- Files outside the vault are plaintext: exports, the bank files imported, and nothing else the app writes. Backups are encrypted, but an old backup opens with the password it had, and a vault set aside by a restore with the password and the recovery key it had. A folder of automatic backups is wherever the user chose, synced or not.
- SQLCipher authenticates pages, not the database as a whole, so a vault folder replaced by an older copy of itself still opens. A backup's sealed header binds its own pages together.
- Releases are unsigned; a download is only as trustworthy as the checksum and attestation check the user makes.
