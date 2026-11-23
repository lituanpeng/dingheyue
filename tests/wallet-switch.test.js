import assert from 'node:assert/strict'
import test from 'node:test'
import { isUnknownWalletChain, switchWalletNetwork } from '../app/utils/wallet/switchNetwork.js'
import { WalletEthersAdapter } from '../app/utils/wallet/WalletEthersAdapter.js'
import { resolvePactConfig } from '../app/config/runtime.js'
const { supportedNetworks, customRpcUrls } = resolvePactConfig()

const target = supportedNetworks.find(network => network.id === 80002)

test('wallet error text also identifies an unrecognized chain', () => {
  assert.equal(isUnknownWalletChain(new Error('Unrecognized chain ID "0x13882"')), true)
  assert.equal(isUnknownWalletChain({ code: 4001, message: 'User rejected', data: { code: 4902 } }), false)
})

function setup({ current = 137, missing = false, autoActivate = false, switchError, addError, ignoreSwitch = false } = {}) {
  const calls = []
  let known = !missing
  const provider = {
    async request(request) {
      calls.push(request)
      if (request.method === 'eth_chainId') return `0x${current.toString(16)}`
      if (request.method === 'wallet_switchEthereumChain') {
        if (switchError) throw switchError
        if (!known) throw { code: 4902 }
        if (!ignoreSwitch) current = Number(request.params[0].chainId)
        return null
      }
      if (request.method === 'wallet_addEthereumChain') {
        if (addError) throw addError
        known = true
        if (autoActivate) current = Number(request.params[0].chainId)
        return null
      }
      throw new Error(`Unexpected request ${request.method}`)
    },
  }
  return { provider, calls, mutations: () => calls.filter(call => call.method !== 'eth_chainId') }
}

test('already on target: read the real provider and do not request any wallet changes', async () => {
  const wallet = setup({ current: target.id })
  await switchWalletNetwork(wallet.provider, target)
  assert.deepEqual(wallet.mutations(), [])
})

test('known chain: switch by ID only, without replacing the wallet RPC', async () => {
  const wallet = setup()
  await switchWalletNetwork(wallet.provider, target)
  assert.deepEqual(wallet.mutations(), [{ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x13882' }] }])
})

test('unknown chain: send configured metadata and original RPC, then activate if needed', async () => {
  const wallet = setup({ missing: true })
  await switchWalletNetwork(wallet.provider, {
    ...target,
    rpcUrls: { default: { http: ['https://proxy.example/rpc'] }, chainDefault: target.rpcUrls.default },
  })
  assert.deepEqual(wallet.mutations().map(call => call.method), [
    'wallet_switchEthereumChain', 'wallet_addEthereumChain', 'wallet_switchEthereumChain',
  ])
  assert.deepEqual(wallet.mutations()[1].params, [{
    chainId: '0x13882',
    chainName: 'Polygon Amoy',
    nativeCurrency: { name: 'POL', symbol: 'POL', decimals: 18 },
    rpcUrls: ['https://polygon-amoy.drpc.org'],
    blockExplorerUrls: ['https://amoy.polygonscan.com'],
  }])
})

test('wallet that activates a newly added chain is not asked to switch a second time', async () => {
  const wallet = setup({ missing: true, autoActivate: true })
  await switchWalletNetwork(wallet.provider, target)
  assert.equal(wallet.mutations().filter(call => call.method === 'wallet_switchEthereumChain').length, 1)
})

for (const code of [4001, -32002, -32000, -32603, 4100, 4200, 5100]) {
  test(`switch error ${code} does not trigger adding the chain`, async () => {
    const error = { code }
    const wallet = setup({ switchError: error })
    await assert.rejects(switchWalletNetwork(wallet.provider, target), value => value === error)
    assert.deepEqual(wallet.mutations().map(call => call.method), ['wallet_switchEthereumChain'])
  })
}

test('nested mobile wallet 4902 can trigger addition', async () => {
  const wallet = setup({ missing: true, autoActivate: true })
  const request = wallet.provider.request.bind(wallet.provider)
  let firstSwitch = true
  wallet.provider.request = async value => {
    if (value.method === 'wallet_switchEthereumChain' && firstSwitch) {
      firstSwitch = false
      throw { code: -32603, data: { originalError: { code: 4902 } } }
    }
    return request(value)
  }
  await switchWalletNetwork(wallet.provider, target)
  assert.equal(wallet.mutations().filter(call => call.method === 'wallet_addEthereumChain').length, 1)
})

test('rejection wins over a nested unknown-chain code', async () => {
  const error = { code: 4001, cause: { code: 4902 } }
  const wallet = setup({ switchError: error })
  await assert.rejects(switchWalletNetwork(wallet.provider, target), value => value === error)
  assert.equal(wallet.mutations().length, 1)
})

test('rejecting addition ends the flow without another switch attempt', async () => {
  const error = { code: 4001 }
  const wallet = setup({ missing: true, addError: error })
  await assert.rejects(switchWalletNetwork(wallet.provider, target), value => value === error)
  assert.deepEqual(wallet.mutations().map(call => call.method), ['wallet_switchEthereumChain', 'wallet_addEthereumChain'])
})

test('a success response without a real network change is reported as a failure', async () => {
  const wallet = setup({ ignoreSwitch: true })
  await assert.rejects(switchWalletNetwork(wallet.provider, target), /did not switch/)
  assert.equal(wallet.mutations().length, 1)
})

test('changing the selected wallet while a request is pending prevents chain addition', async () => {
  const wallet = setup()
  let changed = false
  wallet.provider.request = async ({ method }) => {
    if (method === 'eth_chainId') return '0x89'
    changed = true
    throw { code: 4902 }
  }
  await assert.rejects(switchWalletNetwork(wallet.provider, target, () => {
    if (changed) throw new Error('Wallet changed')
  }), /Wallet changed/)
})

test('AppKit network selector uses the same guarded flow and synchronizes WalletConnect routing', async () => {
  const wallet = setup({ missing: true, autoActivate: true })
  const selected = []
  wallet.provider.setDefaultChain = value => selected.push(value)
  const adapter = new WalletEthersAdapter({
    getProvider: () => wallet.provider,
    getProviderType: () => 'WALLET_CONNECT',
  })
  await adapter.switchNetwork({ caipNetwork: target })
  assert.deepEqual(selected, ['eip155:80002'])
  assert.deepEqual(wallet.mutations().map(call => call.method), ['wallet_switchEthereumChain', 'wallet_addEthereumChain'])
})

test('configured RPC URLs also take priority in AppKit public reads', () => {
  for (const network of supportedNetworks) {
    assert.equal(customRpcUrls[network.caipNetworkId][0].url, network.rpcUrls.default.http[0])
  }
})
