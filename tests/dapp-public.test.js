import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { computed, effectScope, nextTick, onScopeDispose, reactive, ref, toValue, watch } from 'vue'
import { parse, compileScript, compileTemplate } from '@vue/compiler-sfc'
import { MaxUint256, ZeroAddress } from 'ethers'
import { parseAmount, sameAddress, validAddress, formatAmount } from '../app/utils/format.js'
import { appError } from '../app/contracts/errors.js'

const dappSource = fs.readFileSync('app/composables/useDapp.js', 'utf8')
  .replace(/^import .*$/gm, '').replace('export function useDapp', 'function useDapp')
function fixture(options = {}) {
  const network = id => ({ chainId: id, name: 'Network ' + id, rpcUrl: 'https://rpc.invalid/' + id, tokens: [], nativeSymbol: 'POL', nativeDecimals: 18, pactLock: { address: ZeroAddress } })
  const networks = [network(137), network(80002)]
  const deploymentById = id => networks.find(network => network.chainId === Number(id))
  const session = ref({ connected: false, address: '', chainId: null, revision: 0 })
  const balanceCalls = [], providers = [], publicProvider = { type: 'public' }, walletProvider = { type: 'wallet' }
  const wallet = { session, connected: computed(() => session.value.connected), address: computed(() => session.value.address), chainId: computed(() => session.value.chainId), deployment: computed(() => deploymentById(session.value.chainId)), getReadProvider: () => walletProvider }
  const useDapp = vm.runInNewContext(dappSource + '\nuseDapp', {
    computed, toValue, appError, useWalletSession: () => wallet,
    usePactConfig: () => ({ businessNetworks: networks, deploymentById, defaultChainId: 137, defaultNetwork: networks[0] }),
    getReadProvider: network => ({ ...publicProvider, chainId: network.chainId }),
    createPactClient: (network, { provider, guard }) => { providers.push(provider); return { network, provider, guard, getBalance: async (...args) => { balanceCalls.push(args); return '100' } } },
  })
  const access = useDapp(options.requiredChain, { publicRead: options.publicRead ?? true, preferredChain: options.preferredChain })
  const connect = (chainId = 137) => { session.value = { connected: true, chainId, address: '0x' + '11'.repeat(20), revision: session.value.revision + 1 } }
  const disconnect = () => { session.value = { connected: false, chainId: null, address: '', revision: session.value.revision + 1 } }
  return { access, networks, session, connect, disconnect, balanceCalls, providers }
}

test('anonymous reads use default or selected public RPC, but cannot create a transaction identity', () => {
  const selected = ref(null), f = fixture({ preferredChain: selected })
  assert.equal(f.access.ready.value, true)
  assert.equal(f.access.writeReady.value, false)
  assert.equal(f.access.client().provider.chainId, 137)
  assert.throws(() => f.access.identity(), { code: 'ACCESS_REQUIRED' })
  selected.value = 80002
  assert.equal(f.access.client().provider.chainId, 80002)
  f.connect(137)
  assert.equal(f.access.chainId.value, 137)
  assert.equal(f.access.client().provider.type, 'wallet')
  assert.equal(f.access.writeReady.value, true)
})

test('detail reads stay on the link chain and require matching wallet network when connected', () => {
  const f = fixture({ requiredChain: ref(80002) })
  assert.equal(f.access.client().provider.chainId, 80002)
  f.connect(137)
  assert.equal(f.access.reason.value, 'network')
  assert.throws(() => f.access.client(), { code: 'UNSUPPORTED_NETWORK' })
  f.connect(80002)
  assert.equal(f.access.client().provider.type, 'wallet')
  const unavailable = fixture({ requiredChain: ref(1) })
  assert.equal(unavailable.access.reason.value, 'undeployed')
})

test('connected unsupported wallets cannot silently fall back to the public provider', () => {
  const f = fixture()
  f.connect(1)
  assert.equal(f.access.ready.value, false)
  assert.throws(() => f.access.client(), { code: 'UNSUPPORTED_NETWORK' })
  assert.equal(f.providers.length, 0)
})

test('public and wallet results are invalidated across connection changes; stale write identities fail', () => {
  const f = fixture(), publicRead = f.access.client(), key = f.access.key.value
  f.connect()
  assert.notEqual(key, f.access.key.value)
  assert.throws(() => publicRead.guard(), { code: 'SESSION_CHANGED' })
  const connectedRead = f.access.client(), identity = f.access.identity()
  f.disconnect()
  assert.throws(() => connectedRead.guard(), { code: 'SESSION_CHANGED' })
  assert.throws(() => identity.assert(), { code: 'ACCESS_REQUIRED' })
  assert.equal(f.access.client().provider.type, 'public')
})

