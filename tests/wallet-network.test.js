import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { WalletEthersAdapter } from '../app/utils/wallet/WalletEthersAdapter.js'

const address = '0x1111111111111111111111111111111111111111'
const networks = [137, 80002].map(id => ({ id, caipNetworkId: `eip155:${id}`, chainNamespace: 'eip155' }))

function setup(chainId, type = 'ANNOUNCED') {
  const provider = new EventEmitter()
  const requests = []
  provider.request = async ({ method }) => {
    requests.push(method)
    if (method === 'eth_requestAccounts') return [address]
    if (method === 'eth_chainId') return `0x${chainId.toString(16)}`
    throw new Error(`Unexpected RPC request: ${method}`)
  }
  const adapter = new WalletEthersAdapter()
  adapter.getCaipNetworks = () => networks
  adapter.addConnector({ id: 'test-wallet', type, provider, chain: 'eip155' })
  const connect = () => adapter.connect({ id: 'test-wallet', type, chainId: 1 })
  return { adapter, provider, requests, connect }
}

for (const [chainId, type] of [[137, 'ANNOUNCED'], [80002, 'INJECTED']]) {
  test(`connecting ${type} keeps wallet chain ${chainId} despite AppKit selecting Ethereum`, async () => {
    const { adapter, requests, connect } = setup(chainId, type)
    const accounts = []
    adapter.on('accountChanged', value => accounts.push(value))
    const result = await connect()
    assert.equal(result.chainId, chainId)
    assert.equal(result.address, address)
    assert.deepEqual(requests, ['eth_requestAccounts', 'eth_chainId'])
    assert.equal(adapter.connections[0].caipNetwork.id, chainId)
    assert.equal(accounts[0].chainId, chainId)
  })
}

test('an unconfigured wallet chain can connect without adding or switching a network', async () => {
  const { adapter, requests, connect } = setup(999999)
  const changes = []
  adapter.on('switchNetwork', value => changes.push(value.chainId))
  assert.equal((await connect()).chainId, 999999)
  assert.deepEqual(requests, ['eth_requestAccounts', 'eth_chainId'])
  assert.equal(adapter.connections[0].caipNetwork, undefined)
  assert.deepEqual(changes, [999999])
})

test('rejected authorization does not record a connection or attach provider listeners', async () => {
  const { adapter, provider, connect } = setup(137)
  const rejected = Object.assign(new Error('User rejected'), { code: 4001 })
  provider.request = async () => { throw rejected }
  await assert.rejects(connect(), error => error === rejected)
  assert.equal(adapter.connections.length, 0)
  assert.equal(provider.eventNames().length, 0)
})

test('reconnecting does not duplicate connections or event subscriptions', async () => {
  const { adapter, provider, connect } = setup(137)
  await connect()
  await connect()
  assert.equal(adapter.connections.length, 1)
  for (const event of ['disconnect', 'accountsChanged', 'chainChanged']) {
    assert.equal(provider.listenerCount(event), 1)
  }
})
