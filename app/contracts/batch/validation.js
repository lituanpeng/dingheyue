export { batchActions } from './model.js'
export { purchaseAmounts as listingActions } from './model.js'
import { listingAmounts as calculateListing } from './model.js'

export function listingAmounts(quantity, payment, payer, payee) {
  return calculateListing(quantity, payment, payer, payee).sellerFunding
}
