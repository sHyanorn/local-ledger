import {
  DATE_ORDERS,
  ENCODINGS,
  SKIP_MAX,
  type Encoding,
  type ImportFile,
  type Mapping,
} from '../../../shared/imports'
import { DATE_ORDER_NAMES, ENCODING_NAMES } from './importing'

export function ColumnEditor({
  file,
  mapping,
  encoding,
  onMapping,
  onEncoding,
}: {
  file: ImportFile
  mapping: Mapping
  encoding: Encoding
  onMapping: (mapping: Mapping) => void
  onEncoding: (encoding: Encoding) => void
}) {
  const { skip = 0 } = mapping
  const table = file.sample.filter(({ line }) => line > skip)
  const first = table[0]?.cells ?? []
  const example = table[mapping.header ? 1 : 0]?.cells ?? []
  const label = (index: number) => {
    const name = mapping.header ? first[index]?.trim() : ''
    const value = example[index]?.trim()
    return [`${index + 1}`, name || value].filter(Boolean).join(' · ')
  }
  const columns = [...Array(file.columns).keys()]
  // A plain function, not a component: a component defined here would be
  // a new type each render, and its select would lose focus on every change.
  const columnSelect = (
    name: string,
    value: number,
    onChange: (value: number) => void,
  ) => (
    <label>
      {name}
      <select
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      >
        {columns.map((index) => (
          <option key={index} value={index}>
            {label(index)}
          </option>
        ))}
      </select>
    </label>
  )
  /** As above, where the setting can name no column. */
  const optionalColumn = (
    name: string,
    none: string,
    value: number | null,
    onChange: (value: number | null) => void,
  ) => (
    <label>
      {name}
      <select
        value={value ?? ''}
        onChange={(event) =>
          onChange(
            event.target.value === '' ? null : Number(event.target.value),
          )
        }
      >
        <option value="">{none}</option>
        {columns.map((index) => (
          <option key={index} value={index}>
            {label(index)}
          </option>
        ))}
      </select>
    </label>
  )
  const amount = mapping.amount

  return (
    <section className="columns" aria-label="Columns">
      <div className="form column-form">
        {columnSelect('Date', mapping.date, (date) =>
          onMapping({ ...mapping, date }),
        )}
        <label>
          Date format
          <select
            value={mapping.dateOrder}
            onChange={(event) =>
              onMapping({
                ...mapping,
                dateOrder: event.target.value as Mapping['dateOrder'],
              })
            }
          >
            {DATE_ORDERS.map((order) => (
              <option key={order} value={order}>
                {DATE_ORDER_NAMES[order]}
              </option>
            ))}
          </select>
        </label>
        {columnSelect('Description', mapping.description[0] ?? 0, (column) =>
          onMapping({ ...mapping, description: [column] }),
        )}
        <label>
          Text encoding
          <select
            value={encoding}
            onChange={(event) => onEncoding(event.target.value as Encoding)}
          >
            {ENCODINGS.map((option) => (
              <option key={option} value={option}>
                {ENCODING_NAMES[option]}
              </option>
            ))}
          </select>
        </label>
        <fieldset className="segmented">
          <legend>Amounts</legend>
          <label>
            <input
              type="radio"
              name="amount-kind"
              checked={amount.kind === 'signed'}
              onChange={() =>
                onMapping({
                  ...mapping,
                  amount: {
                    kind: 'signed',
                    column:
                      amount.kind === 'split' ? amount.debit : amount.column,
                    negate: false,
                  },
                })
              }
            />
            One Column
          </label>
          <label>
            <input
              type="radio"
              name="amount-kind"
              checked={amount.kind === 'split'}
              onChange={() => {
                const start =
                  amount.kind === 'signed' ? amount.column : amount.debit
                onMapping({
                  ...mapping,
                  amount: {
                    kind: 'split',
                    debit: start,
                    credit: Math.min(start + 1, file.columns - 1),
                  },
                })
              }}
            />
            Out and In
          </label>
        </fieldset>
        {amount.kind === 'signed' ? (
          <>
            {columnSelect('Amount', amount.column, (column) =>
              onMapping({ ...mapping, amount: { ...amount, column } }),
            )}
            {optionalColumn(
              'Debit or credit',
              'By the sign',
              amount.direction ?? null,
              (direction) => {
                const { direction: _none, ...rest } = amount
                onMapping({
                  ...mapping,
                  amount:
                    direction === null
                      ? rest
                      : { ...rest, negate: false, direction },
                })
              },
            )}
            {amount.direction === undefined && (
              <label className="check">
                <input
                  type="checkbox"
                  checked={amount.negate}
                  onChange={(event) =>
                    onMapping({
                      ...mapping,
                      amount: { ...amount, negate: event.target.checked },
                    })
                  }
                />
                Money out is positive
              </label>
            )}
          </>
        ) : (
          <>
            {columnSelect('Money out', amount.debit, (debit) =>
              onMapping({ ...mapping, amount: { ...amount, debit } }),
            )}
            {columnSelect('Money in', amount.credit, (credit) =>
              onMapping({ ...mapping, amount: { ...amount, credit } }),
            )}
          </>
        )}
        {optionalColumn(
          'Balance',
          'None',
          mapping.balance === undefined ? file.balanceColumn : mapping.balance,
          (balance) => {
            // Left out when it is the one detected, as the decimal comma is.
            const { balance: _detected, ...rest } = mapping
            onMapping(
              balance === file.balanceColumn ? rest : { ...rest, balance },
            )
          },
        )}
        <label>
          Lines to skip
          <input
            type="number"
            min={0}
            max={SKIP_MAX}
            value={skip}
            onChange={(event) => {
              const lines = Math.trunc(event.target.valueAsNumber) || 0
              const { skip: _none, ...rest } = mapping
              onMapping(
                lines > 0 ? { ...rest, skip: Math.min(lines, SKIP_MAX) } : rest,
              )
            }}
          />
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={mapping.decimalComma ?? false}
            onChange={(event) => {
              // Left out when off, so the mapping matches a bank's layout.
              const { decimalComma: _off, ...rest } = mapping
              onMapping(
                event.target.checked ? { ...rest, decimalComma: true } : rest,
              )
            }}
          />
          Amounts use a decimal comma
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={mapping.header}
            onChange={(event) =>
              onMapping({ ...mapping, header: event.target.checked })
            }
          />
          First row names the columns
        </label>
      </div>
    </section>
  )
}
