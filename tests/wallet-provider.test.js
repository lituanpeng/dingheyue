import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ZeroAddress } from 'ethers'
import { createPactClient, getPactInterface, readCreatedOrderCount } from '../app/contracts/client.js'
import { getReadProvider, getWalletReadProvider } from '../app/contracts/rpc.js'
import { reviewTransaction, prepareTransaction } from '../app/contracts/transactions.js'
import { appError, decodeError } from '../app/contracts/errors.js'
import { WalletEthersAdapter } from '../app/utils/wallet/WalletEthersAdapter.js'

const address = '0x0000000000000000000000000000000000001234'
const other = '0x0000000000000000000000000000000000005678'
const orderId = '0x' + 'ab'.repeat(32)
const network = {
  chainId: 80002, rpcUrl: 'http://127.0.0.1:1/homepage-only', nativeSymbol: 'POL', nativeDecimals: 18, tokens: [],
  pactLock: { enabled: true, address: '0x0000000000000000000000000000000000000001', deploymentBlock: 1 },
  rpcPolicy: { interval: 0, concurrency: 2, maxRetries: 0 },
}

test('connected business reads, log scanning, receipts and preflight use the wallet; homepage uses HTTP', async t => {
  const http = [], walletCalls = [], originalFetch = globalThis.fetch
  let simulations = 0, estimates = 0
  globalThis.fetch = async (url, options) => {
    const payload = JSON.parse(options.body)
    http.push({ url, payload })
    return new Response(JSON.stringify({ id: payload.id, jsonrpc: '2.0', result: getPactInterface().encodeFunctionResult('nextOrderNonce', [7n]) }), { headers: { 'Content-Type': 'application/json' } })
  }
  const ethereum = { request: async ({ method, params }) => {
    walletCalls.push(method)
    if (method === 'eth_chainId') return '0x13882'
    if (method === 'eth_blockNumber') return '0x32'
    if (method === 'eth_getLogs') return []
    if (method === 'eth_getTransactionReceipt') return null
    if (method === 'eth_estimateGas') { estimates++; return '0x186a0' }
    if (method === 'eth_call') {
      if (params[0].data.startsWith(getPactInterface().getFunction('getOrder').selector)) {
        return getPactInterface().encodeFunctionResult('getOrder', [[address, ZeroAddress, other, ZeroAddress, address, other, 0, 3, 10n, 2n, 2n, 14n, false, false, false, false]])
      }
      simulations++; return '0x'
    }
    throw new Error('Unexpected wallet RPC: ' + method)
  } }
  const provider = getWalletReadProvider(network, ethereum, { scope: 'routing' })
  t.after(() => { globalThis.fetch = originalFetch; provider.destroy(); getReadProvider(network).destroy() })
  const client = createPactClient(network, { provider })
  assert.equal((await client.getOrder(orderId)).state, '3')
  assert.equal(await client.provider.getBlockNumber(), 50)
  assert.deepEqual(await client.provider.getLogs({ address: network.pactLock.address, fromBlock: 1, toBlock: 50 }), [])
  assert.equal(await client.provider.getTransactionReceipt('0x' + 'cd'.repeat(32)), null)
  const review = await reviewTransaction(client, { method: 'confirmCompletion', args: [orderId] }, { address, assert() {} })
  assert.equal(review.approval, false)
  assert.equal(simulations, 0)
  assert.equal(estimates, 0)
  const plan = await prepareTransaction(client, { method: 'confirmCompletion', args: [orderId] }, { address, assert() {} })
  assert.equal(plan.gasLimit, 120000n)
  assert.equal(simulations, 1)
  assert.equal(estimates, 1)
  assert.equal(http.length, 0)
  assert.ok(walletCalls.includes('eth_call'))
  assert.ok(walletCalls.includes('eth_estimateGas'))
  assert.ok(walletCalls.includes('eth_getLogs'))
  assert.ok(walletCalls.includes('eth_getTransactionReceipt'))
  assert.equal(await readCreatedOrderCount(network, { force: true }), '7')
  assert.equal(http.length, 1)
  assert.equal(http[0].url, network.rpcUrl)
  assert.ok(http[0].payload.params[0].data.startsWith(getPactInterface().getFunction('nextOrderNonce').selector))
})

test('wallet reads recover a revoked MetaMask authorization once and retry the request', async t => {
  const calls = [], ethereum = { request: async ({ method }) => {
    calls.push(method)
    if (method === 'eth_call' && calls.filter(item => item === 'eth_call').length === 1) throw { code: 4100, message: 'The requested account or method has not been authorized by the user.' }
    return method === 'eth_chainId' ? '0x13882' : '0x'
  } }
  let recoveries = 0
  const provider = getWalletReadProvider(network, ethereum, { scope: 'reauthorize', recoverAuthorization: async () => { recoveries++; await ethereum.request({ method: 'eth_requestAccounts' }) } })
  t.after(() => provider.destroy())
  assert.equal(await provider.send('eth_call', [{ to: address, data: '0x' }, 'latest']), '0x')
  assert.equal(recoveries, 1)
  assert.deepEqual(calls, ['eth_chainId', 'eth_call', 'eth_requestAccounts', 'eth_call'])
})

