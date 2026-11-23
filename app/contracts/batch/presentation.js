// Display calculations use the loaded snapshot and never start RPC requests.
export function purchaseFunding(record) {
  if (!record?.listing) return null
  const q = BigInt(record.quantity), listing = record.listing
  const payment = q * BigInt(listing.paymentAmount), buyer = q * BigInt(listing.payerDeposit), seller = q * BigInt(listing.payeeDeposit)
  return { payment, buyer, seller, total: payment + buyer + seller, sellerPayout: payment + seller }
}
export function inventoryPercentage(listing) {
  if (!listing || BigInt(listing.quantity) === 0n) return 0
  return Number(BigInt(listing.remainingQuantity) * 10000n / BigInt(listing.quantity)) / 100
}
