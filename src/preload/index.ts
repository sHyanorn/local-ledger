import { contextBridge, ipcRenderer } from 'electron'
import { isCommand } from '../shared/commands'
import type { LedgerApi } from '../shared/api'
import type {
  Channel,
  Payload,
  PortAnswer,
  PortCall,
  Results,
} from '../shared/ipc'

declare const __APP_VERSION__: string

/** The DOM MessagePort that comes with the event, as this file uses it. */
interface VaultPort {
  onmessage: ((event: { data: PortAnswer }) => void) | null
  postMessage(call: PortCall): void
}

// The vault host answers over a port the main process hands this preload;
// the port stays here, out of the page's reach. Calls made before it comes
// wait for it.
const port = new Promise<VaultPort>((resolve) => {
  ipcRenderer.once('vault:port', ({ ports }) =>
    resolve(ports[0] as unknown as VaultPort),
  )
})
ipcRenderer.send('vault:port')
const calls = new Map<
  number,
  { resolve: (result: unknown) => void; reject: (error: Error) => void }
>()
let nextCall = 0
void port.then((vault) => {
  vault.onmessage = ({ data }) => {
    const call = calls.get(data.id)
    if (!call) return
    calls.delete(data.id)
    if (data.ok) call.resolve(data.result)
    else call.reject(new Error(data.code))
  }
})

const invoke = async <C extends Channel>(
  channel: C,
  payload: Payload<C>,
): Promise<Results[C]> => {
  const vault = await port
  return new Promise((resolve, reject) => {
    const id = nextCall++
    calls.set(id, { resolve: resolve as (result: unknown) => void, reject })
    vault.postMessage({ id, channel, payload })
  })
}

