# Sample OFX and QFX files

Hand-made files in the shapes of the OFX 1.0.2 and 2.1.1 specifications. Every merchant, amount, date, transaction ID and account number is made up.

| File | Format | Covers |
|---|---|---|
| `bank-102.ofx` | OFX 1.0.2 SGML, bank statement | CRLF, Windows-1252, elements without end tags, one with, an empty `MEMO`, `&amp;`, a date with a time zone, instalment 1 of a purchase |
| `bank-102-june.ofx` | as above, the next statement | two rows of `bank-102.ofx` in another order and place, fares on the two days after it (a test also reads it without the two shared rows), instalment 2 under the same `FITID` |
| `card-211.ofx` | OFX 2.1.1 XML, credit card statement | XML and OFX declarations, a comment, `<MEMO/>`, one decimal place, a row in USD |
| `two-accounts.qfx` | QFX (OFX 1.0.2 with `INTU.BID`) | a savings and a card statement in one file, LF, two rows alike in `FITID`, date and amount, a row without `FITID` |
