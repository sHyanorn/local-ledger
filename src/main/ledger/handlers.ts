// IPC handlers for the ledger. Each reads the open database from the vault,
// so a call while the vault is locked fails with the code "locked".
import type { Handle } from '../dispatch'
import { isoDate } from '../../shared/dates'
import type { Settings } from '../../shared/settings'
import type { Vault } from '../vault/vault'
import {
  archiveAccount,
  createAccount,
  deleteAccount,
  listAccounts,
  updateAccount,
} from './accounts'
import { categorize, undoCategorize } from './bulk-category'
import { monthBudgets, possibleInBudgets, setBudget } from './budgets'
import {
  askFirst,
  checkBalance,
  latestOfEach,
  removeCheck,
  withBroken,
} from './checks'
import { categoryTrend, possibleInReport, reportData } from './reports'
import { getSettings, updateSettings } from './settings'
import {
  createCategory,
  deleteCategory,
  listCategories,
  updateCategory,
} from './categories'
import {
  createRule,
  declineSuggestion,
  deleteRule,
  listRules,
  moveRule,
  ruleReach,
  suggestRule,
  updateRule,
} from './rules'
import {
  createSchedule,
  deleteSchedule,
  listSchedules,
  postSchedules,
  updateSchedule,
} from './schedules'
import {
  countPossibleTransfers,
  linkTransfer,
  possibleTransfers,
  rejectTransfer,
  transferChoices,
  unlinkTransfer,
} from './transfers'
import {
  createTransaction,
  deleteTransaction,
  pageTransactions,
  setTransactionCategory,
  totalTransactions,
  updateTransaction,
} from './transactions'

/** `onSettings` hears of each change to the settings. */
export function handleLedger(
  vault: Vault,
  handle: Handle,
  onSettings: (settings: Settings) => void = () => {},
): void {
  const db = () => vault.database()
  // Schedules fall, and days end, on the user's local dates (D064, D066).
  const today = () => isoDate(new Date())
  handle('accounts:list', () => listAccounts(db()))
  handle('accounts:create', (fields) => createAccount(db(), fields))
  handle('accounts:update', ({ confirmed, ...fields }) =>
    askFirst(db(), confirmed, () => updateAccount(db(), fields)),
  )
  handle('accounts:archive', ({ id, archived }) =>
    archiveAccount(db(), id, archived),
  )
  handle('accounts:delete', ({ id }) => deleteAccount(db(), id))
  handle('accounts:check', (check) => checkBalance(db(), check, today()))
  handle('accounts:remove-check', (check) => removeCheck(db(), check))
  handle('categories:list', () => listCategories(db()))
  handle('categories:create', (fields) => createCategory(db(), fields))
  handle('categories:update', (fields) => updateCategory(db(), fields))
  handle('categories:delete', ({ id }) => deleteCategory(db(), id))
  handle('transactions:page', (page) => pageTransactions(db(), page))
  handle('transactions:totals', (filter) => totalTransactions(db(), filter))
  handle('transactions:create', ({ confirmed, ...fields }) =>
    askFirst(db(), confirmed, () => createTransaction(db(), fields)),
  )
  handle('transactions:update', ({ confirmed, ...fields }) =>
    askFirst(db(), confirmed, () => updateTransaction(db(), fields)),
  )
  handle('transactions:set-category', ({ id, categoryId }) =>
    setTransactionCategory(db(), id, categoryId),
  )
  handle('transactions:categorize', (change) => categorize(db(), change))
  handle('transactions:undo-categorize', (undo) => undoCategorize(db(), undo))
  handle('transactions:delete', ({ id, confirmed }) =>
    askFirst(db(), confirmed, () => deleteTransaction(db(), id)),
  )
  handle('rules:list', () => listRules(db()))
  handle('rules:create', (fields) => createRule(db(), fields))
  handle('rules:update', (fields) => updateRule(db(), fields))
  handle('rules:delete', ({ id }) => deleteRule(db(), id))
  handle('rules:move', ({ id, offset }) => moveRule(db(), id, offset))
  handle('rules:reach', (rule) => ruleReach(db(), rule))
  handle('rules:suggest', ({ id }) => suggestRule(db(), id))
  handle('budgets:month', ({ month }) => {
    const budgets = monthBudgets(db(), month)
    return { ...budgets, possible: possibleInBudgets(db(), budgets) }
  })
  handle('budgets:set', (budget) => setBudget(db(), budget))
  handle('settings:get', () => getSettings(db()))
  handle('settings:update', (changes) => {
    const settings = updateSettings(db(), changes)
    onSettings(settings)
    return settings
  })
  handle('reports:month', ({ month, currency }) => ({
    ...reportData(db(), month, currency),
    possible: possibleInReport(db(), month, currency),
  }))
  handle('reports:trend', ({ categoryId, month, currency }) =>
    categoryTrend(db(), categoryId, month, currency),
  )
  handle('transfers:possible', () => possibleTransfers(db()))
  handle('transfers:count', () => countPossibleTransfers(db()))
  handle('transfers:choices', ({ id }) => transferChoices(db(), id))
  handle('transfers:link', ({ id, otherId }) => linkTransfer(db(), id, otherId))
  handle('transfers:unlink', ({ id }) => unlinkTransfer(db(), id))
  handle('transfers:reject', ({ outId, inId }) =>
    rejectTransfer(db(), outId, inId),
  )
  handle('rules:decline', ({ pattern }) => declineSuggestion(db(), pattern))
  handle('schedules:list', () => listSchedules(db()))
  handle('schedules:create', ({ confirmed, ...fields }) =>
    askFirst(db(), confirmed, () => createSchedule(db(), fields, today())),
  )
  handle('schedules:update', ({ confirmed, ...fields }) =>
    askFirst(db(), confirmed, () => updateSchedule(db(), fields, today())),
  )
  handle('schedules:delete', ({ id }) => deleteSchedule(db(), id))
  // Runs as the vault opens, so it says what it changed, and what waits.
  handle('schedules:post', ({ confirmed }) => {
    const { result, broken } = withBroken(db(), () =>
      postSchedules(db(), today(), confirmed),
    )
    return { ...result, checks: latestOfEach(broken) }
  })
}
