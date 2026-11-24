import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { MaxUint256, ZeroAddress } from 'ethers'
import { resolvePactConfig } from '../app/config/runtime.js'
import { parseOrderLink } from '../app/contracts/links.js'
import { createBatchClient, getBatchInterface } from '../app/contracts/batch/client.js'
import { positiveInteger, batchPath, batchActions, listingState, purchaseAmounts } from '../app/contracts/batch/model.js'
import { listingAmounts } from '../app/contracts/batch/validation.js'
import { scanBatch, loadBatchIndex, batchRecords, setBatchStart, batchScope, indexBatchReceipt, clearBatchIndex, rememberBatchRecord } from '../app/contracts/batch/indexer.js'
import { rememberBatchPending, pendingBatchTransactions } from '../app/contracts/batch/pending.js'
import { readRecord, writeRecord, namespace } from '../app/contracts/storage.js'
import { prepareTransaction, prepareApproval, sendPrepared } from '../app/contracts/transactions.js'
import { getWalletReadProvider } from '../app/contracts/rpc.js'
import { decodeError } from '../app/contracts/errors.js'

const seller = '0x' + '11'.repeat(20), buyer = '0x' + '22'.repeat(20)
test('batch deployment config is optional, independently validated and available without a single deployment', () => {
  const config = resolvePactConfig(), network = config.networkById(80002)
  assert.equal(config.getDeployment(80002, 'batch').deploymentBlock, 53339709)
  assert.notEqual(config.getDeployment(80002, 'batch').address, config.getDeployment(80002, 'single').address)
  const only = { ...network, pactLock: { enabled: false } }
  assert.equal(resolvePactConfig({ networksJson: { ONLY: only }, defaultChainId: 80002 }).deploymentById(80002, 'batch').chainId, 80002)
  assert.throws(() => resolvePactConfig({ networksJson: { ONLY: { ...only, pactLockBatch: { enabled: true, address: 'bad', deploymentBlock: 1 } } }, defaultChainId: 80002 }), /pactLockBatch.address/)
})
test('IDs are uint256 strings and record type is preserved in links and cache scopes', () => {
  assert.equal(positiveInteger('0001'), '1')
  assert.equal(positiveInteger(MaxUint256.toString()), MaxUint256.toString())
  for (const id of ['0', '-1', '1.5', (MaxUint256 + 1n).toString()]) assert.throws(() => positiveInteger(id))
  const listing = batchPath(80002, 'listing', '1'), purchase = batchPath(80002, 'purchase', '1')
  assert.notEqual(listing, purchase)
  assert.equal(parseOrderLink('https://www.dingheyue.com/zh-CN' + purchase), purchase)
  assert.equal(parseOrderLink('/orders/137/0x' + 'ab'.repeat(32)), '/orders/137/0x' + 'ab'.repeat(32))
  const network = { chainId: 80002, pactLock: { address: buyer }, pactLockBatch: { address: seller } }
  assert.notEqual(namespace(network, buyer), batchScope(network, buyer))
})
test('funding, close-state inventory and role actions match the batch contract', () => {
  assert.equal(listingAmounts('100', 20n, 5n, 10n), 1000n)
  assert.throws(() => listingAmounts('100', 20n, 0n, 10n))
  assert.throws(() => listingAmounts(MaxUint256.toString(), 20n, 5n, 10n))
  const listing = { id: '1', entityKind: 'listing', payee: seller, closed: false, quantity: '100', remainingQuantity: '100', paymentAmount: '20', payerDeposit: '5', payeeDeposit: '10', claimable: '0', refundClaimable: '0' }
  assert.deepEqual(purchaseAmounts(listing, '3'), { funding: 75n, payerAmount: 15n, payeeAmount: 90n, total: 105n })
  assert.deepEqual(batchActions(listing, buyer), ['buy'])
  assert.deepEqual(batchActions(listing, seller), ['closeListing'])
  const closed = { ...listing, closed: true, claimable: '90', refundClaimable: '970', remainingQuantity: '97' }
  assert.equal(listingState(closed), 'batch.closed')
  assert.deepEqual(batchActions(closed, seller), ['claimBatch', 'claimListingRefund'])
  assert.deepEqual(batchActions(closed, buyer), [])
  assert.throws(() => purchaseAmounts(closed, '1'), { code: 'ListingClosed' })
})
test('a purchase detail can add the current buyer or seller to the local account index', async () => {
  const network = { chainId: 654321, pactLockBatch: { address: seller, deploymentBlock: 1 } }
  const purchase = { id: '8', entityKind: 'purchase', listingId: '3', payer: buyer, quantity: '2', listing: { payee: seller } }
  await clearBatchIndex(network, buyer)
  await rememberBatchRecord(network, buyer, purchase)
  assert.deepEqual(batchRecords(await loadBatchIndex(network, buyer), buyer), [{ key: 'purchase:8', id: '8', listingId: '3', entityKind: 'purchase', buyer: true, seller: false, quantity: '2', blockNumber: 0, unfinalized: false }])
  await clearBatchIndex(network, seller)
  await rememberBatchRecord(network, seller, purchase)
  assert.equal(batchRecords(await loadBatchIndex(network, seller), seller)[0].seller, true)
  await clearBatchIndex(network, buyer); await clearBatchIndex(network, seller)
})
test('paired scan failures never advance progress and reduced ranges do not lose records', async () => {
  const address = '0x' + '33'.repeat(20), network = { chainId: 54321, pactLockBatch: { address, deploymentBlock: 1 }, rpcPolicy: { scanChunk: 2, overlap: 0, confirmations: 0 } }
  const makeLog = (name, args, index) => ({ ...getBatchInterface().encodeEventLog(getBatchInterface().getEvent(name), args), address, blockNumber: 2, blockHash: '0xblock2', transactionHash: '0xtx', index })
  const listingLog = makeLog('ListingCreated', [1, seller, ZeroAddress, 100, 20, 5, 10], 0)
  const purchaseLog = makeLog('PurchaseCreated', [1, buyer, seller, 1, 3], 1)
  let fail = true, reorg = false
  const client = { address, network, deployment: network.pactLockBatch, guard() {}, provider: {
    async getBlock(number) { return { number: number === 'finalized' ? 3 : number, hash: (reorg ? 'reorg' : 'block') + number } },
    async getLogs(filter) {
      const selling = Boolean(filter.topics[3])
      if (selling && fail) throw new Error('permanent RPC failure')
      if (selling && filter.toBlock > filter.fromBlock) throw new Error('block range limit 1')
      return !reorg && filter.fromBlock <= 2 && filter.toBlock >= 2 ? selling ? [purchaseLog] : [listingLog] : []
    },
  } }
  await assert.rejects(scanBatch(client, seller), /permanent RPC failure/)
  assert.equal((await loadBatchIndex(network, seller)).cursor, 0)
  fail = false
  const index = await scanBatch(client, seller)
  assert.equal(index.cursor, 3)
  assert.equal(batchRecords(index, seller).length, 2)
  assert.deepEqual(new Set(batchRecords(index, seller).map(row => row.key)), new Set(['listing:1', 'purchase:1']))
  reorg = true
  const rebuilt = await scanBatch(client, seller)
  assert.equal(rebuilt.logs.length, 0)
})
test('local EVM: batch lifecycle, exact approval, paired scans, cursor reset and original cache isolation', { timeout: 120000 }, async t => {
  process.env.HARDHAT_CONFIG = fileURLToPath(new URL('./hardhat.fixture.cjs', import.meta.url))
  const require = createRequire(new URL('../../hardhat/package.json', import.meta.url))
  const hre = require('hardhat')
  const [payee, payer, other, recipient] = await hre.ethers.getSigners()
  const contract = await (await hre.ethers.getContractFactory('PactLockBatch')).deploy()
  await contract.waitForDeployment()
  const deployment = await contract.deploymentTransaction().wait()
  const token = await (await hre.ethers.getContractFactory('TestERC20')).deploy(6)
  await token.waitForDeployment()
  for (const signer of [payee, payer, other]) await (await token.mint(signer.address, 100000n)).wait()
  const network = { chainId: 31337, rpcUrl: 'http://127.0.0.1:1/not-used', nativeSymbol: 'ETH', nativeDecimals: 18, tokens: [], pactLock: { enabled: true, address: buyer, deploymentBlock: 1 }, pactLockBatch: { enabled: true, address: contract.target, deploymentBlock: deployment.blockNumber }, rpcPolicy: { interval: 0, concurrency: 2, maxRetries: 0, scanChunk: 4, overlap: 2, confirmations: 0 } }
  const calls = []
  const raw = { request: async args => { calls.push(args); return hre.network.provider.request(args) } }
  const provider = getWalletReadProvider(network, raw, { scope: 'batch-test' })
  t.after(() => provider.destroy())
  const client = createBatchClient(network, { provider })
  async function execute(signer, method, args) {
    const identity = { address: signer.address, chainId: 31337, assert() {} }, request = { method, args }
    let plan = await prepareTransaction(client, request, identity)
    if (plan.approval) {
      const approval = await prepareApproval(client, plan, identity, plan.funding)
      await (await sendPrepared(client, { ...approval, approval: true, asset: plan.asset }, identity, async () => signer)).wait()
      assert.equal(await token.allowance(signer.address, contract.target), plan.funding)
      plan = await prepareTransaction(client, request, identity)
      assert.equal(plan.approval, false)
    }
    const receipt = await (await sendPrepared(client, plan, identity, async () => signer)).wait()
    client.invalidate()
    await indexBatchReceipt(client, signer.address, receipt)
    return receipt
  }
  await execute(payee, 'createListing', [token.target, '100', 20n, 5n, 10n])
  assert.equal((await client.getListing('1')).remainingQuantity, '100')
  await execute(payer, 'buy', ['1', '3'])
  await execute(other, 'buy', ['1', '2'])
  assert.equal((await client.getPurchase('1')).quantity, '3')
  await assert.rejects(prepareTransaction(client, { method: 'confirmReceipt', args: ['1'] }, { address: other.address, assert() {} }), { code: 'SESSION_CHANGED' })
  await execute(payer, 'confirmReceipt', ['1'])
  assert.equal((await client.getListing('1')).claimable, '90')
  await execute(payer, 'claim', ['1', recipient.address])
  assert.equal((await client.getPurchase('1')).payerClaimed, true)
  await execute(payee, 'claimBatch', ['1', recipient.address])
  assert.equal((await client.getListing('1')).claimable, '0')
  await execute(payee, 'closeListing', ['1'])
  assert.equal((await client.getListing('1')).refundClaimable, '950')
  await execute(payee, 'claimListingRefund', ['1', recipient.address])
  await execute(other, 'confirmReceipt', ['2'])
  assert.equal((await client.getListing('1')).claimable, '60')
  await execute(payee, 'claimBatch', ['1', recipient.address])
  await execute(other, 'claim', ['2', recipient.address])
  assert.equal(await contract.totalLiability(token.target), 0n)
  await execute(payee, 'createListing', [ZeroAddress, '2', 20n, 5n, 10n])
  await execute(payer, 'buy', ['2', '2'])
  await execute(payer, 'confirmReceipt', ['3'])
  await execute(payer, 'claim', ['3', recipient.address])
  await execute(payee, 'claimBatch', ['2', recipient.address])
  assert.equal(await contract.totalLiability(ZeroAddress), 0n)
  assert.equal(decodeError({ data: getBatchInterface().encodeErrorResult('InsufficientStock', [1, 0, 1]) }), 'InsufficientStock')
  const singleKey = namespace(network, payee.address) + ':index'
  await writeRecord(singleKey, { cursor: 1234 })
  calls.length = 0
  const index = await scanBatch(client, payee.address)
  const records = batchRecords(index, payee.address)
  assert.equal(records.filter(row => row.entityKind === 'listing').length, 2)
  assert.equal(records.filter(row => row.entityKind === 'purchase' && row.seller).length, 3)
  const logs = calls.filter(call => call.method === 'eth_getLogs')
  assert.ok(logs.length > 0 && logs.length % 2 === 0)
  for (const call of logs) assert.equal(call.params[0].address.toLowerCase(), contract.target.toLowerCase())
  assert.ok(logs.some(call => call.params[0].topics[3]))
  const snapshot = await loadBatchIndex(network, payee.address)
  assert.equal(snapshot.cursor, index.target)
  assert.equal((await readRecord(singleKey)).cursor, 1234)
  const skipped = await setBatchStart(client, payee.address, { latest: true })
  assert.equal(skipped.scanFrom, skipped.cursor + 1)
  assert.ok(skipped.logs.length > 0)
  await rememberBatchPending(network, payee.address, { hash: '0xpending' })
  await clearBatchIndex(network, payee.address)
  assert.equal((await pendingBatchTransactions(network, payee.address)).length, 1)
  assert.equal((await readRecord(singleKey)).cursor, 1234)
})
