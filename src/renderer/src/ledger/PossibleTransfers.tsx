import { possibleTransfersText } from '../../../shared/transfers'
import { useLedger } from './store'

/** Says how many possible transfers the figures above count, and leads to them (D079). */
export function PossibleTransfers({ count }: { count: number }) {
  const show = useLedger((store) => store.show)
  const text = possibleTransfersText(count)
  if (!text) return null
  return (
    <div className="section-heading">
      <p>{text}</p>
      <button
        type="button"
        className="secondary"
        onClick={() => show({ name: 'transfers' })}
      >
        Review
      </button>
    </div>
  )
}
