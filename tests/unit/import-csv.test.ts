import { describe, expect, it } from 'vitest'
import {
  FileError,
  MAX_COLUMNS,
  MAX_FILE_BYTES,
  MAX_RECORD,
  MAX_ROWS,
  joinOverflow,
  readTable,
} from '../../src/main/import/csv'
import { decode } from '../../src/main/import/decode'
import { cleanText } from '../../src/main/clean-text'
import { applyMapping } from '../../src/main/import/mapping'
import { rowProblem } from '../../src/renderer/src/ledger/importing'
import { detectLayout } from '../../src/main/import/templates'
import type { Mapping } from '../../src/shared/imports'
import {
  dateOrders,
  parseBankAmount,
  parseDate,
} from '../../src/main/import/values'

const bytes = (text: string) => new TextEncoder().encode(text)

function utf16(text: string, littleEndian: boolean): Uint8Array {
  const out = new Uint8Array(2 + text.length * 2)
  const view = new DataView(out.buffer)
  view.setUint16(0, 0xfeff, littleEndian)
  for (let i = 0; i < text.length; i++) {
    view.setUint16(2 + i * 2, text.charCodeAt(i), littleEndian)
  }
  return out
}

const fileProblem = (run: () => unknown) => {
  try {
    run()
  } catch (error) {
    if (error instanceof FileError) return error.code
    throw error
  }
  return null
}

describe('decode', () => {
  it('reads UTF-8 and drops its byte order mark', () => {
    expect(decode(bytes('﻿Café'))).toEqual({
      text: 'Café',
      encoding: 'utf-8',
    })
    expect(decode(bytes('Café'))).toEqual({ text: 'Café', encoding: 'utf-8' })
  })

  it('follows a UTF-16 byte order mark either way round', () => {
    expect(decode(utf16('Fake Café', true))).toEqual({
      text: 'Fake Café',
      encoding: 'utf-16le',
    })
    expect(decode(utf16('Fake Café', false))).toEqual({
      text: 'Fake Café',
      encoding: 'utf-16be',
    })
  })

  it('falls back to Windows-1252 when the bytes are not UTF-8', () => {
    // "Café" and a curly quote as Windows-1252 bytes.
    const legacy = new Uint8Array([0x43, 0x61, 0x66, 0xe9, 0x20, 0x92])
    expect(decode(legacy)).toEqual({
      text: 'Café ’',
      encoding: 'windows-1252',
    })
  })

  it('recognizes UTF-16 without a byte order mark', () => {
    const le = utf16('a,b\n', true).subarray(2)
    const be = utf16('a,b\n', false).subarray(2)
    expect(decode(le)).toEqual({ text: 'a,b\n', encoding: 'utf-16le' })
    expect(decode(be)).toEqual({ text: 'a,b\n', encoding: 'utf-16be' })
    // A character with a zero low byte among ASCII text.
    const mixed = utf16(
      `${'Fake Shop,1.00\n'.repeat(20)}\u0100\u3000\n`,
      true,
    ).subarray(2)
    expect(decode(mixed).encoding).toBe('utf-16le')
    expect(decode(new TextEncoder().encode('Fake Café,1.00\n')).encoding).toBe(
      'utf-8',
    )
  })

  it('uses the encoding it is given', () => {
    expect(decode(bytes('Café'), 'windows-1252').text).toBe('CafÃ©')
  })
})

