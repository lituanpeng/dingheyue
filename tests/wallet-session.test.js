import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createWalletConnector, walletConnectionKey } from '../app/utils/wallet/createWalletConnector.js'

const address = '0x' + '11'.repeat(20), other = '0x' + '22'.repeat(20)
const flush = () => new Promise(resolve => setImmediate(resolve))
function provider() {
  const p = new EventEmitter()
  p.calls = []; p.accounts = [address]; p.chain = '0x13882'
  p.request = async args => {
    p.calls.push(args)
    if (p.reject) throw { code: 4001 }
    if (args.method === 'eth_accounts' || args.method === 'eth_requestAccounts') return p.accounts
    if (args.method === 'eth_chainId') return p.chain
    if (args.method === 'wallet_switchEthereumChain') { p.chain = args.params[0].chainId; p.emit('chainChanged', p.chain); return null }
    throw Error(args.method)
  }
  return p
}
function fixture(t, { saved, remoteEnabled = false, legacy, entries = [], autoStart = true } = {}) {
  const target = new EventTarget()
  target.ethereum = legacy
  const memory = new Map(saved ? [[walletConnectionKey, JSON.stringify(saved)]] : [])
  const storage = { getItem: key => memory.get(key), setItem: (key, value) => memory.set(key, value), removeItem: key => memory.delete(key) }
  const announce = (p, id = 'test', rdns = 'io.test') => target.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: { info: { uuid: id, name: id, rdns }, provider: p } }))
  target.addEventListener('eip6963:requestProvider', () => entries.forEach(([p, id, rdns]) => announce(p, id, rdns)))
  const state = { wallets: [], changes: [], loads: 0, busy: false }
  const remoteListeners = new Set()
  const subscribe = cb => { remoteListeners.add(cb); return () => remoteListeners.delete(cb) }
  const remote = {
    account: {}, raw: null, opens: [], disconnects: 0,
    ready: async () => {}, open: async args => { remote.opens.push(args) },
    getAccount: () => remote.account, getWalletProvider: () => remote.raw, getChainId: () => 80002,
    subscribeAccount: subscribe, subscribeNetwork: subscribe, subscribeProviders: subscribe,
    disconnect: async () => { remote.disconnects++; remote.account = {}; remote.emit() },
    switchNetwork: async network => { remote.account.caipAddress = `eip155:${network.id}:${address}`; remote.emit() },
    emit: () => remoteListeners.forEach(cb => cb()),
  }
  const c = createWalletConnector({ target, storage, remoteEnabled, autoStart,
    loadRemote: async () => { state.loads++; return remote },
    onChange: next => { state.session = next; state.changes.push(next) },
    onWallets: value => { state.wallets = value }, onBusy: value => { state.busy = value },
  })
  t.after(c.dispose)
  return { c, state, target, announce, memory, remote, remoteListeners }
}

test('injected connection needs no project ID or Reown and keeps an unsupported current chain', async t => {
  const p = provider(); p.chain = '0x1'
  const f = fixture(t, { entries: [[p, 'MetaMask']] })
  await f.c.connectInjected('MetaMask')
  assert.equal(f.state.loads, 0)
  assert.equal(f.state.session.chainId, 1)
  assert.equal(f.c.getProvider(), p)
  assert.deepEqual(p.calls.map(c => c.method), ['eth_requestAccounts', 'eth_chainId'])
  await assert.rejects(f.c.openRemote(), { code: 'WALLET_REMOTE_UNAVAILABLE' })
  assert.equal(f.state.session.connected, true)
})

test('multiple announced wallets and legacy injection are deduplicated by provider', async t => {
  const a = provider(), b = provider()
  const f = fixture(t, { entries: [[a, 'A'], [b, 'B', 'io.other']], legacy: a })
  f.c.discover()
  assert.equal(f.state.wallets.length, 2)
  await f.c.connectInjected('B')
  assert.equal(f.c.getProvider(), b)
  assert.equal(a.calls.length, 0)
})

test('a late announcement silently restores only the selected wallet', async t => {
  const f = fixture(t, { saved: { kind: 'injected', id: 'io.test' } })
  const p = provider()
  f.announce(provider(), 'different', 'io.other')
  f.announce(p)
  await flush()
  assert.equal(f.state.session.connected, true)
  assert.equal(f.state.loads, 0)
  assert.deepEqual(p.calls.map(c => c.method), ['eth_accounts', 'eth_chainId'])
  await f.c.disconnect()
  assert.equal(f.memory.has(walletConnectionKey), false)
  f.c.discover(); f.announce(p)
  await flush()
  assert.equal(f.state.session.connected, false)
  assert.equal(p.listenerCount('accountsChanged'), 0)
})

test('account/network events update identity, empty accounts disconnect, transient RPC errors do not', async t => {
  const p = provider(), f = fixture(t, { entries: [[p, 'A']] })
  await f.c.connectInjected('A')
  p.emit('accountsChanged', [other]); p.emit('chainChanged', '0x89')
  assert.equal(f.state.session.address, other)
  assert.equal(f.state.session.chainId, 137)
  p.reject = true; f.target.dispatchEvent(new Event('focus')); await flush()
  assert.equal(f.state.session.connected, true)
  p.emit('accountsChanged', [])
  assert.equal(f.state.session.connected, false)
  assert.equal(f.c.getProvider(), null)
})

