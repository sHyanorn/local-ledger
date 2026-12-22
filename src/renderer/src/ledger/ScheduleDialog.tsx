import { useState } from 'react'
import { Confirm, Dialog } from '../components/Dialog'
import { ErrorText } from '../components/ErrorText'
import { isIsoDate, isoDate } from '../../../shared/dates'
import { DESCRIPTION_MAX, NOTES_MAX } from '../../../shared/ledger'
import { centsToDecimal, parseAmount } from '../../../shared/money'
import {
  EVERY_MAX,
  SCHEDULE_UNITS,
  TIMES_MAX,
  type Posted,
  type Schedule,
  type ScheduleUnit,
} from '../../../shared/schedules'
import { CategoryOptions } from './CategoryOptions'
import { CheckedQuestion, type Question } from './CheckedQuestion'
import { dueText, fallsShort } from './scheduling'
import { useLedger } from './store'

type Ends = 'never' | 'on' | 'after'

/** A whole number from 1 to `max` as typed, or null. */
function wholeNumber(text: string, max: number): number | null {
  const value = /^\d+$/.test(text.trim()) ? Number(text) : 0
  return value >= 1 && value <= max ? value : null
}

/**
 * Adds a schedule, or with `schedule`, edits or deletes it. Saving adds the
 * transactions due by today that the account does not already have (D064);
 * `onSaved` hears what it did.
 */