describe('readTable', () => {
  it('splits quoted fields with commas, quotes and line breaks', () => {
    const table = readTable(
      bytes(
        '01/02/2026,"-5.00","Fake ""Corner"" Shop, Town",\r\n' +
          '02/02/2026,"+10.00","Two\nlines",\r\n',
      ),
    )
    expect(table.delimiter).toBe(',')
    expect(table.rows).toEqual([
      {
        line: 1,
        cells: ['01/02/2026', '-5.00', 'Fake "Corner" Shop, Town', ''],
      },
      { line: 2, cells: ['02/02/2026', '+10.00', 'Two\nlines', ''] },
    ])
  })

  it('skips blank lines and rows of empty cells, and reads a last line without a break', () => {
    const table = readTable(bytes('a,b\n\n,\nc,d'))
    expect(table.rows.map((row) => row.cells)).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ])
  })

  it('tolerates a stray quote inside an unquoted field', () => {
    const table = readTable(bytes('01/02/2026,-5.00,Fake 12" Pizza\n'))
    expect(table.rows[0]?.cells[2]).toBe('Fake 12" Pizza')
  })

  it.each([
    ['semicolons', ';'],
    ['tabs', '\t'],
  ])('detects %s between fields', (_, delimiter) => {
    const text = ['Date', 'Amount', 'Description, with comma']
      .join(delimiter)
      .concat('\n', ['01/02/2026', '-5,00', 'Fake Shop'].join(delimiter))
    const table = readTable(bytes(text))
    expect(table.delimiter).toBe(delimiter)
    expect(table.rows[0]?.cells).toEqual([
      'Date',
      'Amount',
      'Description, with comma',
    ])
  })

  it('keeps commas when a description holds a semicolon', () => {
    const table = readTable(bytes('01/02/2026,-5.00,Fake; Shop\n'))
    expect(table.delimiter).toBe(',')
  })

  it('reads a short tab-separated file whose amounts have thousands commas', () => {
    const table = readTable(
      bytes(
        'Date\tAmount\tDescription\n01/02/2026\t-1,234,567.00\tFake, Shop\n',
      ),
    )
    expect(table.delimiter).toBe('\t')
    expect(table.rows[1]?.cells).toEqual([
      '01/02/2026',
      '-1,234,567.00',
      'Fake, Shop',
    ])
  })

  it('prefers semicolons when commas only split decimals and some descriptions', () => {
    const lines = ['Datum;Beschreibung;Betrag;Saldo']
    for (let i = 1; i <= 12; i++) {
      const description =
        i % 4 === 0 ? `Fake Laden ${i}` : `Fake Kaffee, Kuchen ${i}`
      lines.push(
        `${String(i).padStart(2, '0')}.02.2026;${description};-4,50;1234,${String(i).padStart(2, '0')}`,
      )
    }
    expect(readTable(bytes(lines.join('\n'))).delimiter).toBe(';')
  })

  it('prefers tabs when most balances hold thousands commas', () => {
    const lines = ['Date\tDescription\tAmount\tBalance']
    for (let i = 1; i <= 12; i++) {
      lines.push(
        `${String(i).padStart(2, '0')}/03/2026\tFake Shop ${i}\t-4.50\t1,234,${String(100 + i)}.00`,
      )
    }
    expect(readTable(bytes(lines.join('\n'))).delimiter).toBe('\t')
  })

  it('reports the encoding it read', () => {
    expect(readTable(utf16('a,b\n', true)).encoding).toBe('utf-16le')
  })

  it('refuses files over the limits', () => {
    expect(
      fileProblem(() => readTable(new Uint8Array(MAX_FILE_BYTES + 1))),
    ).toBe('too-large')
    // A header and the limit; ImportSession counts the rows past a header.
    expect(
      fileProblem(() => readTable(bytes('a,b\n'.repeat(MAX_ROWS + 2)))),
    ).toBe('too-many-rows')
    expect(
      fileProblem(() => readTable(bytes('a,b\n'.repeat(MAX_ROWS + 1)))),
    ).toBe(null)
    expect(
      fileProblem(() => readTable(bytes(','.repeat(MAX_COLUMNS) + 'x\n'))),
    ).toBe('too-many-columns')
    expect(
      fileProblem(() =>
        readTable(bytes(`a,"${'x'.repeat(MAX_RECORD + 1)}"\n`)),
      ),
    ).toBe('record-too-long')
  })

  it('refuses a file with no rows, and one that is not CSV', () => {
    expect(fileProblem(() => readTable(bytes('\n\n')))).toBe('empty')
    expect(fileProblem(() => readTable(bytes('a,"b\n')))).toBe('not-csv')
  })
})

