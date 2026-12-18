// Exports. The page asks for a month's statement in a currency and a format,
// or for every transaction as CSV; the main process asks the user where to
// save it, and this builds the file and writes it there. The file is not
// encrypted (SECURITY_DESIGN). A lock or unlock while this runs cancels it,
// and nothing is written.
import type { FileFilter } from 'electron'
import chartCss from '../../shared/charts.css?raw'
import { isoDate } from '../../shared/dates'
import type { ExportFormat } from '../../shared/export'
import type { Results } from '../../shared/ipc'
import type { Handle } from '../dispatch'
import { writeFailure, writeOwnerOnly } from '../owner-only'
import type { MainServices } from '../services'
import { LockedError, signalUntilChange, type Vault } from '../vault/vault'
import { ledgerCsv } from './csv'
import reportCss from './report.css?raw'
import { statementPage } from './report-page'
import { statement, statementSheets } from './statement'
import { workbook } from './xlsx'

const FILTERS: Record<ExportFormat, FileFilter> = {
  xlsx: { name: 'Excel Workbook', extensions: ['xlsx'] },
  pdf: { name: 'PDF', extensions: ['pdf'] },
}
const CSV: FileFilter = { name: 'CSV', extensions: ['csv'] }

type Saved = Results['export:save']
type Build = (signal: AbortSignal) => Uint8Array | Promise<Uint8Array>

export function handleExport(
  vault: Vault,
  main: MainServices,
  handle: Handle,
): void {
  const currentSignal = signalUntilChange(vault)
  let busy = false

  handle('export:save', ({ month, currency, format }) =>
    save(
      `Statement ${month} ${currency}.${format}`,
      FILTERS[format],
      (signal) => {
        const data = statement(vault.database(), month, currency)
        return format === 'xlsx'
          ? workbook(statementSheets(data))
          : main.printPdf(
              statementPage(data),
              `${chartCss}\n${reportCss}`,
              signal,
            )
      },
    ),
  )

  handle('export:all', () =>
    save(`Transactions ${isoDate(new Date())}.csv`, CSV, () =>
      new TextEncoder().encode(ledgerCsv(vault.database())),
    ),
  )

  /** One export at a time; a locked vault fails before any dialog opens. */
  async function save(
    name: string,
    filter: FileFilter,
    build: Build,
  ): Promise<Saved> {
    vault.database()
    if (busy) return { ok: false, reason: 'busy' }
    busy = true
    try {
      return await write(name, filter, build, currentSignal())
    } finally {
      busy = false
    }
  }

  async function write(
    name: string,
    filter: FileFilter,
    build: Build,
    signal: AbortSignal,
  ): Promise<Saved> {
    const path = await main.savePath(name, filter)
    if (path === null) return { ok: false, reason: 'cancelled' }
    if (signal.aborted) throw new LockedError()
    let bytes: Uint8Array
    try {
      bytes = await build(signal)
    } catch (error) {
      if (signal.aborted) throw new LockedError()
      throw error
    }
    try {
      if (signal.aborted) throw new LockedError()
      await writeOwnerOnly(path, bytes)
      return { ok: true }
    } catch (error) {
      if (error instanceof LockedError) throw error
      return { ok: false, reason: writeFailure(path) }
    } finally {
      bytes.fill(0)
    }
  }
}
