// Where a page opens that replaces one whose password form closed without
// a change to the vault. In Settings, the focus goes to the button that
// opened the form; backed-up is Back Up after a backup was saved. damaged
// is the page of a vault an unlock found damaged, which its files alone
// may not show.

const SETTINGS = [
  'back-up',
  'backed-up',
  'restore',
  'change-password',
  'create-recovery-key',
  'new-recovery-key',
  'remove-recovery-key',
] as const
export const PLACES = [...SETTINGS, 'damaged'] as const
export type Place = (typeof PLACES)[number]
export type SettingsPlace = (typeof SETTINGS)[number]

export const isPlace = (value: unknown): value is Place =>
  (PLACES as readonly unknown[]).includes(value)

export const inSettings = (place: Place | null): place is SettingsPlace =>
  (SETTINGS as readonly unknown[]).includes(place)