describe('parseDate', () => {
  it.each([
    ['29/05/2026', 'dmy', '2026-05-29'],
    ['5/1/2026', 'dmy', '2026-01-05'],
    ['05-01-26', 'dmy', '2026-01-05'],
    ['05.01.2026', 'dmy', '2026-01-05'],
    ['05/29/2026', 'mdy', '2026-05-29'],
    ['2026-05-29', 'ymd', '2026-05-29'],
    ['20260529', 'ymd', '2026-05-29'],
    ['29052026', 'dmy', '2026-05-29'],
    ['29 May 26', 'dmy', '2026-05-29'],
    ['08 July 26', 'dmy', '2026-07-08'],
    ['8 Sept 2026', 'mdy', '2026-09-08'],
    ['May 29, 2026', 'dmy', '2026-05-29'],
    ['29/05/2026 14:03', 'dmy', '2026-05-29'],
    ['29/05/2026 2:03 PM', 'dmy', '2026-05-29'],
    ['31/12/99', 'dmy', '1999-12-31'],
  ] as const)('reads %s (%s) as %s', (text, order, iso) => {
    expect(parseDate(text, order)).toBe(iso)
  })

  it.each([
    ['31/02/2026', 'dmy'],
    ['29/05/2026', 'mdy'],
    ['26-05-29', 'ymd'],
    ['29 Mai 26', 'dmy'],
    ['29/05', 'dmy'],
    ['', 'dmy'],
    ['=29/05/2026', 'dmy'],
    ['29/05/1899', 'dmy'],
    ['29/05/202', 'dmy'],
    ['29/012/2026', 'dmy'],
    ['012/29/2026', 'mdy'],
  ] as const)('refuses %s (%s)', (text, order) => {
    expect(parseDate(text, order)).toBeNull()
  })
})

describe('dateOrders', () => {
  it('keeps only the orders every value fits, day first first', () => {
    expect(dateOrders(['01/02/2026', '13/02/2026'])).toEqual(['dmy'])
    expect(dateOrders(['01/02/2026', '02/13/2026'])).toEqual(['mdy'])
    expect(dateOrders(['01/02/2026', '03/04/2026'])).toEqual(['dmy', 'mdy'])
    expect(dateOrders(['2026-02-01', ''])).toEqual(['ymd'])
    expect(dateOrders(['someday'])).toEqual([])
    expect(dateOrders([''])).toEqual([])
  })
})

describe('parseBankAmount', () => {
  it.each([
    ['-15.26', -1526],
    ['+2000.00', 200000],
    ['2,000.00', 200000],
    ['$5', 500],
    ['-$5.10', -510],
    ['$-5.10', -510],
    ['AUD 7.25', 725],
    ['€12.50', 1250],
    ['-£1,007.25', -100725],
    ['12.50 €', 1250],
    ['(12.50)', -1250],
    ['($12.50)', -1250],
    ['12.50 CR', 1250],
    ['12.50 DR', -1250],
    ['−12.50', -1250],
    ['0.00', 0],
  ])('reads %s as %i cents', (text, cents) => {
    expect(parseBankAmount(text)).toBe(cents)
  })

  it.each([
    '',
    '-',
    '=1+1',
    '1.234',
    '12,50',
    '(-12.50)',
    '-12.50 CR',
    '+12.50 DR',
    '@SUM(A1)',
    'five',
    '12,50 €',
    '€',
    '¥5',
  ])('refuses %j', (text) => {
    expect(parseBankAmount(text)).toBeNull()
  })

  it('reads a comma between thousands', () => {
    expect(parseBankAmount('1,250')).toBe(125000)
  })
})

describe('parseBankAmount with a decimal comma', () => {
  it.each([
    ['12,50', 1250],
    ['1.250,00', 125000],
    ['-1.250,5', -125050],
    ['1.250', 125000],
    ['€12,50', 1250],
    ['-€ 3,20', -320],
    ['12,50 €', 1250],
    ['£7,25', 725],
    ['$5', 500],
    ['(12,50)', -1250],
    ['12,50 DR', -1250],
  ])('reads %s as %i cents', (text, cents) => {
    expect(parseBankAmount(text, true)).toBe(cents)
  })

  it.each(['12.50', '1,250.00', '12,505', 'US$5', '€', '(-12,50)'])(
    'refuses %j',
    (text) => {
      expect(parseBankAmount(text, true)).toBeNull()
    },
  )
})