// contextBridge hands the page a frozen copy of this object.
const api: LedgerApi = {
  version: __APP_VERSION__,
  platform: process.platform,
  commands: {
    on: (listener) => {
      // Only the names of known commands reach the page, never the event.
      const forward = (_event: unknown, name: unknown) => {
        if (isCommand(name)) listener(name)
      }
      ipcRenderer.on('command', forward)
      return () => {
        ipcRenderer.off('command', forward)
      }
    },
  },
  vault: {
    status: () => invoke('vault:status', undefined),
    create: (password, recoveryKey) =>
      invoke('vault:create', { password, recoveryKey }),
    unlock: (password) => invoke('vault:unlock', { password }),
    lock: () => ipcRenderer.invoke('vault:lock'),
    changePassword: (current, next, recoveryKey) =>
      invoke('vault:change-password', { current, next, recoveryKey }),
    takeNotice: () => invoke('vault:take-notice', undefined),
    newRecoveryKey: () => invoke('vault:new-recovery-key', undefined),
    recovery: () => invoke('vault:recovery', undefined),
    checkRecoveryKey: (recoveryKey) =>
      invoke('vault:check-recovery-key', { recoveryKey }),
    recover: (recoveryKey, password) =>
      invoke('vault:recover', { recoveryKey, password }),
    setRecoveryKey: (password, recoveryKey) =>
      invoke('vault:set-recovery-key', { password, recoveryKey }),
  },
  page: {
    replace: (place) => ipcRenderer.invoke('page:replace', place),
  },
  accounts: {
    list: () => invoke('accounts:list', undefined),
    create: (fields) => invoke('accounts:create', fields),
    update: (fields, confirmed) =>
      invoke('accounts:update', { ...fields, confirmed }),
    archive: (id, archived) => invoke('accounts:archive', { id, archived }),
    delete: (id) => invoke('accounts:delete', { id }),
    check: (id, date, bankCents) =>
      invoke('accounts:check', { id, date, bankCents }),
    removeCheck: (id, date) => invoke('accounts:remove-check', { id, date }),
  },
  categories: {
    list: () => invoke('categories:list', undefined),
    create: (fields) => invoke('categories:create', fields),
    update: (fields) => invoke('categories:update', fields),
    delete: (id) => invoke('categories:delete', { id }),
  },
  transactions: {
    page: (filter, limit, after) =>
      invoke('transactions:page', {
        filter,
        limit,
        ...(after ? { after } : {}),
      }),
    totals: (filter) => invoke('transactions:totals', filter),
    create: (fields, confirmed) =>
      invoke('transactions:create', { ...fields, confirmed }),
    update: (fields, confirmed) =>
      invoke('transactions:update', { ...fields, confirmed }),
    setCategory: (id, categoryId) =>
      invoke('transactions:set-category', { id, categoryId }),
    categorize: (selection, categoryId) =>
      invoke('transactions:categorize', { selection, categoryId }),
    undoCategorize: (change) =>
      invoke('transactions:undo-categorize', { change }),
    delete: (id, confirmed) => invoke('transactions:delete', { id, confirmed }),
  },
  imports: {
    open: () => invoke('import:open', undefined),
    drop: (name, bytes) => invoke('import:drop', { name, bytes }),
    preview: (request) => invoke('import:preview', request),
    commit: (request, selected, openings, confirmed) =>
      invoke('import:commit', { ...request, selected, openings, confirmed }),
    discard: (id) => invoke('import:discard', { id }),
    batches: () => invoke('import:batches', undefined),
    undo: (batchId, confirmed) =>
      invoke('import:undo', { id: batchId, confirmed }),
  },
  rules: {
    list: () => invoke('rules:list', undefined),
    create: (fields) => invoke('rules:create', fields),
    update: (fields) => invoke('rules:update', fields),
    delete: (id) => invoke('rules:delete', { id }),
    move: (id, offset) => invoke('rules:move', { id, offset }),
    reach: (rule) => invoke('rules:reach', rule),
    suggest: (transactionId) => invoke('rules:suggest', { id: transactionId }),
    decline: (pattern) => invoke('rules:decline', { pattern }),
  },
  budgets: {
    month: (month) => invoke('budgets:month', { month }),
    set: (categoryId, month, amountCents) =>
      invoke('budgets:set', { categoryId, month, amountCents }),
  },
  reports: {
    month: (month, currency) => invoke('reports:month', { month, currency }),
    trend: (categoryId, month, currency) =>
      invoke('reports:trend', { categoryId, month, currency }),
  },
  backup: {
    save: (password) => invoke('backup:save', { password }),
    auto: () => invoke('backup:auto', undefined),
    chooseFolder: () => invoke('backup:auto-choose', undefined),
    turnOff: () => invoke('backup:auto-off', undefined),
  },
  restore: {
    open: () => invoke('restore:open', undefined),
    check: (password) => invoke('restore:check', { password }),
    commit: (currentPassword, recoveryKey) =>
      invoke('restore:commit', { currentPassword, recoveryKey }),
    discard: () => invoke('restore:discard', undefined),
  },
  settings: {
    get: () => invoke('settings:get', undefined),
    update: (changes) => invoke('settings:update', changes),
  },
  export: {
    save: (month, currency, format) =>
      invoke('export:save', { month, currency, format }),
    all: () => invoke('export:all', undefined),
  },
  transfers: {
    possible: () => invoke('transfers:possible', undefined),
    count: () => invoke('transfers:count', undefined),
    choices: (transactionId) =>
      invoke('transfers:choices', { id: transactionId }),
    link: (transactionId, otherId) =>
      invoke('transfers:link', { id: transactionId, otherId }),
    unlink: (transactionId) =>
      invoke('transfers:unlink', { id: transactionId }),
    reject: (outId, inId) => invoke('transfers:reject', { outId, inId }),
  },
  schedules: {
    list: () => invoke('schedules:list', undefined),
    create: (fields, confirmed) =>
      invoke('schedules:create', { ...fields, confirmed }),
    update: (fields, confirmed) =>
      invoke('schedules:update', { ...fields, confirmed }),
    delete: (id) => invoke('schedules:delete', { id }),
    post: (confirmed) => invoke('schedules:post', { confirmed }),
  },
}

contextBridge.exposeInMainWorld('ledger', api)
