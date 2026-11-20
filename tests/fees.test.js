import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseUnits } from 'ethers'
import { transactionFees } from '../app/contracts/fees.js'
import { sendPrepared } from '../app/contracts/transactions.js'

const address = '0x0000000000000000000000000000000000001234'
const asset = '0x0000000000000000000000000000000000000002'
function fixture() {
  const calls = [], sent = []
  const network = { chainId: 80002, feeMode: 'minimum', minPriorityFeeGwei: '25', pactLock: { address: '0x0000000000000000000000000000000000000001' } }
  const client = { network, provider: { async getBlock(tag) { calls.push(tag); return { baseFeePerGas: parseUnits('3', 'gwei') } } } }
  const identity = { address, assert() {} }
  const signer = { async getAddress() { return address }, provider: { async getNetwork() { return { chainId: 80002n } } }, async sendTransaction(tx) { sent.push(tx); return tx } }
  return { client, identity, signer, calls, sent }
}

test('configured minimum fees use the latest wallet base fee with 1559 headroom', async () => {
  const f = fixture()
  assert.deepEqual(await transactionFees(f.client), { maxPriorityFeePerGas: parseUnits('25', 'gwei'), maxFeePerGas: parseUnits('31', 'gwei') })
  assert.deepEqual(f.calls, ['latest'])
  f.client.provider.getBlock = async () => ({ baseFeePerGas: 0n })
  assert.equal((await transactionFees(f.client)).maxFeePerGas, parseUnits('25', 'gwei'))
})

test('networks without a configured fee policy retain wallet pricing without extra RPC', async () => {
  const f = fixture()
  delete f.client.network.feeMode
  assert.deepEqual(await transactionFees(f.client), {})
  assert.deepEqual(f.calls, [])
})

test('both contract calls and approvals carry fee caps and preserve the estimated gas limit', async () => {
  const f = fixture(), gasLimit = 120000n
  await sendPrepared(f.client, { method: 'confirmCompletion', args: ['0x' + 'ab'.repeat(32)], value: 0n, gasLimit }, f.identity, async () => f.signer)
  await sendPrepared(f.client, { approval: true, asset, amount: 100n, gasLimit }, f.identity, async () => f.signer)
  assert.equal(f.sent.length, 2)
  for (const tx of f.sent) {
    assert.equal(tx.maxPriorityFeePerGas, parseUnits('25', 'gwei'))
    assert.equal(tx.maxFeePerGas, parseUnits('31', 'gwei'))
    assert.equal(tx.gasLimit, gasLimit)
    assert.equal(tx.gasPrice, undefined)
  }
})

test('invalid policy, unreadable fee data and changed sessions never send a transaction', async () => {
  const f = fixture(), plan = { approval: true, asset, amount: 100n, gasLimit: 120000n }
  f.client.network.minPriorityFeeGwei = '-1'
  await assert.rejects(sendPrepared(f.client, plan, f.identity, async () => f.signer), { code: 'INVALID_FEE_CONFIG' })
  f.client.network.minPriorityFeeGwei = '25'
  f.client.provider.getBlock = async () => ({ baseFeePerGas: null })
  await assert.rejects(sendPrepared(f.client, plan, f.identity, async () => f.signer), { code: 'RPC_ERROR' })
  let active = true
  const identity = { address, assert() { if (!active) throw Object.assign(Error('changed'), { code: 'SESSION_CHANGED' }) } }
  f.client.provider.getBlock = async () => { active = false; return { baseFeePerGas: 1n } }
  await assert.rejects(sendPrepared(f.client, plan, identity, async () => f.signer), { code: 'SESSION_CHANGED' })
  assert.deepEqual(f.sent, [])
})
