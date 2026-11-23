import { Contract, ZeroAddress, getAddress, isAddress } from 'ethers'
import { cachedRead, invalidateReads } from './rpc.js'
import { appError } from './errors.js'
import { isNativeAsset } from './model.js'
import { readRecord, writeRecord } from './storage.js'
import { erc20Abi } from './erc20.js'

export function createAssetClient(network, provider, guard, contractAddress) {
  const basePrefix = 'asset:' + network.chainId + ':'
  const prefix = basePrefix + (provider.rpcScope || 'provided') + ':'
  const read = (key, fetcher, options = {}) => cachedRead(prefix + key, fetcher, { ...options, guard })
  function nativeAsset() {
    return { address: ZeroAddress, name: network.nativeName || network.nativeSymbol, symbol: network.nativeSymbol, decimals: network.nativeDecimals, icon: network.icon, native: true }
  }
  async function token(address, { force = false } = {}) {
    guard()
    if (isNativeAsset(address)) return nativeAsset()
    if (!isAddress(address) || address.toLowerCase() === contractAddress.toLowerCase()) throw appError('INVALID_TOKEN')
    const normalized = getAddress(address)
    const value = await read('token:' + normalized, async () => {
      const saved = !force && await readRecord(basePrefix + 'token:' + normalized)
      if (saved && Date.now() - saved.updatedAt < 86400000) return saved.value
      guard()
      if (await provider.getCode(normalized) === '0x') throw appError('INVALID_TOKEN')
      const erc20 = new Contract(normalized, erc20Abi, provider)
      const decimals = Number(await erc20.decimals())
      if (!Number.isInteger(decimals) || decimals < 0 || decimals > 80) throw appError('INVALID_TOKEN')
      const [name, symbol] = await Promise.all([erc20.name().catch(() => 'ERC20'), erc20.symbol().catch(() => 'ERC20')])
      const preset = network.tokens.find(item => item.address.toLowerCase() === normalized.toLowerCase())
      const value = { address: normalized, name: String(name).slice(0, 100), symbol: String(symbol).slice(0, 20), decimals, icon: preset?.icon || null, native: false }
      guard(); await writeRecord(basePrefix + 'token:' + normalized, { value, updatedAt: Date.now() })
      return value
    }, { force, ttl: 86400000 })
    // Chain metadata remains cached; artwork always follows deployment config.
    return { ...value, icon: network.tokens.find(item => item.address.toLowerCase() === normalized.toLowerCase())?.icon || null }
  }
  return {
    token, nativeAsset,
    getBalance: (asset, address, options) => read('balance:' + asset + ':' + address, async () => (isNativeAsset(asset) ? await provider.getBalance(address) : await new Contract(asset, erc20Abi, provider).balanceOf(address)).toString(), options),
    invalidateBalance() { invalidateReads(prefix + 'balance:') },
  }
}