describe('cleanText', () => {
  it('turns control characters into single spaces and composes', () => {
    expect(cleanText('  Fake\tCafé\r\nShop\u0000 ')).toBe('Fake Café Shop')
  })

  it('drops invisible format characters', () => {
    expect(cleanText('Fake\u202eShop\u200b Cafe\u2066')).toBe('FakeShop Cafe')
    // Joiners and soft hyphens carry meaning; they stay.
    expect(cleanText('\u{1F469}\u200d\u{1F4BB} Fake\u00adShop\u200c')).toBe(
      '\u{1F469}\u200d\u{1F4BB} Fake\u00adShop\u200c',
    )
  })

  it('keeps text that a spreadsheet would read as a formula', () => {
    expect(cleanText('=HYPERLINK("x")')).toBe('=HYPERLINK("x")')
  })
})

describe('applyMapping', () => {
  const signed: Mapping = {
    header: false,
    date: 0,
    dateOrder: 'dmy',
    description: [2],
    amount: { kind: 'signed', column: 1, negate: false },
  }
  const row = (line: number, ...cells: string[]) => ({ line, cells })

  it('reads dates, signed amounts and descriptions', () => {
    expect(
      applyMapping(
        [
          row(1, '02/03/2026', '-4.50', 'Fake Bakery'),
          row(2, '03/03/2026', '+100', 'Fake Pay'),
        ],
        signed,
        ',',
      ),
    ).toEqual({
      rows: [
        {
          line: 1,
          date: '2026-03-02',
          cents: -450,
          description: 'Fake Bakery',
        },
        { line: 2, date: '2026-03-03', cents: 10000, description: 'Fake Pay' },
      ],
      errors: [],
    })
  })

  it('skips the header, and takes the first description column with text', () => {
    const result = applyMapping(
      [
        row(1, 'Date', 'Amount', 'Details', 'Type'),
        row(2, '02/03/2026', '-1', 'Fake Kiosk', 'EFTPOS'),
        row(3, '02/03/2026', '-1', ' ', 'EFTPOS'),
      ],
      { ...signed, header: true, description: [2, 3] },
      ',',
    )
    expect(result.rows.map((parsed) => parsed.description)).toEqual([
      'Fake Kiosk',
      'EFTPOS',
    ])
  })

  it('reads amounts with a decimal comma only when the mapping says so', () => {
    const rows = [
      row(1, '02/03/2026', '-12,50', 'Fake Bakery'),
      row(2, '03/03/2026', '1.250,00 €', 'Fake Pay'),
    ]
    const comma = applyMapping(rows, { ...signed, decimalComma: true }, ';')
    expect(comma.rows.map((parsed) => parsed.cents)).toEqual([-1250, 125000])
    expect(applyMapping(rows, signed, ';').errors).toEqual([
      { line: 1, problem: 'amount', value: '-12,50' },
      { line: 2, problem: 'amount', value: '1.250,00 €' },
    ])
  })

  // Lines of a comma-separated file whose amounts were not quoted.
  const lines = (...texts: string[]) =>
    texts.map((text, index) => row(index + 1, ...text.split(',')))

  it('flags an amount under 1 split at a decimal comma when the mapping has one', () => {
    const comma = { ...signed, decimalComma: true }
    const split: Mapping = {
      ...comma,
      header: true,
      description: [1],
      amount: { kind: 'split', debit: 2, credit: 3 },
    }
    expect(
      applyMapping(
        lines('Date,Details,Debit,Credit', '03/05/2026,Fake Fee,0,50,'),
        split,
        ',',
      ),
    ).toEqual({
      rows: [],
      errors: [{ line: 2, problem: 'amount', value: '0,50' }],
    })
    expect(
      applyMapping(
        lines(
          '03/05/2026,-12,50,Fake Bakery',
          '04/05/2026,-0,50,Fake Fee',
          '05/05/2026,-3,20,Fake Cafe',
        ),
        { ...comma, description: [3] },
        ',',
      ),
    ).toEqual({
      rows: [],
      errors: [
        { line: 1, problem: 'amount', value: '-12,50' },
        { line: 2, problem: 'amount', value: '-0,50' },
        { line: 3, problem: 'amount', value: '-3,20' },
      ],
    })
    expect(
      applyMapping(
        lines('Date,Amount,Details,Reference', '04/05/2026,-0,50,Fake Fee,'),
        { ...comma, header: true },
        ',',
      ),
    ).toEqual({
      rows: [],
      errors: [{ line: 2, problem: 'amount', value: '-0,50' }],
    })
  })

  it('flags an amount that may have been split at a decimal comma when the mapping has none', () => {
    expect(
      applyMapping(
        lines(
          '03/05/2026,-12,50,Fake Bakery',
          '04/05/2026,-0,50,Fake Fee',
          '05/05/2026,-3,20,Fake Cafe',
        ),
        { ...signed, description: [3] },
        ',',
      ),
    ).toEqual({
      rows: [],
      errors: [
        { line: 1, problem: 'decimal-comma', value: '-12,50' },
        { line: 2, problem: 'decimal-comma', value: '-0,50' },
        { line: 3, problem: 'decimal-comma', value: '-3,20' },
      ],
    })
  })

  it('says where to read a decimal comma', () => {
    expect(
      rowProblem({ line: 1, problem: 'decimal-comma', value: '-12,50' }),
    ).toBe(
      '“-12,50” is not an amount; if the file uses a decimal comma, tick Amounts use a decimal comma under Columns…',
    )
  })

  it('does not take a whole amount before a cell of three digits for a decimal comma', () => {
    expect(
      applyMapping(lines('03/05/2026,-12,500,Fake Rent'), signed, ',').errors,
    ).toEqual([{ line: 1, problem: 'amount', value: '-12,500' }])
  })

  it('flips the sign for files that write money out as positive', () => {
    const result = applyMapping(
      [row(1, '02/03/2026', '4.50', 'Fake Card')],
      { ...signed, amount: { kind: 'signed', column: 1, negate: true } },
      ',',
    )
    expect(result.rows[0]?.cents).toBe(-450)
  })

  it('reads separate debit and credit columns', () => {
    const split: Mapping = {
      ...signed,
      description: [1],
      amount: { kind: 'split', debit: 2, credit: 3 },
    }
    const result = applyMapping(
      [
        row(1, '02/03/2026', 'Fake Out', '4.50', ''),
        row(2, '02/03/2026', 'Fake In', '', '9.00'),
        row(3, '02/03/2026', 'Fake Zero Debit', '0.00', '9.00'),
        row(4, '02/03/2026', 'Fake Both', '1.00', '9.00'),
        row(5, '02/03/2026', 'Fake Neither', '', ''),
        row(6, '02/03/2026', 'Fake Negative', '-1.00', ''),
      ],
      split,
      ',',
    )
    expect(result.rows.map((parsed) => parsed.cents)).toEqual([-450, 900, 900])
    expect(result.errors).toEqual([
      { line: 4, problem: 'amount', value: '1.00 / 9.00' },
      { line: 5, problem: 'amount', value: '' },
      { line: 6, problem: 'amount', value: '-1.00' },
    ])
  })

  it('names the problem with each row it cannot read', () => {
    const result = applyMapping(
      [
        row(3, '31/02/2026', '-1', 'Fake A'),
        row(4, '01/02/2026', '=1+1', 'Fake B'),
        row(5, '01/02/2026', '-1', '  '),
        row(6, '01/02/2026', '-1', 'x'.repeat(501)),
        row(7, '01/02/2026'),
      ],
      signed,
      ',',
    )
    expect(result.rows).toEqual([])
    expect(result.errors).toEqual([
      { line: 3, problem: 'date', value: '31/02/2026' },
      { line: 4, problem: 'amount', value: '=1+1' },
      { line: 5, problem: 'description', value: '' },
      { line: 6, problem: 'description-too-long', value: `${'x'.repeat(40)}…` },
      { line: 7, problem: 'amount', value: '' },
    ])
  })
})

