import { MaxUint256 } from 'ethers'
import { appError } from '../errors.js'
import { sameAddress } from '../../utils/format.js'

export function positiveInteger(value) {
  if (!/^\d+$/.test(String(value))) throw appError('InvalidQuantity')
  const number = BigInt(value)
  if (number <= 0n || number > MaxUint256) throw appError('InvalidQuantity')
  return number.toString()
}
export const normalize = value => Object.fromEntries(Object.entries(value.toObject()).map(([key, item]) => [key, typeof item === 'bigint' ? item.toString() : item]))
export function listingAmounts(quantity, payment, payerDeposit, payeeDeposit) {
  const q = BigInt(positiveInteger(quantity)), price = BigInt(payment), buyer = BigInt(payerDeposit), seller = BigInt(payeeDeposit)
  if (price < 0n || buyer <= 0n || seller <= 0n) throw appError('InvalidDeposits')
  if (price + buyer + seller > MaxUint256 || q * seller > MaxUint256) throw appError('FundingOverflow')
  return { quantity: q, sellerFunding: q * seller, buyerPerUnit: price + buyer, sellerPerUnit: price + seller }
}
export function purchaseAmounts(listing, quantity) {
  const q = BigInt(positiveInteger(quantity)), price = BigInt(listing.paymentAmount), buyer = BigInt(listing.payerDeposit), seller = BigInt(listing.payeeDeposit)
  if (listing.closed) throw appError('ListingClosed')
  if (q > BigInt(listing.remainingQuantity)) throw appError('InsufficientStock')
  if (q * (price + buyer + seller) > MaxUint256) throw appError('FundingOverflow')
  return { funding: q * (price + buyer), payerAmount: q * buyer, payeeAmount: q * (price + seller), total: q * (price + buyer + seller) }
}
export const purchaseClaimable = purchase => purchase.settled && !purchase.payerClaimed ? BigInt(purchase.quantity) * BigInt(purchase.listing.payerDeposit) : 0n
export const listingState = listing => listing.closed ? 'batch.closed' : BigInt(listing.remainingQuantity) === 0n ? 'batch.soldOut' : 'batch.selling'
export const purchaseState = purchase => purchase.payerClaimed ? 'batch.claimed' : purchase.settled ? 'batch.settled' : 'batch.awaitingReceipt'
export function batchActions(record, address) {
  if (!record || !address) return []
  if (record.entityKind === 'listing') {
    if (!sameAddress(record.payee, address)) return !record.closed && BigInt(record.remainingQuantity) > 0n ? ['buy'] : []
    return [...(!record.closed ? ['closeListing'] : []), ...(BigInt(record.claimable || '0') > 0n ? ['claimBatch'] : []), ...(BigInt(record.refundClaimable) > 0n ? ['claimListingRefund'] : [])]
  }
  return sameAddress(record.payer, address) ? !record.settled ? ['confirmReceipt'] : !record.payerClaimed ? ['claim'] : [] : []
}
export const batchPath = (chainId, kind, id) => `/batch/${chainId}/${kind === 'purchase' ? 'purchases' : 'listings'}/${positiveInteger(id)}`
