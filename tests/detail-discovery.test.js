import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { ref, computed } from 'vue'
import { ZeroAddress } from 'ethers'
import { parse, compileScript, compileTemplate } from '@vue/compiler-sfc'
import { sameAddress, isOrderId } from '../app/utils/format.js'
import { rememberSingleOrder, loadIndex, indexKey, indexedOrders } from '../app/contracts/indexer.js'
import { rememberBatchRecord, loadBatchIndex, batchScope, batchRecords } from '../app/contracts/batch/indexer.js'
import { readRecord, writeRecord, namespace, orderSnapshotKey } from '../app/contracts/storage.js'

const creator = '0x' + '11'.repeat(20), participant = '0x' + '22'.repeat(20), outsider = '0x' + '33'.repeat(20)
const id = '0x' + 'ab'.repeat(32)
let chain = 910000
const network = () => ({ chainId: ++chain, pactLock: { address: creator, deploymentBlock: 10 }, pactLockBatch: { address: participant, deploymentBlock: 20 } })
const single = (extra = {}) => ({ id, creator, counterparty: participant, designatedCounterparty: outsider, payer: creator, payee: participant, updatedAt: Date.now(), ...extra })
const listing = (extra = {}) => ({ id: '3', entityKind: 'listing', payee: creator, quantity: '10', claimable: '0', updatedAt: Date.now(), ...extra })

test('single details enroll creators and actual acceptors, not unaccepted designated wallets or outsiders', async () => {
  const n = network(), order = single()
  await rememberSingleOrder(n, creator, order)
  await rememberSingleOrder(n, participant, order)
  await rememberSingleOrder(n, outsider, order)
  assert.equal(indexedOrders(await loadIndex(n, creator))[0].created, true)
  assert.equal(indexedOrders(await loadIndex(n, participant))[0].accepted, true)
  assert.deepEqual(indexedOrders(await loadIndex(n, outsider)), [])
  assert.deepEqual(await readRecord(namespace(n, participant) + ':snapshot:' + id), order)
  const open = single({ counterparty: ZeroAddress, designatedCounterparty: participant })
  const otherNetwork = network()
  await rememberSingleOrder(otherNetwork, participant, open)
  await rememberSingleOrder(otherNetwork, '', open)
  assert.deepEqual(indexedOrders(await loadIndex(otherNetwork, participant)), [])
})

test('single discovery preserves scan checkpoints and real logs, and revisits update only the snapshot', async () => {
  const n = network(), log = { key: 'real', type: 'created', orderId: id, blockNumber: 80, logIndex: 2, transactionHash: 'real-transaction' }
  const index = { scanFrom: 10, cursor: 100, cursorHash: 'checkpoint', target: 120, logs: [log] }
  await writeRecord(indexKey(n, creator), index)
  await rememberSingleOrder(n, creator, single())
  const first = await loadIndex(n, creator)
  const updated = single({ state: '5', updatedAt: Date.now() + 1000 })
  await rememberSingleOrder(n, creator, updated)
  const saved = await loadIndex(n, creator)
  assert.deepEqual(saved.logs, index.logs)
  for (const key of ['cursor', 'cursorHash', 'target', 'scanFrom']) assert.equal(saved[key], index[key])
  assert.equal(saved.discovered.length, 1)
  assert.equal(saved.discovered[0].recordedAt, first.discovered[0].recordedAt)
  const rows = indexedOrders(saved)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].blockNumber, 80)
  assert.equal((await readRecord(namespace(n, creator) + ':snapshot:' + id)).state, '5')
})

test('batch listing discovery enrolls only its publisher and keeps real scan metadata', async () => {
  const n = network(), record = listing(), key = batchScope(n, creator) + ':index'
  const index = { scanFrom: 20, cursor: 70, cursorHash: 'block70', target: 80, logs: [{ key: 'listing-log', event: 'ListingCreated', id: '3', listingId: '3', payee: creator, blockNumber: 40, unfinalized: false }] }
  await writeRecord(key, index)
  await rememberBatchRecord(n, creator, record)
  await rememberBatchRecord(n, creator, record)
  await rememberBatchRecord(n, outsider, record)
  const saved = await loadBatchIndex(n, creator)
  assert.deepEqual(saved.logs, index.logs)
  assert.equal(saved.cursor, 70)
  assert.equal(saved.cursorHash, 'block70')
  assert.equal(saved.discovered.length, 1)
  const rows = batchRecords(saved, creator)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].key, 'listing:3')
  assert.equal(rows[0].blockNumber, 40)
  assert.deepEqual(await readRecord(batchScope(n, creator) + ':snapshot:listing:3'), record)
  assert.deepEqual(batchRecords(await loadBatchIndex(n, outsider), outsider), [])
})

