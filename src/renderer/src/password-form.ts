import { useEffect } from 'react'
import { flushSync } from 'react-dom'
import { useLedger } from './ledger/store'

// The longest text a password field on this page has held since the last
// flush: a field emptied by hand has still sent what it held.
let longest = 0
document.addEventListener(
  'input',
  ({ target }) => {
    if (target instanceof HTMLInputElement && target.type === 'password') {
      longest = Math.max(longest, target.value.length)
    }
  },
  true,
)

/** Two frames: the page has drawn, and sent its text input state, since. */
const frames = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  )

/**
 * Empties a form's password fields and overwrites the copies of their text
 * kept outside the page. Chromium's main process and, on Windows, the text
 * input framework keep the text of the focused field; they take the next
 * text a focused password field shows, so the first field shows a filler as
 * long as anything typed, then nothing. They take it only while the window
 * is active. `set` puts its text in the first field and empties the others.
 * Run it before a form sends its passwords or closes, with the fields
 * enabled; copies held for the page itself go only when the page is
 * replaced.
 */
async function flush(
  field: HTMLInputElement | null,
  set: (text: string) => void,
): Promise<void> {
  flushSync(() => set(''))
  if (!field || longest === 0) return
  const filler = 'x'.repeat(longest)
  longest = 0
  field.focus()
  await frames()
  // Shown for two frames; the dots would flicker.
  field.style.color = 'transparent'
  flushSync(() => set(filler))
  await frames()
  flushSync(() => set(''))
  field.style.color = ''
  await frames()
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