test('explicit public clients query orders with the configured RPC and reuse cached results', async t => {
  const publicNetwork = { ...network, rpcUrl: network.rpcUrl + '/anonymous-orders' }
  const calls = [], originalFetch = globalThis.fetch
  const result = getPactInterface().encodeFunctionResult('getOrder', [[address, ZeroAddress, ZeroAddress, ZeroAddress, address, ZeroAddress, 0, 1, 10n, 2n, 2n, 12n, false, false, false, false]])
  globalThis.fetch = async (url, options) => {
    const payload = JSON.parse(options.body)
    calls.push({ url, payload })
    return new Response(JSON.stringify({ id: payload.id, jsonrpc: '2.0', result }))
  }
  const provider = getReadProvider(publicNetwork)
  t.after(() => { globalThis.fetch = originalFetch; provider.destroy() })
  const client = createPactClient(publicNetwork, { provider })
  assert.equal((await client.getOrder(orderId)).state, '1')
  assert.equal((await createPactClient(publicNetwork, { provider }).getOrder(orderId)).token.native, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, publicNetwork.rpcUrl)
  assert.ok(calls[0].payload.params[0].data.startsWith(getPactInterface().getFunction('getOrder').selector))
  assert.match(provider.rpcScope, /^public:/)
})

test('wallet providers are reused within a session and isolated across sessions; no public RPC fallback', t => {
  const ethereum = { request: async () => '0x13882' }
  const first = getWalletReadProvider(network, ethereum, { scope: 'first' })
  assert.equal(first, getWalletReadProvider(network, ethereum, { scope: 'first' }))
  const second = getWalletReadProvider(network, ethereum, { scope: 'second' })
  assert.notEqual(first, second)
  assert.notEqual(first.rpcScope, second.rpcScope)
  assert.throws(() => getWalletReadProvider(network, null), { code: 'ACCESS_REQUIRED' })
  assert.throws(() => createPactClient(network), { code: 'ACCESS_REQUIRED' })
  t.after(() => { first.destroy(); second.destroy() })
})

test('an in-flight wallet read is rejected after the initiating session changes', async t => {
  let active = true, release, started
  const gate = new Promise(resolve => { release = resolve })
  const waiting = new Promise(resolve => { started = resolve })
  const ethereum = { request: async ({ method }) => {
    if (method === 'eth_chainId') return '0x13882'
    started(); await gate; return '0x32'
  } }
  const provider = getWalletReadProvider(network, ethereum, { scope: 'guard', guard: () => { if (!active) throw appError('SESSION_CHANGED') } })
  t.after(() => provider.destroy())
  await provider.getNetwork()
  const pending = provider.send('eth_blockNumber', [])
  await waiting; active = false; release()
  await assert.rejects(pending, error => decodeError(error) === 'SESSION_CHANGED')
})

test('AppKit native balance display also uses the wallet instead of its default HTTP reader', async t => {
  const calls = [], originalFetch = globalThis.fetch
  globalThis.fetch = async () => { throw new Error('SDK must not use HTTP RPC') }
  const raw = { request: async ({ method }) => { calls.push(method); return method === 'eth_chainId' ? '0x13882' : '0xde0b6b3a7640000' } }
  const adapter = new WalletEthersAdapter({ getProvider: () => raw })
  adapter.getCaipNetworks = () => [{ id: 80002, caipNetworkId: 'eip155:80002', nativeCurrency: { decimals: 18, symbol: 'POL' } }]
  t.after(() => { globalThis.fetch = originalFetch; getWalletReadProvider(network, raw, { channel: 'appkit', scope: address.toLowerCase() }).destroy() })
  const [one, two] = await Promise.all([adapter.getBalance({ address, chainId: 80002 }), adapter.getBalance({ address, chainId: 80002 })])
  assert.deepEqual(one, { balance: '1.0', symbol: 'POL' })
  assert.deepEqual(two, one)
  assert.equal(calls.filter(method => method === 'eth_getBalance').length, 1)
})

test('AppKit balance reads recover a revoked injected-wallet authorization', async t => {
  let chainReads = 0
  const calls = [], raw = { request: async ({ method }) => {
    calls.push(method)
    if (method === 'eth_chainId' && ++chainReads === 1) throw { code: 4100, message: 'The requested account or method has not been authorized by the user.' }
    if (method === 'eth_requestAccounts') return [address]
    if (method === 'eth_getBalance') return '0xde0b6b3a7640000'
    return '0x13882'
  } }
  const adapter = new WalletEthersAdapter({ getProvider: () => raw })
  adapter.getCaipNetworks = () => [{ id: 80002, caipNetworkId: 'eip155:80002', nativeCurrency: { decimals: 18, symbol: 'POL' } }]
  t.after(() => { getWalletReadProvider(network, raw, { channel: 'appkit', scope: address.toLowerCase() }).destroy() })
  assert.deepEqual(await adapter.getBalance({ address, chainId: 80002 }), { balance: '1.0', symbol: 'POL' })
  assert.deepEqual(calls.slice(0, 3), ['eth_chainId', 'eth_requestAccounts', 'eth_chainId'])
})