test('anonymous reads survive disconnected wallet initialization without a false session change', () => {
  const f = fixture({ requiredChain: ref(80002) }), client = f.access.client(), key = f.access.key.value
  f.session.value = { connected: false, address: '', chainId: null, revision: 1 }
  assert.equal(f.access.key.value, key)
  assert.doesNotThrow(() => client.guard())
  f.connect(80002)
  assert.notEqual(f.access.key.value, key)
  assert.throws(() => client.guard(), { code: 'SESSION_CHANGED' })
})

test('account access still requires a connected wallet', () => {
  const f = fixture({ publicRead: false })
  assert.equal(f.access.reason.value, 'connect')
  assert.throws(() => f.access.client(), { code: 'ACCESS_REQUIRED' })
  f.connect()
  assert.equal(f.access.ready.value, true)
})

test('new-order page skips anonymous balances and submission, then reads through the connected wallet', async t => {
  const f = fixture(), scope = effectScope(), prepare = []
  t.after(() => scope.stop())
  const { descriptor } = parse(fs.readFileSync('app/components/SingleOrderCreate.vue', 'utf8'))
  const source = descriptor.scriptSetup.content.replace(/^import .*$/gm, '').replaceAll('import.meta.client', 'true')
  const page = scope.run(() => vm.runInNewContext(source + '\n;({submit, balance, token})', {
    ref, reactive, computed, watch, MaxUint256, ZeroAddress, parseAmount, sameAddress, validAddress, formatAmount,
    usePactConfig: () => ({ defaultNetwork: f.networks[0] }), useI18n: () => ({ t: key => key }),
    useRoute: () => ({ fullPath: '/orders/new' }), useLocalePath: () => path => path, usePactSeo() {},
    useDapp: () => f.access, useAppFeedback: () => ({ notify() {} }),
    useTransaction: () => ({ busy: ref(false), prepare: (...args) => prepare.push(args) }),
  }))
  assert.equal(f.balanceCalls.length, 0)
  await page.submit()
  assert.equal(prepare.length, 0)
  f.connect(); await nextTick(); await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.balanceCalls.length, 1)
  assert.equal(f.providers.at(-1).type, 'wallet')
  assert.equal(page.balance.value, '100')
  f.disconnect(); await nextTick()
  assert.equal(page.balance.value, null)
  assert.equal(f.balanceCalls.length, 1)
})

test('anonymous recent queries persist separately from wallet history', async t => {
  const { readRecord, updateRecord, namespace } = await import('../app/contracts/storage.js')
  const f = fixture(), scope = effectScope()
  t.after(() => scope.stop())
  const source = fs.readFileSync('app/composables/useRecentOrders.js', 'utf8').replace(/^import .*$/gm, '').replaceAll('import.meta.client', 'true').replace('export function', 'function')
  const useRecentOrders = vm.runInNewContext(source + '\nuseRecentOrders', { ref, watch, onScopeDispose, readRecord, updateRecord, namespace })
  const recent = scope.run(() => useRecentOrders(f.access))
  const order = { id: '0x' + 'a1'.repeat(32), chainId: 137, state: '1', token: { symbol: 'POL' } }
  await recent.remember(order)
  assert.equal(recent.records.value.length, 1)
  f.connect(); await nextTick(); await new Promise(resolve => setImmediate(resolve))
  assert.equal(recent.records.value.length, 0)
  f.disconnect(); await nextTick(); await new Promise(resolve => setImmediate(resolve))
  assert.equal(recent.records.value[0].id, order.id)
})

test('changed Vue templates compile and only account retains the wallet gate', () => {
  const files = ['app/pages/orders/index.vue', 'app/pages/orders/new.vue', 'app/pages/orders/[chainId]/[orderId].vue', 'app/components/NetworkMenu.vue']
  for (const filename of files) {
    const source = fs.readFileSync(filename, 'utf8')
    const { descriptor, errors } = parse(source, { filename })
    assert.deepEqual(errors, [])
    compileScript(descriptor, { id: filename })
    assert.deepEqual(compileTemplate({ source: descriptor.template.content, filename, id: filename }).errors, [])
    assert.equal(source.includes('<WalletGate'), false)
  }
  assert.match(fs.readFileSync('app/components/SingleAccount.vue', 'utf8'), /<WalletGate>/)
})
