import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import vm from 'node:vm'
import { computed, effectScope, nextTick, onScopeDispose, reactive, ref, watch } from 'vue'
import { ZeroAddress } from 'ethers'
import { allFundsClaimed } from '../app/contracts/presentation.js'
import { indexedOrders } from '../app/contracts/indexer.js'
import { namespace, orderSnapshotKey, readRecord, writeRecord, deleteRecord, storageIsVolatile } from '../app/contracts/storage.js'

const source = (await fs.readFile(new URL('../app/composables/useAccountOrders.js', import.meta.url), 'utf8'))
  .replace(/^import .*$/gm, '').replaceAll('import.meta.client', 'true')
  .replace('export function useAccountOrders', 'function useAccountOrders')
const id = '0x' + 'ab'.repeat(32), payer = '0x' + '11'.repeat(20), payee = '0x' + '22'.repeat(20)
const order = (fields = {}) => ({ id, chainId: 80002, state: '5', payer, payee, payerClaimed: true, payeeClaimed: true, token: { symbol: 'POL', decimals: 18 }, updatedAt: Date.now() - 120000, ...fields })
let fixtureId = 0
async function fixture(t, latest = order()) {
  const network = { chainId: 80002, pactLock: { address: '0x' + (++fixtureId).toString(16).padStart(40, '0'), deploymentBlock: 1 } }
  const timers = new Map(), events = new Map(); let nextTimer = 0
  const clock = {
    set(fn, delay) { const id = ++nextTimer; timers.set(id, { fn, delay }); return id },
    clear(id) { timers.delete(id) },
    run() { const pending = [...timers.values()]; timers.clear(); pending.forEach(item => item.fn()) },
    timers,
  }
  const document = { hidden: false, addEventListener(name, fn) { events.set(name, fn) }, removeEventListener(name) { events.delete(name) } }
  const calls = [], store = reactive({
    scope: '', index: null, snapshots: {}, refreshing: {}, phase: 'idle', syncing: false,
    reset(scope) { Object.assign(this, { scope, index: null, snapshots: {}, refreshing: {}, phase: 'idle', syncing: false }) },
    snapshot(value) { this.snapshots[value.id.toLowerCase()] = value },
  })
  const client = { network, getOrder: async (requested, options) => { calls.push({ id: requested, options }); return { ...latest, id: requested, updatedAt: Date.now() } } }
  const access = { ready: ref(true), key: ref('session'), network: ref(network), wallet: { address: ref(payer) }, client: () => client }
  const scope = effectScope()
  t.after(() => scope.stop())
  const useAccountOrders = vm.runInNewContext(source + '\nuseAccountOrders', {
    computed, watch, onScopeDispose, onMounted(fn) { fn() }, setTimeout: clock.set, clearTimeout: clock.clear, decodeError: error => error.code || 'RPC_ERROR', useAccountStore: () => store,
    namespace, orderSnapshotKey, readRecord, writeRecord, deleteRecord, deleteRecords: async () => {}, storageIsVolatile, indexedOrders, allFundsClaimed,
    loadIndex: async () => ({ logs: [{ orderId: id, type: 'created', blockNumber: 1, logIndex: 0 }] }),
    clearIndex: async () => {}, scanOrders: async () => {}, setScanStart: async () => {},
    document,
  })
  const account = scope.run(() => useAccountOrders(access))
  await nextTick()
  await new Promise(resolve => setImmediate(resolve))
  return { account, store, calls, access, client, clock, document, events, dispose: () => scope.stop(), snapshotKey: namespace(network, payer) + ':snapshot:' + id }
}

test('fully claimed cancelled and settled orders remain listed without automatic RPC reads', async t => {
  for (const state of ['4', '5']) {
    const f = await fixture(t)
    await writeRecord(f.snapshotKey, order({ state }))
    await f.account.hydrateVisible([id])
    await f.account.hydrateVisible([id])
    assert.equal(f.calls.length, 0)
    assert.equal(f.store.snapshots[id].state, state)
    assert.equal(f.account.orders.value.length, 1)
  }
})

test('a cancelled order with only one funded participant stops refreshing after that participant claims', async t => {
  for (const fields of [{ payee: ZeroAddress, payeeClaimed: false }, { payer: ZeroAddress, payerClaimed: false }]) {
    const f = await fixture(t)
    await writeRecord(f.snapshotKey, order({ state: '4', ...fields }))
    await f.account.hydrateVisible([id])
    assert.equal(f.calls.length, 0)
  }
})

test('partially claimed terminal orders and active orders still refresh when stale', async t => {
  for (const fields of [{ state: '4', payeeClaimed: false }, { state: '5', payeeClaimed: false }, { state: '3', payerClaimed: false, payeeClaimed: false }]) {
    const f = await fixture(t, order(fields))
    await writeRecord(f.snapshotKey, order(fields))
    await f.account.hydrateVisible([id])
    assert.equal(f.calls.length, 1)
    assert.equal(f.calls[0].options.force, false)
  }
})

