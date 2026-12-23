import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { NoticeBar } from '../components/NoticeBar'
import { isIsoDate } from '../../../shared/dates'
import { SEARCH_MAX } from '../../../shared/ledger'
import type {
  CurrencyTotal,
  Transaction,
  TransactionFilter,
} from '../../../shared/ledger'
import type { RuleSuggestion } from '../../../shared/rules'
import { formatAmount } from '../../../shared/money'
import { Confirm } from '../components/Dialog'
import { AccountDialog } from './AccountDialog'
import { BalanceDialog } from './BalanceDialog'
import { CategoryOptions } from './CategoryOptions'
import { checkedText, count, periodRange, PERIODS } from './format'
import { chooseImportFile } from './importing'
import type { Period } from './format'
import { RuleSuggestionBar } from './RuleSuggestionBar'
import {
  ALL,
  between,
  changedText,
  matchingCount,
  NONE,
  select,
  selectedCount,
  toRequest,
  undoneText,
  type Selection,
} from './selecting'
import { ChangeBar, SelectionBar } from './SelectionBar'
import { categoryName, useLedger } from './store'
import { TransactionDialog } from './TransactionDialog'
import { useTransactions } from './useTransactions'
import { TransactionTable } from './TransactionTable'

type Editing = { transaction?: Transaction } | null

const DATE_MIN = '1900-01-01'
const DATE_MAX = '2999-12-31'