function readFile(...lines: string[]) {
  const table = readTable(bytes(lines.join('\n')))
  const layout = detectLayout(table.rows)
  if (!layout) throw new Error('no layout')
  return applyMapping(table.rows, layout.mapping, table.delimiter)
}

describe("a row with a value past its file's columns", () => {
  const read = readFile

  // An unquoted thousands separator splits the amount and shifts every cell
  // after it; read by position, -1,200.00 would be -1.00.
  it.each([
    [
      'without a header, the amount before the description',
      [
        '01/05/2026,-15.26,FAKE CAFE,+984.74',
        '02/05/2026,-1,200.00,FAKE RENT,-215.26',
        '03/05/2026,-20.00,FAKE SHOP,-235.26',
      ],
      2,
    ],
    [
      'with a header, the amount last',
      [
        'Date,Description,Amount',
        '01/05/2026,FAKE CAFE,-15.26',
        '02/05/2026,FAKE RENT,-1,200.00',
        '03/05/2026,FAKE SHOP,-20.00',
      ],
      3,
    ],
  ])('is an amount it cannot read, %s', (_, lines, line) => {
    const parsed = read(...lines)
    expect(parsed.rows.map((row) => row.cents)).toEqual([-1526, -2000])
    expect(parsed.errors).toEqual([
      { line, problem: 'amount', value: '-1,200.00' },
    ])
  })

  it('is found against the header when most rows are that wide', () => {
    const parsed = read(
      'Date,Description,Amount',
      '01/05/2026,FAKE RENT,-1,200.00',
      '02/05/2026,FAKE PAY,2,500.00',
      '03/05/2026,FAKE CAFE,-4.50',
    )
    expect(parsed.rows.map((row) => row.cents)).toEqual([-450])
    expect(parsed.errors.map((error) => error.value)).toEqual([
      '-1,200.00',
      '2,500.00',
    ])
  })

  it('leaves rows that fill columns the header names', () => {
    // Westpac writes Serial for cheques only; NAB shortens rows that lack a
    // merchant, here most of them.
    expect(
      read(
        'Bank Account,Date,Narrative,Debit Amount,Credit Amount,Balance,Categories,Serial',
        '000000000001,29/05/2026,FAKE MARKET,15.26,,1234.56,OTHER,',
        '000000000001,28/05/2026,FAKE CHEQUE,50.00,,1249.82,OTHER,000123',
        '000000000001,27/05/2026,FAKE SHOP,4.50,,1299.82,OTHER,',
      ).errors,
    ).toEqual([])
    expect(
      read(
        'Date,Amount,Account Number,,Transaction Type,Transaction Details,Balance,Category,Merchant Name',
        '29 May 26,-15.26,0000,,CARD PURCHASE,FAKE MARKET,1234.56,Groceries,Fake Market',
        '28 May 26,-30.00,0000,,TRANSFER DEBIT,FAKE SAVINGS,1249.82,Transfers',
        '27 May 26,-20.00,0000,,TRANSFER DEBIT,FAKE SAVINGS,1279.82,Transfers',
      ).errors,
    ).toEqual([])
  })
})

