export function isUnknownWalletChain(error) {
  const queue = [error]
  const seen = new Set()
  let unknown = false
  while (queue.length && seen.size < 24) {
    const current = queue.shift()
    if (!current) continue
    if (typeof current === 'string') {
      try {
        queue.push(JSON.parse(current))
      } catch {
        if (/unrecognized chain id|unknown chain|chain(?: id)? .*not found|chain .*unsupported/i.test(current)) unknown = true
      }
      continue
    }
    if (typeof current !== 'object' || seen.has(current)) continue
    seen.add(current)
    if (Number(current.code) === 4001 || current.code === 'ACTION_REJECTED') return false
    if (Number(current.code) === 4902) unknown = true
    if (typeof current.message === 'string' && /unrecognized chain id|unknown chain|chain(?: id)? .*not found|chain .*unsupported/i.test(current.message)) unknown = true
    queue.push(current.cause, current.data, current.originalError, current.error, current.stack)
  }
  return unknown
}

export async function switchWalletNetwork(provider, network, assertCurrentWallet = () => {}) {
  const target = Number(network.id)
  const rpcUrls = [...(network.rpcUrls.chainDefault?.http || network.rpcUrls.default.http)].map(String)
  const nativeCurrency = {
    name: String(network.nativeCurrency.name),
    symbol: String(network.nativeCurrency.symbol),
    decimals: Number(network.nativeCurrency.decimals),
  }
  const blockExplorerUrls = [String(network.blockExplorers.default.url)]
  const request = {
    method: 'wallet_switchEthereumChain',
    params: [{ chainId: `0x${target.toString(16)}` }],
  }
  const readChainId = async () => {
    const chainId = Number(await provider.request({ method: 'eth_chainId' }))
    assertCurrentWallet()
    return chainId
  }
  assertCurrentWallet()
  if (await readChainId() === target) return
  assertCurrentWallet()
  try {
    // Known chains keep the RPC configuration already stored in the wallet.
    await provider.request(request)
  } catch (error) {
    if (!isUnknownWalletChain(error)) throw error
    assertCurrentWallet()
    await provider.request({
      method: 'wallet_addEthereumChain',
      params: [{
        chainId: request.params[0].chainId,
        chainName: String(network.name),
        nativeCurrency,
        rpcUrls,
        blockExplorerUrls,
      }],
    })
    assertCurrentWallet()
    // Adding a network does not necessarily activate it.
    if (await readChainId() !== target) {
      assertCurrentWallet()
      await provider.request(request)
    }
  }
  assertCurrentWallet()
  if (await readChainId() !== target) throw new Error('Wallet did not switch to the selected network')
}
