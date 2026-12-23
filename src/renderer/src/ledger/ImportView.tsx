import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { ImportRequest } from '../../../shared/api'
import type {
  Encoding,
  ImportFile,
  ImportPreview,
  ImportTarget,
  Mapping,
} from '../../../shared/imports'
import { formatAmount, type Currency } from '../../../shared/money'
import { CheckedQuestion, type Question } from './CheckedQuestion'
import { balanceText, count, formatDate } from './format'
import {
  amountsText,
  balancesAfter,
  dateQuestionText,
  dayAndMonth,
  feesText,
  FILE_PROBLEMS,
  investmentsLeftOut,
  leftUnread,
  notPosted,
  signQuestionText,
  rowProblem,
  TEMPLATE_NAMES,
  unmatchedAfter,
  unmatchedText,
} from './importing'
import { Dialog } from '../components/Dialog'
import { ErrorText } from '../components/ErrorText'
import { useLedger } from './store'
import { ColumnEditor } from './ColumnEditor'
import { PreviewRows } from './PreviewRows'

/** Why a preview or an import was refused. */
const IMPORT_PROBLEMS = {
  ...FILE_PROBLEMS,
  'not-found': 'The file is no longer open. Choose it again.',
  nothing: 'No rows are selected.',
  changed: 'The rows changed. Check them and import again.',
  full: 'The rows could not be imported: the drive that holds the vault is full.',
}

/** Transactions listed that no row of the file matches; more are counted. */
const UNMATCHED_SHOWN = 100

/** Columns to start from when nothing about the file could be told. */
function fallbackMapping(columns: number): Mapping {
  const last = Math.max(0, columns - 1)
  return {
    header: false,
    date: 0,
    dateOrder: 'dmy',
    description: [Math.min(2, last)],
    amount: { kind: 'signed', column: Math.min(1, last), negate: false },
  }
}

