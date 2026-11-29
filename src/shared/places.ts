// Where the page that replaces one after a password form closes in Settings
// opens: Settings, with the focus on the button that opened the form.
// backed-up is Back Up after a backup was saved.

export const PLACES = [
  'back-up',
  'backed-up',
  'restore',
  'change-password',
  'create-recovery-key',
  'new-recovery-key',
  'remove-recovery-key',
] as const
export type Place = (typeof PLACES)[number]

export const isPlace = (value: unknown): value is Place =>
  (PLACES as readonly unknown[]).includes(value)