export function Transactions({ accountId }: { accountId: number | null }) {
  const accounts = useLedger((store) => store.accounts)
  const categories = useLedger((store) => store.categories)
  const refreshLedger = useLedger((store) => store.refresh)
  const show = useLedger((store) => store.show)
  const [importProblem, setImportProblem] = useState('')
  const [suggestion, setSuggestion] = useState<RuleSuggestion | null>(null)
  const notice = useLedger((store) => store.notice)
  const setNotice = useLedger((store) => store.setNotice)
  const account = accounts.find((candidate) => candidate.id === accountId)
  // Transactions are added and imported only into unarchived accounts.
  const hasActive = accounts.some((candidate) => !candidate.archived)
  const [search, setSearch] = useState('')
  const [text, setText] = useState('')
  const [category, setCategory] = useState('')
  const [period, setPeriod] = useState<Period>('all')
  const [custom, setCustom] = useState({ from: '', to: '' })
  const [editing, setEditing] = useState<Editing>(null)
  const [editingAccount, setEditingAccount] = useState(false)
  const [checkingBalance, setCheckingBalance] = useState(false)
  const searchField = useRef<HTMLInputElement>(null)
  // ⌘N and ⌘F from the menu, also when they brought this list up.
  useEffect(() => {
    const act = (command: 'new-transaction' | 'find') => {
      const store = useLedger.getState()
      store.done()
      if (command === 'find') {
        searchField.current?.focus()
        searchField.current?.select()
      } else if (store.accounts.some((candidate) => !candidate.archived)) {
        setEditing({})
      }
    }
    const waiting = useLedger.getState().request
    if (waiting) act(waiting.command)
    return useLedger.subscribe((state, before) => {
      if (state.request && state.request !== before.request)
        act(state.request.command)
    })
  }, [])

  // Searching waits for a pause in typing.
  useEffect(() => {
    const timer = setTimeout(() => setText(search), 200)
    return () => clearTimeout(timer)
  }, [search])

  const filter = useMemo((): TransactionFilter => {
    // A custom bound counts once it is a whole date in range.
    const range =
      period === 'custom'
        ? {
            ...(isIsoDate(custom.from) ? { from: custom.from } : {}),
            ...(isIsoDate(custom.to) ? { to: custom.to } : {}),
          }
        : periodRange(period)
    return {
      ...(accountId === null ? {} : { accountId }),
      ...(category === ''
        ? {}
        : { category: category === 'none' ? 'none' : Number(category) }),
      ...range,
      ...(text.trim() ? { text: text.trim() } : {}),
    }
  }, [accountId, category, period, custom, text])

  const checked = account ? checkedText(account) : null

  const list = useTransactions(filter)
  // A selection is of one filter: another starts with none.
  const filterKey = JSON.stringify(filter)
  const [picked, setPicked] = useState<{
    key: string
    selection: Selection
    /** The row a range with Shift starts from. */
    last: number | null
  }>({ key: filterKey, selection: NONE, last: null })
  if (picked.key !== filterKey)
    setPicked({ key: filterKey, selection: NONE, last: null })
  const { selection } = picked
  // What a change of many did, in the account it was made in: leaving that
  // account ends it, and one answered after that waits there.
  const [change, setChange] = useState<{
    accountId: number | null
    message: string
    undo: number | null
  } | null>(null)
  const [shownIn, setShownIn] = useState(accountId)
  if (shownIn !== accountId) {
    setShownIn(accountId)
    if (change?.accountId === shownIn) setChange(null)
  }
  const accountShown = useRef(accountId)
  useEffect(() => {
    accountShown.current = accountId
  }, [accountId])
  const [changeProblem, setChangeProblem] = useState('')
  const [changing, setChanging] = useState(false)
  const selectAll = useRef<HTMLInputElement>(null)
  const matching = matchingCount(list.totals)
  const selected = selectedCount(selection, matching)
  const whole = selected > 0 && selected === matching
  const some = selected > 0 && !whole
  useEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = some
  }, [some])
  const setSelection = (next: Selection, last: number | null = null) => {
    // All but every one is none, also once more transactions match.
    const none = selectedCount(next, matching) === 0
    setPicked((before) =>
      // A change answered late leaves the selection of another filter.
      before.key === filterKey
        ? { key: filterKey, selection: none ? NONE : next, last }
        : before,
    )
    setChangeProblem('')
  }
  const clearSelection = () => setSelection(NONE)
  const leaveSelection = () => {
    clearSelection()
    selectAll.current?.focus()
  }
  const selectRow = (id: number, on: boolean, range: boolean) => {
    const ids = range
      ? between(
          list.rows.map((row) => row.id),
          picked.last,
          id,
        )
      : [id]
    setSelection(select(selection, ids, on), id)
  }
  const escapeSelection = (event: KeyboardEvent) => {
    // A picker open in a row closes on Escape by itself.
    if (event.key !== 'Escape' || event.defaultPrevented || selected === 0)
      return
    event.preventDefault()
    leaveSelection()
  }
  const narrowed = Object.keys(filter).some((key) => key !== 'accountId')
  const names = useMemo(
    () => new Map(accounts.map((option) => [option.id, option.name])),
    [accounts],
  )

  // After a change the list and the sidebar load again, keeping the place.
  const saved = () => {
    clearSelection()
    void list.refresh()
    void refreshLedger()
  }

  const suggestion$ = useRef(0)
  /** After the user sets a category, a rule may be worth offering. */
  const suggestFor = (id: number) => {
    // Only the answer for the latest change counts.
    const asked = ++suggestion$.current
    const answer = (value: RuleSuggestion | null) => {
      if (asked === suggestion$.current) setSuggestion(value)
    }
    window.ledger.rules.suggest(id).then(answer, () => answer(null))
  }

  /** Focuses the header's box, unless another account is shown by now. */
  const focusSelectAll = () => {
    if (accountShown.current === accountId) selectAll.current?.focus()
  }

  const setSelected = async (categoryId: number | null) => {
    if (changing) return
    setChanging(true)
    // Beside the selection, or where it was once another account is shown.
    const setProblem = (message: string) =>
      accountShown.current === accountId
        ? setChangeProblem(message)
        : setChange({ accountId, message, undo: null })
    try {
      const result = await window.ledger.transactions.categorize(
        toRequest(selection, filter),
        categoryId,
      )
      if (!result.ok) {
        setProblem('The category no longer exists.')
        return
      }
      setChange({
        accountId,
        message: changedText(
          result,
          categoryName(categories, categoryId) ?? 'Uncategorized',
        ),
        undo: result.change,
      })
      // A rule offered before was for one of the transactions of then.
      suggestion$.current++
      setSuggestion(null)
      saved()
      if (result.change === null) focusSelectAll()
    } catch {
      setProblem('The categories could not be changed.')
    } finally {
      setChanging(false)
    }
  }

  const undoChange = async (undo: number) => {
    try {
      const result = await window.ledger.transactions.undoCategorize(undo)
      setChange({
        accountId,
        message: result.ok
          ? undoneText(result)
          : 'The change can no longer be undone.',
        undo: null,
      })
      saved()
      focusSelectAll()
    } catch {
      setChange({
        accountId,
        message: 'The categories could not be changed.',
        undo,
      })
    }
  }

  const startImport = async () => {
    try {
      const chosen = await chooseImportFile()
      if (!chosen) return
      if ('problem' in chosen) setImportProblem(chosen.problem)
      else show({ name: 'import', file: chosen.file, accountId })
    } catch {
      setImportProblem('The file could not be opened.')
    }
  }

  /** Opens a transaction as it is stored: the list can be behind a change. */
  const edit = async ({ id }: Transaction) => {
    try {
      const { rows } = await window.ledger.transactions.page({ id }, 1)
      if (rows[0]) return setEditing({ transaction: rows[0] })
    } catch {
      // The list says when transactions cannot be loaded.
    }
    void list.refresh()
  }

  const recategorize = async (row: Transaction, value: string) => {
    const categoryId = value === '' ? null : Number(value)
    try {
      const result = await window.ledger.transactions.setCategory(
        row.id,
        categoryId,
      )
      // Under a category filter the row may no longer belong in the list.
      if (result.ok && filter.category === undefined) {
        list.setCategory(row.id, categoryId)
      } else {
        clearSelection()
        void list.refresh()
      }
      if (result.ok && categoryId !== null) suggestFor(row.id)
      void refreshLedger()
    } catch {
      void list.refresh()
    }
  }

  return (
    <div className="content">
      <header className="toolbar">
        <h1>{account?.name ?? 'All Transactions'}</h1>
        <div className="actions">
          {account && (
            <button
              type="button"
              className="secondary"
              onClick={() => setEditingAccount(true)}
            >
              Edit Account…
            </button>
          )}
          {account && (
            <button
              type="button"
              className="secondary"
              onClick={() => setCheckingBalance(true)}
            >
              Check Balance…
            </button>
          )}
          <button
            type="button"
            className="secondary"
            disabled={!hasActive}
            onClick={() => void startImport()}
          >
            Import…
          </button>
          <button
            type="button"
            disabled={!hasActive}
            onClick={() => setEditing({})}
          >
            Add Transaction
          </button>
        </div>
      </header>

      <div className="filters" role="search">
        <input
          ref={searchField}
          type="search"
          aria-label="Search"
          placeholder="Search"
          maxLength={SEARCH_MAX}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <select
          aria-label="Category"
          value={category}
          onChange={(event) => setCategory(event.target.value)}
        >
          <option value="">All Categories</option>
          <option value="none">Uncategorized</option>
          <CategoryOptions />
        </select>
        <select
          aria-label="Period"
          value={period}
          onChange={(event) => setPeriod(event.target.value as Period)}
        >
          {Object.entries(PERIODS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        {period === 'custom' && (
          <>
            <input
              type="date"
              aria-label="From"
              min={DATE_MIN}
              max={DATE_MAX}
              value={custom.from}
              onChange={(event) =>
                setCustom({ ...custom, from: event.target.value })
              }
            />
            <input
              type="date"
              aria-label="To"
              min={DATE_MIN}
              max={DATE_MAX}
              value={custom.to}
              onChange={(event) =>
                setCustom({ ...custom, to: event.target.value })
              }
            />
          </>
        )}
        <p className="totals" aria-live="polite">
          {totalsText(list.totals)}
        </p>
      </div>
      {account && (
        <div aria-live="polite">
          {checked && <p className="checked">{checked}</p>}
        </div>
      )}

      <TransactionTable
        rows={list.rows}
        showAccount={accountId === null}
        names={names}
        more={list.more}
        failed={list.pageFailed}
        onMore={() => void list.loadMore()}
        onRetry={list.retry}
        onEdit={(row) => void edit(row)}
        onCategory={(row, value) => void recategorize(row, value)}
        selection={selection}
        whole={whole}
        selectable={list.current}
        selectAll={selectAll}
        onSelect={selectRow}
        onSelectAll={() => setSelection(whole || matching === 0 ? NONE : ALL)}
        onKeyDown={escapeSelection}
      />
      {!list.loading && list.rows.length === 0 && (
        <p className="empty">
          {list.failed
            ? 'The transactions could not be loaded.'
            : narrowed
              ? 'No matching transactions'
              : 'No transactions'}
        </p>
      )}

      {editing && (
        <TransactionDialog
          {...editing}
          {...(accountId === null ? {} : { accountId })}
          onSaved={(categorized) => {
            saved()
            if (categorized !== undefined) suggestFor(categorized)
          }}
          onClose={() => setEditing(null)}
        />
      )}
      {selected > 0 && (
        <SelectionBar
          count={selected}
          ready={list.settled && !changing}
          problem={changeProblem}
          onSet={(categoryId) => void setSelected(categoryId)}
          onClear={leaveSelection}
          onKeyDown={escapeSelection}
        />
      )}
      <div aria-live="polite">
        {change && change.accountId === accountId && (
          <ChangeBar
            key={change.undo}
            message={change.message}
            onUndo={
              change.undo === null
                ? null
                : () => void undoChange(change.undo ?? 0)
            }
            onDismiss={() => setChange(null)}
          />
        )}
        <NoticeBar message={notice} onDismiss={() => setNotice(null)} />
        {suggestion && (
          <RuleSuggestionBar
            key={`${suggestion.pattern}:${suggestion.categoryId}`}
            suggestion={suggestion}
            onDone={(changed) => {
              setSuggestion(null)
              if (changed) saved()
            }}
          />
        )}
      </div>
      {importProblem && (
        <Confirm
          title="Can’t Import File"
          message={importProblem}
          onCancel={() => setImportProblem('')}
        />
      )}
      {editingAccount && account && (
        <AccountDialog
          account={account}
          onClose={() => setEditingAccount(false)}
        />
      )}
      {checkingBalance && account && (
        <BalanceDialog
          account={account}
          onChecked={setNotice}
          onClose={() => setCheckingBalance(false)}
        />
      )}
    </div>
  )
}

/** "1,204 transactions · $12,345.67 · CNY 1,383.14": each currency on its own. */
function totalsText(totals: CurrencyTotal[]) {
  const transactions = matchingCount(totals)
  if (transactions === 0) return ''
  return [
    count(transactions, 'transaction'),
    ...totals.map((total) => formatAmount(total.cents, total.currency)),
  ].join(' · ')
}