describe('an amount split by an unquoted thousands separator', () => {
  // The row need be no wider than the others: an empty last cell, or one a
  // shortened row lacks, takes up the shift.
  it.each([
    [
      'Westpac, with an empty Serial last',
      [
        'Bank Account,Date,Narrative,Debit Amount,Credit Amount,Balance,Categories,Serial',
        '000000000001,29/05/2026,FAKE MARKET,15.26,,1234.56,OTHER,',
        '000000000001,28/05/2026,FAKE PAY,,2,500.00,3734.56,DEP,',
      ],
      3,
      '2,500.00',
    ],
    [
      'NAB, in a row without a merchant',
      [
        'Date,Amount,Account Number,,Transaction Type,Transaction Details,Balance,Category,Merchant Name',
        '29 May 26,-15.26,0000,,CARD PURCHASE,FAKE MARKET,1234.56,Groceries,Fake Market',
        '28 May 26,-1,200.00,0000,,TRANSFER DEBIT,FAKE SAVINGS,34.56,Transfers',
      ],
      3,
      '-1,200.00',
    ],
    [
      'ANZ, with empty columns last',
      [
        '29/05/2026,"-15.26","FAKE MARKET","","","","",""',
        '28/05/2026,-1,234,567.89,"FAKE RENT","","","","",""',
      ],
      2,
      '-1,234,567.89',
    ],
    [
      'without a header, in as many rows as not',
      [
        '01/05/2026,-15.26,FAKE CAFE,+984.74',
        '02/05/2026,-1,200.00,FAKE RENT,-215.26',
      ],
      2,
      '-1,200.00',
    ],
  ])('is an amount it cannot read: %s', (_, lines, line, value) => {
    expect(readFile(...lines).errors).toEqual([
      { line, problem: 'amount', value },
    ])
  })

  it.each([
    ['semicolon', ';'],
    ['tab', '\t'],
  ])(
    'is not looked for in a %s-separated file, where a comma splits nothing',
    (_, delimiter) => {
      const table = readTable(
        bytes(
          [
            ['Date', 'Description', 'Amount', 'Balance'],
            ['01/05/2026', 'FAKE CAFE', '15', '984.74'],
          ]
            .map((cells) => cells.join(delimiter))
            .join('\n'),
        ),
      )
      expect(table.delimiter).toBe(delimiter)
      const mapping: Mapping = {
        header: true,
        date: 0,
        dateOrder: 'dmy',
        description: [1],
        amount: { kind: 'signed', column: 2, negate: false },
      }
      expect(applyMapping(table.rows, mapping, table.delimiter)).toEqual({
        rows: [
          {
            line: 2,
            date: '2026-05-01',
            cents: 1500,
            description: 'FAKE CAFE',
          },
        ],
        errors: [],
      })
    },
  )

  it('leaves a zero beside the amount', () => {
    const parsed = readFile(
      'Bank Account,Date,Narrative,Debit Amount,Credit Amount,Balance,Categories,Serial',
      '000000000001,28/05/2026,FAKE PAY,0,500.00,1734.56,DEP,',
    )
    expect(parsed.rows.map((row) => row.cents)).toEqual([50000])
    expect(parsed.errors).toEqual([])
  })
})