test('rejecting a replacement wallet preserves the current session and cleans pending listeners', async t => {
  const a = provider(), b = provider(); b.reject = true
  const f = fixture(t, { entries: [[a, 'A'], [b, 'B']] })
  await f.c.connectInjected('A')
  await assert.rejects(f.c.connectInjected('B'), { code: 4001 })
  assert.equal(f.c.getProvider(), a)
  assert.equal(b.listenerCount('accountsChanged'), 0)
  assert.equal(f.state.busy, false)
})

test('network switch uses the selected wallet, preserving its configured RPC', async t => {
  const p = provider(), f = fixture(t, { entries: [[p, 'A']] })
  await f.c.connectInjected('A')
  await f.c.switchNetwork({ id: 137 })
  assert.equal(f.state.session.chainId, 137)
  assert.equal(p.calls.filter(c => c.method === 'wallet_switchEthereumChain').length, 1)
  assert.equal(p.calls.filter(c => c.method === 'wallet_addEthereumChain').length, 0)
})

test('remote SDK loads on explicit choice even on desktop, then exposes its signing provider', async t => {
  const p = provider(), f = fixture(t, { remoteEnabled: true, entries: [[p, 'A']] })
  await f.c.connectInjected('A')
  assert.equal(f.state.loads, 0)
  await f.c.openRemote()
  assert.equal(f.state.loads, 1)
  assert.deepEqual(f.remote.opens, [{ view: 'Connect', namespace: 'eip155' }])
  const raw = provider()
  f.remote.account = { isConnected: true, address, caipAddress: `eip155:80002:${address}` }
  f.remote.raw = raw; f.remote.emit(); await flush()
  assert.equal(f.c.getProvider(), raw)
  assert.equal(f.state.session.kind, 'reown')
  p.emit('accountsChanged', [other])
  assert.equal(f.state.session.address, address)
  await f.c.openRemote()
  assert.equal(f.remote.opens.at(-1).view, 'Account')
  await f.c.disconnect()
  f.remote.emit(); await flush()
  assert.equal(f.state.session.connected, false)
})

test('switching back to a plugin isolates delayed remote callbacks', async t => {
  const p = provider(), f = fixture(t, { remoteEnabled: true, entries: [[p, 'A']] })
  await f.c.openRemote()
  f.remote.account = { isConnected: true, address: other, caipAddress: `eip155:137:${other}` }
  f.remote.raw = provider(); f.remote.emit(); await flush()
  await f.c.connectInjected('A')
  f.remote.emit(); await flush()
  assert.equal(f.c.getProvider(), p)
  assert.equal(f.state.session.address, address)
  assert.equal(f.remote.disconnects, 1)
  f.c.dispose()
  assert.equal(f.remoteListeners.size, 0)
  assert.equal(p.listenerCount('accountsChanged'), 0)
})

test('saved remote connections load Reown for restore, with no automatic connect dialog', async t => {
  const f = fixture(t, { remoteEnabled: true, saved: { kind: 'reown' } })
  await flush()
  assert.equal(f.state.loads, 1)
  assert.deepEqual(f.remote.opens, [])
})

test('account events during authorization win over stale RPC results and duplicate clicks are rejected', async t => {
  const p = provider()
  let finish
  const original = p.request
  p.request = args => args.method === 'eth_chainId' ? new Promise(resolve => { finish = resolve }) : original(args)
  const f = fixture(t, { entries: [[p, 'A']] })
  const pending = f.c.connectInjected('A')
  await flush()
  await assert.rejects(f.c.connectInjected('A'), { code: 'WALLET_BUSY' })
  p.emit('accountsChanged', [other]); p.emit('chainChanged', '0x89'); finish('0x13882')
  await pending
  assert.equal(f.state.session.address, other)
  assert.equal(f.state.session.chainId, 137)
})

test('legacy selection still restores after that wallet starts announcing EIP-6963', async t => {
  const p = provider(); p.isMetaMask = true
  const f = fixture(t, { entries: [[p, 'announced', 'io.metamask']], legacy: p, saved: { kind: 'injected', id: 'legacy:MetaMask:0' } })
  await flush()
  assert.equal(f.c.getProvider(), p)
  assert.equal(f.state.wallets.length, 1)
  assert.deepEqual(p.calls.map(c => c.method), ['eth_accounts', 'eth_chainId'])
  assert.equal(JSON.parse(f.memory.get(walletConnectionKey)).id, 'io.metamask')
})


test('SSR hydration finishes before restoring identity; repeated start does not duplicate restoration', async t => {
  const p = provider()
  const f = fixture(t, { entries: [[p, 'A', 'io.test']], saved: { kind: 'injected', id: 'io.test' }, autoStart: false })
  await flush()
  assert.equal(f.state.changes.length, 0)
  assert.equal(p.calls.length, 0)
  f.c.start(); f.c.start()
  await flush()
  assert.equal(f.state.session.connected, true)
  assert.deepEqual(p.calls.map(c => c.method), ['eth_accounts', 'eth_chainId'])
})
