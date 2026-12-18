import { useState, type FormEvent } from 'react'
import type { ExportFormat } from '../../../shared/export'
import type { Currency } from '../../../shared/money'
import { Dialog } from '../components/Dialog'
import { ErrorText } from '../components/ErrorText'
import { formatMonth } from './format'

/** The month's statement as Excel or PDF, or every transaction as CSV. */
type Choice = ExportFormat | 'csv'

const FORMATS: { value: Choice; label: string }[] = [
  { value: 'xlsx', label: 'Excel' },
  { value: 'pdf', label: 'PDF' },
  { value: 'csv', label: 'All as CSV' },
]

const PROBLEMS = {
  busy: 'Another export is still running.',
  unwritable: 'The file could not be saved there.',
  'unwritable-kept':
    'The file could not be saved there. The file already there was not changed.',
} as const

/**
 * Exports a month's statement, or every transaction of the ledger. Says
 * first that the file is unencrypted; the save dialog comes from the main
 * process.
 */
export function ExportDialog({
  month,
  currency,
  onDone,
}: {
  month: string
  currency: Currency
  /** Called with a notice once a file is saved, or null. */
  onDone: (notice: string | null) => void
}) {
  const [format, setFormat] = useState<Choice>('xlsx')
  const [working, setWorking] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const all = format === 'csv'

  // Once the file is being made it will be saved, so the dialog stays to say so.
  const close = () => {
    if (!working) onDone(null)
  }

  const save = async (event: FormEvent) => {
    event.preventDefault()
    setWorking(true)
    setProblem(null)
    try {
      const result =
        format === 'csv'
          ? await window.ledger.export.all()
          : await window.ledger.export.save(month, currency, format)
      if (result.ok) {
        return onDone(
          all
            ? 'Exported all transactions.'
            : `Exported ${formatMonth(month)}.`,
        )
      }
      if (result.reason === 'cancelled') return setWorking(false)
      setProblem(PROBLEMS[result.reason])
    } catch {
      setProblem(
        all
          ? 'The transactions could not be exported.'
          : 'The statement could not be exported.',
      )
    }
    setWorking(false)
  }

  return (
    <Dialog
      title={all ? 'Export All Transactions' : `Export ${formatMonth(month)}`}
      description={`The exported file is not encrypted. Anyone who has it can read ${all ? 'every transaction in the ledger' : `these ${currency} transactions`}.`}
      onClose={close}
    >
      <form className="form" onSubmit={(event) => void save(event)}>
        <fieldset className="segmented">
          <legend>Format</legend>
          {FORMATS.map((option) => (
            <label key={option.value}>
              <input
                type="radio"
                name="export-format"
                value={option.value}
                checked={format === option.value}
                onChange={() => setFormat(option.value)}
              />
              {option.label}
            </label>
          ))}
        </fieldset>
        <ErrorText message={problem} />
        <div className="actions">
          <button
            type="button"
            className="secondary"
            disabled={working}
            onClick={close}
          >
            Cancel
          </button>
          <button type="submit" disabled={working}>
            {working ? 'Exporting…' : 'Export…'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
