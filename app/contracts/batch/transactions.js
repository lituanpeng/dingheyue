import { ZeroAddress, isAddress } from 'ethers'
import { appError } from '../errors.js'
import { sameAddress } from '../../utils/format.js'
import { batchActions, listingActions, listingAmounts } from './validation.js'

export async function reviewBatch(client, request, identity) {
  identity.assert()
  const { method, args = [] } = request
  let asset, funding = 0n, order, claimAmount = null
  if (method === 'createListing') {
    const [address, quantity, payment, payer, payee] = args
    listingAmounts(quantity, payment, payer, payee)
    asset = address; funding = BigInt(quantity) * BigInt(payee)
  } else {
    order = await client.getRecord(['claim', 'confirmReceipt'].includes(method) ? 'purchase' : 'listing', args[0], { force: true, includeClaimable: method === 'claimBatch' })
    if (!batchActions(order, identity.address).includes(method)) throw appError('SESSION_CHANGED')
    asset = order.asset
    if (method === 'buy') funding = listingActions(order, args[1]).funding
    if (method === 'claim') claimAmount = BigInt(order.quantity) * BigInt(order.listing.payerDeposit)
    if (method === 'claimBatch') claimAmount = BigInt(order.claimable)
    if (method === 'claimListingRefund') claimAmount = BigInt(order.refundClaimable)
    if (method.startsWith('claim') && (!isAddress(args[1]) || sameAddress(args[1], ZeroAddress) || sameAddress(args[1], client.address))) throw appError('INVALID_ADDRESS')
  }
  identity.assert()
  return { method, args, asset, funding, order, claimAmount }
}