export function ImportView({
  file,
  accountId,
}: {
  file: ImportFile
  accountId: number | null
}) {
  const accounts = useLedger((store) => store.accounts)
  const show = useLedger((store) => store.show)
  const refresh = useLedger((store) => store.refresh)
  const setNotice = useLedger((store) => store.setNotice)
  const [encoding, setEncoding] = useState<Encoding>(file.encoding)
  const [mapping, setMapping] = useState<Mapping>(
    file.mapping ?? fallbackMapping(file.columns),
  )
  // Opens when the columns are unknown.
  const [editingColumns, setEditingColumns] = useState(
    file.format === 'csv' && file.mapping === null,
  )
  // Whether the user chose the order of day and month, here or under Columns….
  const [orderChosen, setOrderChosen] = useState(false)
  // The page's account is the target, unless it is archived.
  const [targets, setTargets] = useState<ImportTarget[]>(() =>
    file.groups
      ? file.groups.map((group) => ({ key: group.key, accountId: null }))
      : [
          {
            key: '',
            accountId:
              accounts.find(
                (account) => account.id === accountId && !account.archived,
              )?.id ?? null,
          },
        ],
  )
  // Whether Money out is positive was ticked on this page.
  const [signTicked, setSignTicked] = useState(false)
  // The preview shown, and the settings it was made with.
  const [answer, setAnswer] = useState<{
    request: ImportRequest
    preview: ImportPreview
  } | null>(null)
  const [problem, setProblem] = useState('')
  const [selected, setSelected] = useState<Set<number>>(new Set())
  // The accounts to take the opening balance the preview offers them.
  const [openings, setOpenings] = useState<Set<number>>(new Set())
  const [importing, setImporting] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [question, setQuestion] = useState<Question | null>(null)

  const request = useMemo(
    (): ImportRequest => ({ id: file.id, encoding, mapping, targets }),
    [file.id, encoding, mapping, targets],
  )
  const anyTarget = targets.some((target) => target.accountId !== null)
  // With every account skipped there is nothing to show.
  const preview = anyTarget ? (answer?.preview ?? null) : null
  // Rows are chosen by their place in a preview; until the preview for the
  // current settings arrives, the selection belongs to other rows.
  const current = anyTarget && answer?.request === request

  // Each change reads the file again; an older answer that arrives late is dropped.
  const generation = useRef(0)
  useEffect(() => {
    if (!anyTarget) return
    const current = ++generation.current
    window.ledger.imports.preview(request).then(
      (result) => {
        if (current !== generation.current) return
        if (!result.ok) {
          setAnswer(null)
          setSelected(new Set())
          setProblem(IMPORT_PROBLEMS[result.reason])
          return
        }
        setProblem('')
        setAnswer({ request, preview: result.preview })
        setSelected(
          new Set(
            result.preview.rows
              .filter((row) => row.status === 'new')
              .map((row) => row.index),
          ),
        )
        setOpenings(new Set())
      },
      () => {
        if (current === generation.current) {
          setProblem('The file could not be read.')
        }
      },
    )
  }, [request, anyTarget])

  const shown = useMemo(
    () => preview?.rows.filter((row) => row.status !== 'duplicate') ?? [],
    [preview],
  )
  const { amount } = mapping
  const signed = amount.kind === 'signed' && amount.direction === undefined
  // Ticked by an earlier import, the box is out of question.
  const settled = signed && amount.negate && !signTicked
  const target = accounts.find(({ id }) => id === targets[0]?.accountId)
  const signText =
    preview && file.format === 'csv' && !settled
      ? signQuestionText(preview, mapping, file.template, target?.type)
      : null
  const unposted = preview && notPosted(preview.unposted)
  const dateQuestion = preview?.dateQuestion ?? null
  const unanswered = dateQuestion !== null && !orderChosen
  const duplicates = (preview?.rows.length ?? 0) - shown.length
  const possible = shown.filter((row) => row.status === 'possible').length
  const currencies = useMemo(
    () => new Map(accounts.map((account) => [account.id, account.currency])),
    [accounts],
  )
  const names = useMemo(
    () => new Map(accounts.map((account) => [account.id, account.name])),
    [accounts],
  )
  // Possible duplicates left unselected may be transactions of their own, so
  // the page counts them and their total beside Import, money out and in apart.
  const leftOut = useMemo(() => {
    const rows = current
      ? shown.filter(
          (row) => row.status === 'possible' && !selected.has(row.index),
        )
      : []
    const sums = new Map<string, { currency: Currency; cents: number }>()
    for (const row of rows) {
      const currency = currencies.get(row.accountId) ?? 'AUD'
      const key = `${currency}${row.amountCents > 0 ? '+' : '-'}`
      const sum = sums.get(key) ?? { currency, cents: 0 }
      sums.set(key, { currency, cents: sum.cents + row.amountCents })
    }
    const total = [...sums.values()]
      .map(({ currency, cents }) => formatAmount(cents, currency))
      .join(', ')
    return { count: rows.length, total }
  }, [current, shown, selected, currencies])
  // The balance a bank file states against the ledger's as Import would
  // leave it, following the rows selected (D055).
  const checks = useMemo(
    () => (preview ? balancesAfter(preview, selected, openings) : []),
    [preview, selected, openings],
  )
  const single = targets.filter((target) => target.accountId !== null)
  const importLabel =
    selected.size > 0
      ? `Import ${count(selected.size, 'Transaction')}`
      : 'Import'

  const changeMapping = (next: Mapping) => {
    if (next.dateOrder !== mapping.dateOrder) setOrderChosen(true)
    if (next.amount.kind === 'signed' && next.amount.negate) setSignTicked(true)
    setMapping(next)
  }

  const close = () => {
    void window.ledger.imports.discard(file.id)
    show({ name: 'transactions', accountId })
  }

  const commit = async (confirmed = false) => {
    setImporting(true)
    try {
      const result = await window.ledger.imports.commit(
        request,
        [...selected],
        [...openings],
        confirmed,
      )
      if (!result.ok) {
        if (result.reason === 'checked') {
          return setQuestion({
            checks: result.checks,
            action: importLabel,
            confirm: () => void commit(true),
          })
        }
        setProblem(IMPORT_PROBLEMS[result.reason])
        return
      }
      await refresh()
      setNotice(
        [
          `Imported ${count(result.count, 'transaction')}.`,
          preview && preview.errors.length > 0 && leftUnread(preview.errors),
          result.paired > 0 && `${count(result.paired, 'transfer')} paired.`,
          ...result.balances.map((check) =>
            balanceText(
              check,
              currencies.get(check.accountId) ?? 'AUD',
              single.length > 1 ? names.get(check.accountId) : undefined,
            ),
          ),
        ]
          .filter(Boolean)
          .join(' '),
      )
      show({
        name: 'transactions',
        accountId: single.length === 1 ? (single[0]?.accountId ?? null) : null,
      })
    } catch {
      setProblem('The rows could not be imported.')
    } finally {
      setImporting(false)
    }
  }

  const toggle = useCallback((index: number, on: boolean) => {
    setSelected((before) => {
      const next = new Set(before)
      if (on) next.add(index)
      else next.delete(index)
      return next
    })
  }, [])
  const allSelected =
    shown.length > 0 && shown.every((row) => selected.has(row.index))

  return (
    <div className="content import">
      <header className="toolbar">
        <h1>Import {file.fileName}</h1>
        <div className="actions">
          {leftOut.count > 0 && (
            <span className="muted left-out">
              {count(leftOut.count, 'possible duplicate')} not selected ·{' '}
              {leftOut.total}
            </span>
          )}
          <button type="button" className="secondary" onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            disabled={
              importing || !current || unanswered || selected.size === 0
            }
            onClick={() =>
              leftOut.count > 0 ? setConfirming(true) : void commit()
            }
          >
            {importLabel}
          </button>
        </div>
      </header>

      <div className="import-setup">
        {file.groups ? (
          <fieldset className="targets">
            <legend>Accounts</legend>
            {file.groups.map((group, index) => (
              <label key={group.key}>
                <span>
                  {group.key === '' ? 'No account' : `Account ${group.key}`}
                  <span className="muted"> · {count(group.rows, 'row')}</span>
                </span>
                <AccountSelect
                  value={targets[index]?.accountId ?? null}
                  skippable
                  onChange={(value) =>
                    setTargets(
                      targets.map((target, at) =>
                        at === index ? { ...target, accountId: value } : target,
                      ),
                    )
                  }
                />
              </label>
            ))}
          </fieldset>
        ) : (
          <label className="inline-field">
            Account
            <AccountSelect
              value={targets[0]?.accountId ?? null}
              onChange={(value) => setTargets([{ key: '', accountId: value }])}
            />
          </label>
        )}
        <div className="setup-end">
          {preview?.amounts && (
            <span className="muted">{amountsText(preview.amounts)}</span>
          )}
          <span className="muted">
            {file.format === 'ofx'
              ? 'OFX format'
              : file.template
                ? `${TEMPLATE_NAMES[file.template]} format`
                : 'Other format'}
          </span>
          {file.format === 'csv' && (
            <button
              type="button"
              className="secondary"
              aria-expanded={editingColumns}
              onClick={() => setEditingColumns(!editingColumns)}
            >
              Columns…
            </button>
          )}
        </div>
      </div>

      {editingColumns && (
        <ColumnEditor
          file={file}
          mapping={mapping}
          encoding={encoding}
          onMapping={changeMapping}
          onEncoding={setEncoding}
        />
      )}

      <ErrorText message={problem} className="import-problem" />

      {dateQuestion && (
        <fieldset className="import-question">
          <legend>{dateQuestionText(dateQuestion)}</legend>
          <div className="segmented">
            {dateQuestion.readings.map(({ order, date }) => (
              <label key={order}>
                <input
                  type="radio"
                  name="date-order"
                  checked={orderChosen && mapping.dateOrder === order}
                  onChange={() => {
                    setOrderChosen(true)
                    setMapping({ ...mapping, dateOrder: order })
                  }}
                />
                {dayAndMonth(date)}
              </label>
            ))}
          </div>
        </fieldset>
      )}

      {preview && (
        <p className="import-summary" aria-live="polite">
          {[
            (shown.length - possible > 0 || possible === 0) &&
              count(shown.length - possible, 'new transaction'),
            possible > 0 && count(possible, 'possible duplicate'),
            duplicates > 0 && `${count(duplicates, 'row')} already imported`,
            preview.errors.length > 0 &&
              `${count(preview.errors.length, 'row')} not readable`,
            mapping.skip && `${count(mapping.skip, 'line')} skipped`,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      )}

      {signText && (
        <div className="import-question">
          <p>{signText}</p>
          {signed && (
            <label className="check">
              <input
                type="checkbox"
                checked={amount.negate}
                onChange={(event) =>
                  changeMapping({
                    ...mapping,
                    amount: { ...amount, negate: event.target.checked },
                  })
                }
              />
              Money out is positive
            </label>
          )}
        </div>
      )}

      {unposted && <p className="import-summary">{unposted}</p>}

      {preview?.fees && (
        <p className="import-summary">{feesText(preview.fees)}</p>
      )}

      {file.investments > 0 && (
        <p className="import-summary">{investmentsLeftOut(file.investments)}</p>
      )}

      {checks.length > 0 && (
        <div className="import-balances">
          {checks.map((check, at) => {
            const currency = currencies.get(check.accountId) ?? 'AUD'
            const name =
              single.length > 1 ? names.get(check.accountId) : undefined
            const { openingCents = null, replacesCents } =
              preview?.balances[at] ?? {}
            const unmatched = preview
              ? unmatchedAfter(preview, check, selected)
              : []
            return (
              <Fragment key={check.accountId}>
                <p aria-live="polite">{balanceText(check, currency, name)}</p>
                {openingCents !== null && (
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={openings.has(check.accountId)}
                      onChange={(event) => {
                        const next = new Set(openings)
                        if (event.target.checked) next.add(check.accountId)
                        else next.delete(check.accountId)
                        setOpenings(next)
                      }}
                    />
                    {`${replacesCents === undefined ? 'Set' : 'Change'} the opening balance${name ? ` of ${name}` : ''}${replacesCents === undefined ? '' : ` from ${formatAmount(replacesCents, currency)}`} to ${formatAmount(openingCents, currency)} so the balance matches the bank’s`}
                  </label>
                )}
                {unmatched.length > 0 && (
                  <details className="import-unmatched" open>
                    <summary>{unmatchedText(unmatched.length, name)}</summary>
                    <ul>
                      {unmatched.slice(0, UNMATCHED_SHOWN).map((found) => (
                        <li key={found.id}>
                          {[
                            formatDate(found.date),
                            found.description,
                            formatAmount(found.amountCents, currency),
                          ].join(' · ')}
                        </li>
                      ))}
                      {unmatched.length > UNMATCHED_SHOWN && (
                        <li>
                          {`${(unmatched.length - UNMATCHED_SHOWN).toLocaleString('en-AU')} more`}
                        </li>
                      )}
                    </ul>
                  </details>
                )}
              </Fragment>
            )
          })}
        </div>
      )}

      {preview && (
        <div
          className="table"
          role="table"
          aria-label="Rows to import"
          aria-busy={!current}
          aria-rowcount={shown.length + 1}
        >
          <div
            className={`tr head preview${file.groups ? ' with-account' : ''}`}
            role="row"
          >
            <span role="columnheader">
              <input
                type="checkbox"
                aria-label="Select all"
                checked={allSelected}
                disabled={shown.length === 0}
                onChange={(event) =>
                  setSelected(
                    event.target.checked
                      ? new Set(shown.map((row) => row.index))
                      : new Set(),
                  )
                }
              />
            </span>
            <span role="columnheader">Date</span>
            <span role="columnheader">Description</span>
            <span role="columnheader" className="category">
              Category
            </span>
            {file.groups && (
              <span role="columnheader" className="account">
                Account
              </span>
            )}
            <span role="columnheader" className="amount">
              Amount
            </span>
            <span role="columnheader" className="matches">
              Matches
            </span>
          </div>
          <PreviewRows
            rows={shown}
            selected={selected}
            onToggle={toggle}
            groups={file.groups !== null}
            currencies={currencies}
            names={names}
          />
        </div>
      )}

      {preview && preview.errors.length > 0 && (
        <details className="import-errors">
          <summary>{count(preview.errors.length, 'row')} not readable</summary>
          <ul>
            {preview.errors.map((error, index) => (
              <li key={index}>
                Line {error.line}: {rowProblem(error)}
              </li>
            ))}
          </ul>
        </details>
      )}

      {question && (
        <CheckedQuestion {...question} onClose={() => setQuestion(null)} />
      )}
      {confirming && (
        <Dialog
          title="Skip Possible Duplicates?"
          description={`${count(leftOut.count, 'possible duplicate')} (${leftOut.total}) will not be imported.`}
          onClose={() => setConfirming(false)}
        >
          <div className="actions">
            <button
              type="button"
              className="secondary"
              onClick={() => setConfirming(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                setConfirming(false)
                void commit()
              }}
            >
              {importLabel}
            </button>
          </div>
        </Dialog>
      )}
    </div>
  )
}

function AccountSelect({
  value,
  skippable = false,
  onChange,
}: {
  value: number | null
  skippable?: boolean
  onChange: (value: number | null) => void
}) {
  const accounts = useLedger((store) => store.accounts)
  return (
    <select
      value={value ?? ''}
      onChange={(event) =>
        onChange(event.target.value === '' ? null : Number(event.target.value))
      }
    >
      {(skippable || value === null) && (
        <option value="">{skippable ? 'Skip' : 'Choose…'}</option>
      )}
      {accounts
        .filter((account) => !account.archived)
        .map((account) => (
          <option key={account.id} value={account.id}>
            {account.name}
          </option>
        ))}
    </select>
  )
}
