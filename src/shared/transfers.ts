// Transfers between the user's own accounts, as the page sees them.

/** Days apart the two sides of a transfer may be dated. */
export const TRANSFER_DAYS = 4

export interface TransferSide {
  id: number
  accountId: number
  date: string
  amountCents: number
  description: string
}

/** Two transactions that may be one transfer, not yet decided. */
export interface PossibleTransfer {
  out: TransferSide
  in: TransferSide
}

/** What figures that count possible transfers say (D079), or null for none. */
export const possibleTransfersText = (n: number): string | null =>
  n === 0
    ? null
    : `${n.toLocaleString('en-AU')} possible ${n === 1 ? 'transfer still counts' : 'transfers still count'} as income and spending.`