test('manual refresh still reads fully claimed orders and saves the updated snapshot', async t => {
  const f = await fixture(t)
  f.store.snapshot(order())
  await f.account.refresh(id)
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].options.force, true)
  assert.ok((await readRecord(f.snapshotKey)).updatedAt > Date.now() - 60000)
})

test('a first fetch that discovers all claims completed is not repeated by automatic refresh', async t => {
  const f = await fixture(t)
  await f.account.hydrateVisible([id])
  assert.equal(f.calls.length, 1)
  f.store.snapshots[id].updatedAt = Date.now() - 120000
  await f.account.hydrateVisible([id])
  assert.equal(f.calls.length, 1)
})

const flush = async () => { await nextTick(); await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve)) }
const another = '0x' + 'cd'.repeat(32), third = '0x' + 'ef'.repeat(32)
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }

test('rapid page changes debounce reads for 300ms and hydrate only the final page', async t => {
  const f = await fixture(t)
  f.account.scheduleVisible([id]); f.account.scheduleVisible([another]); f.account.scheduleVisible([third])
  assert.equal(f.calls.length, 0)
  assert.equal(f.clock.timers.size, 1)
  assert.equal([...f.clock.timers.values()][0].delay, 300)
  f.clock.run(); await flush()
  assert.deepEqual(f.calls.map(call => call.id), [third])
})

test('changing pages stops the previous page after its already started order read', async t => {
  const f = await fixture(t), pending = deferred()
  f.client.getOrder = async requested => { f.calls.push(requested); if (requested === id) await pending.promise; return order({ id: requested, updatedAt: Date.now() }) }
  f.account.scheduleVisible([id, another]); f.clock.run(); await flush()
  assert.deepEqual(f.calls, [id])
  f.account.scheduleVisible([third])
  pending.resolve(); await flush()
  assert.deepEqual(f.calls, [id])
  f.clock.run(); await flush()
  assert.deepEqual(f.calls, [id, third])
  assert(f.store.snapshots[id], 'an already completed read can still populate its own cache')
})

test('focus and periodic triggers do not restart the active page batch', async t => {
  const f = await fixture(t), pending = deferred()
  f.client.getOrder = async requested => { f.calls.push(requested); if (requested === id) await pending.promise; return order({ id: requested, updatedAt: Date.now() }) }
  f.account.scheduleVisible([id, another]); f.clock.run(); await flush()
  f.account.scheduleVisible([id, another]); f.account.scheduleVisible([id, another])
  assert.equal(f.clock.timers.size, 0)
  pending.resolve(); await flush()
  assert.deepEqual(f.calls, [id, another])
})

test('cached pages and fully claimed orders still avoid RPC after debouncing', async t => {
  const f = await fixture(t)
  f.store.snapshot(order({ state: '3', updatedAt: Date.now() }))
  await writeRecord(f.snapshotKey.replace(id, another), order({ id: another }))
  f.account.scheduleVisible([id, another]); f.clock.run(); await flush()
  assert.equal(f.calls.length, 0)
})

test('manual single-order refresh stays immediate while a page refresh is pending', async t => {
  const f = await fixture(t)
  f.account.scheduleVisible([another])
  await f.account.refresh(id)
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].options.force, true)
  assert.equal(f.clock.timers.size, 1)
})

test('account/network changes and disposal clear pending page refreshes', async t => {
  const f = await fixture(t)
  f.account.scheduleVisible([id]); f.access.key.value = 'new-session'; await flush()
  assert.equal(f.clock.timers.size, 0)
  f.account.scheduleVisible([id]); f.dispose()
  assert.equal(f.clock.timers.size, 0)
  f.clock.run(); await flush()
  assert.equal(f.calls.length, 0)
})

test('hiding the page cancels debounce and stops subsequent reads of an active batch', async t => {
  const f = await fixture(t), pending = deferred()
  f.account.scheduleVisible([id]); f.document.hidden = true; f.events.get('visibilitychange')()
  assert.equal(f.clock.timers.size, 0)
  f.document.hidden = false
  f.client.getOrder = async requested => { f.calls.push(requested); await pending.promise; return order({ id: requested }) }
  f.account.scheduleVisible([id, another]); f.clock.run(); await flush()
  f.document.hidden = true; f.events.get('visibilitychange')(); pending.resolve(); await flush()
  assert.deepEqual(f.calls, [id])
})

test('empty result pages cancel pending reads, and obsolete page errors are suppressed', async t => {
  const f = await fixture(t), pending = deferred()
  f.account.scheduleVisible([id]); f.account.scheduleVisible([])
  assert.equal(f.clock.timers.size, 0)
  f.client.getOrder = async requested => { f.calls.push(requested); await pending.promise; throw { code: 'OLD_PAGE_ERROR' } }
  f.account.scheduleVisible([id, another]); f.clock.run(); await flush()
  f.account.scheduleVisible([third]); pending.resolve(); await flush()
  assert.equal(f.store.error || '', '')
  assert.deepEqual(f.calls, [id])
})
