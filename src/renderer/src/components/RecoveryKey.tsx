/** The key, shown once; the form's button waits for the box. */
export function RecoveryKey({
  value,
  saved,
  onSaved,
  disabled = false,
}: {
  value: string | null
  saved: boolean
  onSaved: (saved: boolean) => void
  disabled?: boolean
}) {
  return (
    <fieldset className="recovery-key" disabled={disabled || !value}>
      <legend>Recovery Key</legend>
      <p className="key">{value}</p>
      <p className="muted">
        Anyone with this key and your vault files can open your ledger. Keep it
        somewhere other than this computer. It is shown only once.
      </p>
      <label className="check">
        <input
          type="checkbox"
          checked={saved}
          onChange={(event) => onSaved(event.target.checked)}
        />
        I have saved this key
      </label>
    </fieldset>
  )
}