export function ScheduleDialog({
  schedule,
  onSaved,
  onClose,
}: {
  schedule?: Schedule
  onSaved: (posted?: Posted) => void
  onClose: () => void
}) {
  const accounts = useLedger((store) => store.accounts)
  // An archived account takes no new schedules; those it has keep it.
  const options = accounts.filter(
    (option) => !option.archived || option.id === schedule?.accountId,
  )
  const [account, setAccount] = useState(
    schedule?.accountId ?? options[0]?.id ?? 0,
  )
  const [description, setDescription] = useState(schedule?.description ?? '')
  const [moneyIn, setMoneyIn] = useState((schedule?.amountCents ?? -1) > 0)
  const [amount, setAmount] = useState(
    schedule ? centsToDecimal(Math.abs(schedule.amountCents)) : '',
  )
  const [categoryId, setCategoryId] = useState(schedule?.categoryId ?? null)
  const [notes, setNotes] = useState(schedule?.notes ?? '')
  const [every, setEvery] = useState(String(schedule?.every ?? 1))
  const [unit, setUnit] = useState<ScheduleUnit>(schedule?.unit ?? 'month')
  // The day the dialog opened, by the local calendar.
  const [today] = useState(() => isoDate(new Date()))
  const [firstDate, setFirstDate] = useState(schedule?.firstDate ?? today)
  const [ends, setEnds] = useState<Ends>(
    schedule?.endDate ? 'on' : schedule?.times ? 'after' : 'never',
  )
  const [endDate, setEndDate] = useState(schedule?.endDate ?? '')
  const [times, setTimes] = useState(String(schedule?.times ?? ''))
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [question, setQuestion] = useState<Question | null>(null)

  const everyValue = wholeNumber(every, EVERY_MAX)
  const timesValue = wholeNumber(times, TIMES_MAX)
  const archived = accounts.find((option) => option.id === account)?.archived
  // What saving would do, once the fields that decide it read.
  const status =
    everyValue !== null && isIsoDate(firstDate)
      ? [
          fallsShort({ unit, firstDate }) &&
            'In shorter months it falls on the last day.',
          !archived &&
            dueText(
              {
                unit,
                every: everyValue,
                firstDate,
                endDate: ends === 'on' && isIsoDate(endDate) ? endDate : null,
                times: ends === 'after' ? timesValue : null,
              },
              schedule?.lastDate ?? null,
              today,
            ),
        ]
          .filter(Boolean)
          .join(' ')
      : ''

  const action = schedule ? 'Save' : 'Add Schedule'
  const save = async (confirmed = false) => {
    const cents = parseAmount(amount)
    if (!description.trim()) return setProblem('Enter a description.')
    if (!isIsoDate(firstDate)) {
      return setProblem('Enter a date from 1900 to 2999.')
    }
    // The direction carries the sign.
    if (cents === null || cents < 0) {
      return setProblem('Enter the amount without a sign, such as 12.50.')
    }
    if (cents === 0) return setProblem('Enter an amount above zero.')
    if (everyValue === null) {
      return setProblem(`Enter how often it repeats, from 1 to ${EVERY_MAX}.`)
    }
    if (ends === 'on' && !isIsoDate(endDate)) {
      return setProblem('Enter a date from 1900 to 2999.')
    }
    if (ends === 'on' && endDate < firstDate) {
      return setProblem('The end date is before the first date.')
    }
    if (ends === 'after' && timesValue === null) {
      return setProblem(`Enter how many times, from 1 to ${TIMES_MAX}.`)
    }
    setBusy(true)
    try {
      const fields = {
        accountId: account,
        description,
        amountCents: moneyIn ? cents : -cents,
        categoryId,
        notes,
        unit,
        every: everyValue,
        firstDate,
        endDate: ends === 'on' ? endDate : null,
        times: ends === 'after' ? timesValue : null,
      }
      const result = schedule
        ? await window.ledger.schedules.update(
            { id: schedule.id, ...fields },
            confirmed,
          )
        : await window.ledger.schedules.create(fields, confirmed)
      if (!result.ok) {
        if (result.reason === 'checked') {
          const { checks } = result
          return setQuestion({ checks, action, confirm: () => void save(true) })
        }
        return setProblem('The account or category no longer exists.')
      }
      onSaved(result)
      onClose()
    } catch {
      setProblem('The schedule could not be saved.')
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    if (!schedule) return
    try {
      await window.ledger.schedules.delete(schedule.id)
      onSaved()
      onClose()
    } catch {
      setDeleting(false)
      setProblem('The schedule could not be deleted.')
    }
  }

  if (deleting && schedule) {
    return (
      <Confirm
        title="Delete schedule?"
        message={`“${schedule.description}” will be deleted. The transactions it added stay in the ledger.`}
        action="Delete"
        onConfirm={() => void remove()}
        onCancel={() => setDeleting(false)}
      />
    )
  }

  if (question) {
    return <CheckedQuestion {...question} onClose={() => setQuestion(null)} />
  }

  return (
    <Dialog
      title={schedule ? 'Edit Schedule' : 'New Schedule'}
      onClose={onClose}
    >
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
        noValidate
      >
        <label>
          Description
          <input
            value={description}
            maxLength={DESCRIPTION_MAX}
            onChange={(event) => setDescription(event.target.value)}
            autoFocus
          />
        </label>
        <div className="row">
          <label>
            First date
            <input
              type="date"
              min="1900-01-01"
              max="2999-12-31"
              value={firstDate}
              onChange={(event) => setFirstDate(event.target.value)}
            />
          </label>
          <label>
            Account
            <select
              value={account}
              onChange={(event) => setAccount(Number(event.target.value))}
            >
              {options.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="row">
          <fieldset className="segmented">
            <legend>Direction</legend>
            <label>
              <input
                type="radio"
                name="direction"
                checked={!moneyIn}
                onChange={() => setMoneyIn(false)}
              />
              Money out
            </label>
            <label>
              <input
                type="radio"
                name="direction"
                checked={moneyIn}
                onChange={() => setMoneyIn(true)}
              />
              Money in
            </label>
          </fieldset>
          <label>
            Amount
            <input
              inputMode="decimal"
              placeholder="0.00"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
            />
          </label>
        </div>
        <label>
          Category
          <select
            value={categoryId ?? ''}
            onChange={(event) =>
              setCategoryId(
                event.target.value === '' ? null : Number(event.target.value),
              )
            }
          >
            <option value="">Uncategorized</option>
            <CategoryOptions />
          </select>
        </label>
        <fieldset className="schedule-fields">
          <legend>Repeats</legend>
          <label>
            Every
            <input
              type="number"
              min={1}
              max={EVERY_MAX}
              value={every}
              onChange={(event) => setEvery(event.target.value)}
            />
          </label>
          <label>
            Unit
            <select
              value={unit}
              onChange={(event) => setUnit(event.target.value as ScheduleUnit)}
            >
              {SCHEDULE_UNITS.map((option) => (
                <option key={option} value={option}>
                  {everyValue === 1 ? option : `${option}s`}
                </option>
              ))}
            </select>
          </label>
        </fieldset>
        <fieldset className="schedule-fields schedule-ends">
          <legend>Ends</legend>
          <label className="choice">
            <input
              type="radio"
              name="ends"
              checked={ends === 'never'}
              onChange={() => setEnds('never')}
            />
            Never
          </label>
          <label className="choice">
            <input
              type="radio"
              name="ends"
              checked={ends === 'on'}
              onChange={() => setEnds('on')}
            />
            On
          </label>
          <input
            type="date"
            aria-label="End date"
            min="1900-01-01"
            max="2999-12-31"
            value={endDate}
            disabled={ends !== 'on'}
            onChange={(event) => setEndDate(event.target.value)}
          />
          <label className="choice">
            <input
              type="radio"
              name="ends"
              checked={ends === 'after'}
              onChange={() => setEnds('after')}
            />
            After
          </label>
          <input
            type="number"
            aria-label="Times"
            min={1}
            max={TIMES_MAX}
            value={times}
            disabled={ends !== 'after'}
            onChange={(event) => setTimes(event.target.value)}
          />
        </fieldset>
        <p role="status" className="muted schedule-status">
          {status}
        </p>
        <label>
          Notes
          <textarea
            rows={2}
            value={notes}
            maxLength={NOTES_MAX}
            onChange={(event) => setNotes(event.target.value)}
          />
        </label>
        <ErrorText message={problem} />
        <div className="actions">
          {schedule && (
            <button
              type="button"
              className="secondary destructive"
              onClick={() => setDeleting(true)}
            >
              Delete…
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" disabled={busy}>
            {action}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
