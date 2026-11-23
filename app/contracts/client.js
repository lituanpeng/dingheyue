import { Contract, Interface, isAddress } from 'ethers'
import abi from './abi.json' with { type: 'json' }
import { cachedRead, getReadProvider, invalidateReads } from './rpc.js'
import { appError } from './errors.js'
import { normalizeOrder } from './model.js'
import { isOrderId } from '../utils/format.js'
import { createAssetClient } from './assets.js'
import { erc20Abi } from './erc20.js'

export { erc20Abi } from './erc20.js'
let pactInterface
// Initialize lazily after browser modules finish loading.
export const getPactInterface = () => pactInterface ||= new Interface(abi)
// The homepage counter always reads through the configured HTTP RPC.
export function readCreatedOrderCount(network, { guard = () => {}, ...options } = {}) {
  guard()
  if (!network?.pactLock?.enabled || !isAddress(network.pactLock.address)) throw appError('UNSUPPORTED_NETWORK')
  const contract = new Contract(network.pactLock.address, abi, getReadProvider(network))
  const key = 'pact:' + network.chainId + ':' + network.pactLock.address.toLowerCase() + ':stats'
  return cachedRead(key, async () => (await contract.nextOrderNonce()).toString(), { ...options, guard })
}
export function createPactClient(network, { provider, guard = () => {} } = {}) {
  if (!network?.pactLock?.enabled || !isAddress(network.pactLock.address)) throw appError('UNSUPPORTED_NETWORK')
  if (!provider) throw appError('ACCESS_REQUIRED')
  const contract = new Contract(network.pactLock.address, abi, provider)
  const basePrefix = 'pact:' + network.chainId + ':' + network.pactLock.address.toLowerCase() + ':'
  const prefix = basePrefix + (provider.rpcScope || 'provided') + ':'
  const read = (key, fetcher, options = {}) => cachedRead(prefix + key, fetcher, { ...options, guard })
  const assets = createAssetClient(network, provider, guard, network.pactLock.address)
  async function getOrder(id, { force = false } = {}) {
    if (!isOrderId(id)) throw appError('INVALID_ORDER_ID')
    const order = await read('order:' + id.toLowerCase(), async () => {
      const value = normalizeOrder(await contract.getOrder(id))
      return { ...value, id, chainId: network.chainId, updatedAt: Date.now() }
    }, { force })
    return { ...order, token: await assets.token(order.asset) }
  }
  return {
    kind: 'single', abi, address: network.pactLock.address, network, provider, contract, prefix, guard, ...assets, getOrder,
    invalidate(id) {
      invalidateReads(basePrefix + 'stats')
      assets.invalidateBalance()
      if (id) invalidateReads(prefix + 'order:' + id.toLowerCase())
    },
  }
}
