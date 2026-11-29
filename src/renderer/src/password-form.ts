import { useEffect } from 'react'
import { flushSync } from 'react-dom'
import { useLedger } from './ledger/store'

// Each password field typed into since its form's last flush, with the
// longest text it has held: a field emptied by hand has still sent what it
// held. A flush's own fillers are not typing.
const typed = new Map<HTMLInputElement, number>()
document.addEventListener(
  'input',
  (event) => {
    const { target } = event
    if (
      event.isTrusted &&
      target instanceof HTMLInputElement &&
      target.type === 'password'
    ) {
      typed.set(target, Math.max(typed.get(target) ?? 0, target.value.length))
    }
  },
  true,
)

let flushing = false
// A second Escape would close the dialog under the flush: one without user
// activation between them cannot be cancelled.
document.addEventListener(
  'keydown',
  (event) => {
    if (flushing && event.key === 'Escape') event.preventDefault()
  },
  true,
)

/** Two frames: the page has drawn, and sent its text input state, since. */
const frames = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  )

/** Gives a field text as typing does, so the form's state holds it too. */
function show(input: HTMLInputElement, text: string): void {
  Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    'value',
  )!.set!.call(input, text)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

/**
 * Empties a form's password fields and overwrites the copies of their text
 * kept outside the page. Chromium in the main process keeps, for each
 * field, the last text it showed while focused, written over in place; on
 * Windows the system's text input keeps the focused field's text too. Each
 * takes the next text a focused field shows. So each field typed into
 * shows a filler as long as anything typed into the form, focused, then
 * the first field shows it again, then nothing. Windows takes text only
 * while the window is active. `set` puts its text in the first field and
 * empties the others. Run it before a form sends its passwords or closes,
 * with the fields enabled; copies held for the page itself go only when the
 * page is replaced. Resolves false, at once, while another flush runs: the
 * action that asked is dropped.
 */
async function flush(
  field: HTMLInputElement | null,
  set: (text: string) => void,
): Promise<boolean> {
  if (flushing) return false
  const fields = [...typed.keys()].filter((input) => input.form === field?.form)
  const longest = Math.max(0, ...fields.map((input) => typed.get(input)!))
  for (const input of fields) typed.delete(input)
  if (!field || longest === 0) {
    flushSync(() => set(''))
    return true
  }
  flushing = true
  const filler = 'x'.repeat(longest)
  try {
    for (const input of fields) {
      // Shown for two frames; the dots would flicker.
      input.style.color = 'transparent'
      show(input, filler)
      input.focus()
      await frames()
    }
    flushSync(() => set(''))
    field.focus()
    await frames()
    field.style.color = 'transparent'
    flushSync(() => set(filler))
    await frames()
    flushSync(() => set(''))
    for (const input of [...fields, field]) input.style.color = ''
    await frames()
  } finally {
    flushing = false
  }
  return true
}

/**
 * For a form that takes passwords: returns flush, and while the form is
 * open the ledger does not change view, so the form only closes through
 * its own buttons.
 */
export function usePasswordForm(): typeof flush {
  useEffect(() => {
    useLedger.setState({ passwordForm: true })
    return () => useLedger.setState({ passwordForm: false })
  }, [])
  return flush
}