test('batch purchase discovery preserves scanned purchases and remains isolated from single indexes', async () => {
  const n = network(), purchase = { id: '8', entityKind: 'purchase', listingId: '3', payer: participant, quantity: '2', listing: { payee: creator }, updatedAt: Date.now() }
  const key = batchScope(n, participant) + ':index'
  const log = { key: 'purchase-log', event: 'PurchaseCreated', id: '8', listingId: '3', payer: participant, payee: creator, quantity: '2', blockNumber: 60, unfinalized: false }
  await writeRecord(key, { cursor: 70, cursorHash: 'block70', scanFrom: 20, logs: [log] })
  await rememberBatchRecord(n, participant, purchase)
  await rememberBatchRecord(n, creator, purchase)
  await rememberBatchRecord(n, outsider, purchase)
  const saved = await loadBatchIndex(n, participant)
  assert.deepEqual(saved.logs, [log])
  assert.equal(batchRecords(saved, participant).length, 1)
  assert.equal(batchRecords(saved, participant)[0].blockNumber, 60)
  assert.ok(batchRecords(await loadBatchIndex(n, creator), creator).some(row => row.key === 'purchase:8' && row.seller))
  assert.deepEqual(batchRecords(await loadBatchIndex(n, outsider), outsider), [])
  assert.deepEqual(indexedOrders(await loadIndex(n, participant)), [])
})

function detailFixture(n, record, wallet, batch = false) {
  const filename = batch ? 'app/components/BatchDetail.vue' : 'app/pages/orders/[chainId]/[orderId].vue'
  const { descriptor, errors } = parse(fs.readFileSync(filename, 'utf8'), { filename })
  assert.deepEqual(errors, []); compileScript(descriptor, { id: filename })
  assert.deepEqual(compileTemplate({ source: descriptor.template.content, filename, id: filename }).errors, [])
  let reads = 0
  const address = ref(wallet), access = {
    ready: ref(true), writeReady: ref(!!wallet), key: ref('initial'), network: ref(n), deployment: ref(n.pactLockBatch),
    wallet: { connected: computed(() => !!address.value), address },
    client: () => ({ getOrder: async () => { reads++; return record }, getRecord: async () => { reads++; return record } }),
  }
  const source = descriptor.scriptSetup.content.replace(/^import .*$/gm, '').replaceAll('import.meta.client', 'true')
  const page = vm.runInNewContext(source + '\n;({load, error, invalidate: () => { generation++ }})', {
    ref, computed, ZeroAddress, sameAddress, isOrderId, readRecord, writeRecord, namespace, orderSnapshotKey,
    rememberSingleOrder, rememberBatchRecord, batchScope, loadBatchIndex, batchRecords,
    positiveInteger: value => String(value),
    defineProps: () => ({ entityKind: record.entityKind }),
    useRoute: () => ({ params: { chainId: String(n.chainId), orderId: record.id, id: record.id } }),
    useI18n: () => ({ t: key => key }), useLocalePath: () => value => value,
    useDapp: () => access, useRecentOrders: () => ({ remember: async () => {} }),
    useAppFeedback: () => ({ message: error => error.message }), useTransaction: () => ({}),
    watch() {}, onMounted() {}, onScopeDispose() {}, usePactSeo() {},
  })
  return { page, access, reads: () => reads }
}

for (const batch of [false, true]) {
  test(`${batch ? 'batch listing' : 'single order'} detail enrolls an owner from a fresh shared cache without RPC`, async () => {
    const n = network(), record = batch ? listing() : single()
    await writeRecord(orderSnapshotKey(n, record.id, batch ? 'batch' : 'single', batch ? 'listing' : ''), record)
    const f = detailFixture(n, record, creator, batch)
    await f.page.load()
    assert.equal(f.page.error.value, '')
    assert.equal(f.reads(), 0)
    const rows = batch ? batchRecords(await loadBatchIndex(n, creator), creator) : indexedOrders(await loadIndex(n, creator))
    assert.equal(rows.length, 1)
  })
  test(`${batch ? 'batch listing' : 'single order'} detail enrolls after a network read and respects a changed wallet`, async () => {
    const n = network(), record = batch ? listing() : single(), f = detailFixture(n, record, creator, batch)
    await f.page.load()
    assert.equal(f.page.error.value, '')
    assert.equal(f.reads(), 1)
    f.access.wallet.address.value = outsider; f.page.invalidate()
    await f.page.load()
    assert.equal(f.reads(), 1)
    const rows = batch ? batchRecords(await loadBatchIndex(n, outsider), outsider) : indexedOrders(await loadIndex(n, outsider))
    assert.deepEqual(rows, [])
  })
  test(`${batch ? 'batch listing' : 'single order'} discards a read completed after the wallet changes`, async () => {
    const n = network(), record = batch ? listing() : single(), f = detailFixture(n, record, creator, batch)
    let release, start
    const started = new Promise(resolve => { start = resolve })
    const pending = new Promise(resolve => { release = resolve })
    const read = async () => { start(); return pending }
    f.access.client = () => ({ getOrder: read, getRecord: read })
    const loading = f.page.load()
    await started
    f.access.wallet.address.value = outsider; f.page.invalidate()
    release(record)
    await loading
    for (const wallet of [creator, outsider]) {
      const rows = batch ? batchRecords(await loadBatchIndex(n, wallet), wallet) : indexedOrders(await loadIndex(n, wallet))
      assert.deepEqual(rows, [])
    }
  })
}