describe('joinOverflow', () => {
  const row = (line: number, ...cells: string[]) => ({ line, cells })
  const rows = [
    row(1, 'Date', 'Description', 'Amount'),
    row(2, '01/02/2026', 'Fake Shop', '-5,00'),
    row(3, '02/02/2026', 'Fake Cafe', 'with a semicolon', '-3,00'),
    row(4, '03/02/2026', 'Fake Bar', '-2,00'),
  ]

  it('joins a semicolon-split description back together', () => {
    expect(joinOverflow(rows, ';', 1)[2]).toEqual(
      row(3, '02/02/2026', 'Fake Cafe; with a semicolon', '-3,00'),
    )
    expect(joinOverflow(rows, '\t', 1)[2]?.cells[1]).toBe(
      'Fake Cafe with a semicolon',
    )
  })

  it('leaves a row whose only extra cell is an empty trailing one', () => {
    const trailing = [
      ...rows.slice(0, 3),
      row(5, '04/02/2026', 'Fake Pub', '-1,00', ''),
    ]
    expect(joinOverflow(trailing, ';', 1)[3]).toEqual(trailing[3])
  })

  it('leaves comma files, rows of the usual width, and a description past it alone', () => {
    expect(joinOverflow(rows, ',', 1)).toEqual(rows)
    expect(joinOverflow(rows, ';', 1)[1]).toBe(rows[1])
    expect(joinOverflow(rows, ';', 3)).toEqual(rows)
    expect(joinOverflow(rows, ';', undefined)).toEqual(rows)
  })
})
