# Sample OFX and QFX files

Hand-made files in the shapes of the OFX 1.0.2 and 2.1.1 specifications. Every merchant, amount, date, transaction ID and account number is made up.

| File | Format | Covers |
|---|---|---|
| `bank-102.ofx` | OFX 1.0.2 SGML, bank statement | CRLF, Windows-1252, elements without end tags, one with, an empty `MEMO`, `&amp;`, a date with a time zone, instalment 1 of a purchase |
| `bank-102-june.ofx` | as above, the next statement | two rows of `bank-102.ofx` in another order and place, fares on the two days after it (a test also reads it without the two shared rows), instalment 2 under the same `FITID` |
| `card-211.ofx` | OFX 2.1.1 XML, credit card statement | XML and OFX declarations, a comment, `<MEMO/>`, one decimal place, a row in USD |
| `two-accounts.qfx` | QFX (OFX 1.0.2 with `INTU.BID`) | a savings and a card statement in one file, LF, two rows alike in `FITID`, date and amount, a row without `FITID` |
| `edge.ofx` | OFX 1.0.2 SGML, bank statement | amounts that do not read (`1,234`, `-12.345`, `(30.00)`, `abc`), a date that does not exist, a decimal comma, `-.5`, a time zone; its closing balance of 100.00 takes in only the rows that read |
| `cdata-200.ofx` | OFX 2.0 XML, bank statement | `NAME` and `MEMO` in CDATA sections, with `&` and trailing spaces |
| `empty-balance.ofx` | OFX 1.0.2 SGML with end tags on one line, bank statement | blank lines before the header, empty elements, `LEDGERBAL` with an empty `BALAMT` and `DTASOF`, a row with only a `MEMO`, `TRNTYPE` in mixed case |
| `sign-against-type.qfx` | OFX 1.0.2 SGML as `.qfx`, credit card statement | a `DEBIT` row with a positive amount and a `CREDIT` row with a negative one, between which a purchase reads |
| `invest-102.qfx` | QFX (OFX 1.0.2 SGML), investment statement | two cash rows (`INVBANKTRAN`), a deposit and a fee, around a `BUYSTOCK`; a position list, `INVBAL` with `AVAILCASH`, and a security list |
| `invest-211.ofx` | OFX 2.1.1 XML, investment statement | the transactions of `invest-102.qfx` as XML |
| `invest-only.qfx` | QFX (OFX 1.0.2 SGML), investment statement | a `BUYMF` and an `INCOME`, and no cash row |

Each closing balance (`LEDGERBAL`) is the balance before the statement plus its rows: 0.00 before `bank-102.ofx`, whose balance `bank-102-june.ofx` carries on from; 2,000.00 and 0.00 before the savings and the card of `two-accounts.qfx`; -863.20 before `card-211.ofx`, leaving out its row in USD; 1,000.00 before `cdata-200.ofx`; -200.00 before `sign-against-type.qfx`, its first row a purchase and its last a payment. An investment statement states no `LEDGERBAL`; the `AVAILCASH` of `invest-102.qfx`, 287.55, takes in its trade as well as its cash rows.
