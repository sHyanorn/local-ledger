import { useEffect, useState } from 'react'
import type { RecoveryState } from '../../shared/ipc'

/** How the vault's recovery record stands, or null until the host says. */
export function useRecovery(): RecoveryState | null {
  const [recovery, setRecovery] = useState<RecoveryState | null>(null)
  useEffect(() => {
    void window.ledger.vault.recovery().then(setRecovery)
  }, [])
  return recovery
}

/**
 * A new recovery key from the vault host once `wanted`, asked for when the
 * form opens, so it is shown before the operation that seals it.
 */
export function useIssuedKey(wanted: boolean): string | null {
  const [key, setKey] = useState<string | null>(null)
  useEffect(() => {
    if (wanted) void window.ledger.vault.newRecoveryKey().then(setKey)
  }, [wanted])
  return wanted ? key : null
}
