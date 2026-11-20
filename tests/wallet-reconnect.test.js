import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AppKit } from '@reown/appkit'
import { ChainController, ConnectorController, EventsController } from '@reown/appkit-controllers'
import { protectAppKitBalance } from '../app/utils/wallet/protectAppKitBalance.js'

const address = '0x' + '11'.repeat(20)
const network = { id: 80002, caipNetworkId: 'eip155:80002', chainNamespace: 'eip155' }
function fixture(t) {
  const state = { disconnected: false, statuses: [], balances: [], balanceCalls: 0, failBalance: true, failAuthorization: false }
  const adapter = {
    syncConnection: async () => {
      if (state.failAuthorization) throw { code: 4001 }
      return { address, chainId: 80002, type: 'ANNOUNCED', id: 'fixture' }
    },
    getBalance: async () => {
      state.balanceCalls++
      if (state.failBalance) throw { code: 'NETWORK_ERROR', message: 'Temporary wallet RPC error' }
      return { balance: '1.0', symbol: 'POL' }
    },
  }
  t.mock.method(ConnectorController, 'getConnectorId', () => 'fixture')
  t.mock.method(ConnectorController, 'getConnectors', () => [{ id: 'fixture', name: 'Fixture wallet' }])
  t.mock.method(ChainController, 'getCaipNetworkByNamespace', () => network)
  t.mock.method(EventsController, 'sendEvent', () => {})
  const appKit = {
    options: {},
    getAdapter: () => adapter, getCaipNetwork: () => network,
    syncProvider() {},
    syncAccount: async () => appKit.updateNativeBalance(address, 80002, 'eip155'),
    updateNativeBalance: AppKit.prototype.updateNativeBalance,
    setBalance: (balance, symbol) => state.balances.push({ balance, symbol }),
    setStatus: status => state.statuses.push(status),
    onDisconnectNamespace: () => { state.disconnected = true },
  }
  return { state, appKit, adapter, reconnect: () => AppKit.prototype.syncAdapterConnection.call(appKit, 'eip155') }
}

test('reproduces AppKit clearing the website connection when its optional balance read fails', async t => {
  const f = fixture(t)
  await f.reconnect()
  assert.equal(f.state.disconnected, true)
  assert.equal(f.state.balanceCalls, 1)
})

test('a balance RPC failure no longer converts a successful reconnect into a disconnect', async t => {
  const f = fixture(t)
  protectAppKitBalance(f.appKit)
  await f.reconnect()
  assert.equal(f.state.disconnected, false)
  assert.deepEqual(f.state.statuses, ['connected'])
  assert.deepEqual(f.state.balances, []) // No fake zero is written.
})

test('successful balance refresh still updates the display and repeated installation does not stack readers', async t => {
  const f = fixture(t)
  f.state.failBalance = false
  protectAppKitBalance(f.appKit)
  protectAppKitBalance(f.appKit)
  await f.reconnect()
  assert.equal(f.state.disconnected, false)
  assert.equal(f.state.balanceCalls, 1)
  assert.deepEqual(f.state.balances, [{ balance: '1.0', symbol: 'POL' }])
})

test('authorization rejection still disconnects; business balance reads still reject on RPC failure', async t => {
  const f = fixture(t)
  protectAppKitBalance(f.appKit)
  f.state.failAuthorization = true
  await f.reconnect()
  assert.equal(f.state.disconnected, true)
  assert.equal(f.state.balanceCalls, 0)
  await assert.rejects(f.adapter.getBalance(), { code: 'NETWORK_ERROR' })
})

test('a later display failure preserves the last real balance and a later success can refresh it', async t => {
  const f = fixture(t)
  protectAppKitBalance(f.appKit)
  f.state.failBalance = false
  await f.appKit.updateNativeBalance(address, 80002, 'eip155')
  f.state.failBalance = true
  assert.equal(await f.appKit.updateNativeBalance(address, 80002, 'eip155'), undefined)
  assert.deepEqual(f.state.balances, [{ balance: '1.0', symbol: 'POL' }])
  f.state.failBalance = false
  await f.appKit.updateNativeBalance(address, 80002, 'eip155')
  assert.equal(f.state.balances.length, 2)
})
