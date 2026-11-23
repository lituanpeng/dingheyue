import { Contract, Interface, isAddress } from 'ethers'
import abi from './abi.json' with { type: 'json' }
import { cachedRead, getReadProvider, invalidateReads } from '../rpc.js'
import { createAssetClient } from '../assets.js'
import { appError } from '../errors.js'
import { normalize, positiveInteger } from './model.js'

let batchInterface
// Initialize lazily after browser modules finish loading.
export const getBatchInterface = () => batchInterface ||= new Interface(abi)
export function createBatchClient(network, { provider, guard = () => {} } = {}) {
  const deployment = network?.pactLockBatch
  if (!deployment?.enabled || !isAddress(deployment.address)) throw appError('UNSUPPORTED_NETWORK')
  if (!provider) throw appError('ACCESS_REQUIRED')
  const contract = new Contract(deployment.address, abi, provider)
  const basePrefix = `batch:${network.chainId}:${deployment.address.toLowerCase()}:`
  const prefix = basePrefix + (provider.rpcScope || 'provided') + ':'
  const assets = createAssetClient(network, provider, guard, deployment.address)
  const read = (key, fetcher, options = {}) => cachedRead(prefix + key, fetcher, { ...options, guard })
  async function getListing(id, options = {}) {
    id = positiveInteger(id)
    const listing = await read('listing:' + id, async () => {
      const value = normalize(await contract.getListing(id))
      return { ...value, id, entityKind: 'listing', chainId: network.chainId, contractAddress: deployment.address, updatedAt: Date.now() }
    }, options)
    const claimable = options.includeClaimable === false ? '0' : await read('claimable:' + id, async () => (await contract.getBatchClaimable(id, listing.payee)).toString(), options)
    return { ...listing, claimable, token: await assets.token(listing.asset) }
  }
  async function getPurchase(id, options = {}) {
    id = positiveInteger(id)
    const purchase = await read('purchase:' + id, async () => {
      const result = await contract.getPurchase(id)
      return { ...normalize(result.purchase), listing: normalize(result.listing), id, entityKind: 'purchase', chainId: network.chainId, contractAddress: deployment.address, updatedAt: Date.now() }
    }, options)
    return { ...purchase, asset: purchase.listing.asset, token: await assets.token(purchase.listing.asset) }
  }
  return {
    kind: 'batch', abi, address: deployment.address, deployment, network, provider, contract, prefix, guard, ...assets,
    getListing, getPurchase,
    getRecord: (kind, id, options) => kind === 'purchase' ? getPurchase(id, options) : getListing(id, options),
    invalidate() { invalidateReads(basePrefix); assets.invalidateBalance() },
  }
}
export async function readBatchCounts(network, options = {}) {
  const client = createBatchClient(network, { provider: getReadProvider(network) })
  return cachedRead(`batch:${network.chainId}:${client.address.toLowerCase()}:stats`, async () => {
    const [listings, purchases] = await Promise.all([client.contract.listingCount(), client.contract.purchaseCount()])
    return { listings: listings.toString(), purchases: purchases.toString() }
  }, options)
}

export async function readBatchListingCount(network, options = {}) {
  const client = createBatchClient(network, { provider: getReadProvider(network) })
  return cachedRead(`batch:${network.chainId}:${client.address.toLowerCase()}:listing-count`, async () => (await client.contract.listingCount()).toString(), options)
}
export async function readBatchPurchaseCount(network, options = {}) {
  const client = createBatchClient(network, { provider: getReadProvider(network) })
  return cachedRead(`batch:${network.chainId}:${client.address.toLowerCase()}:purchase-count`, async () => (await client.contract.purchaseCount()).toString(), options)
}
