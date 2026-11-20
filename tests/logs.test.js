import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readLogChunk } from '../app/contracts/logs.js'
import { retryable } from '../app/contracts/rpc.js'

const opaque = () => ({ code: 'UNKNOWN_ERROR', info: { error: { code: -32080, message: 'RPC endpoint returned HTTP client error.', data: { httpStatus: 400 } } } })
let fixtureId = 0
function fixture(cap = 100) {
  const calls = [], client = {
    prefix: 'log-test:' + ++fixtureId + ':', guard() {},
    network: { pactLock: { address: '0x0000000000000000000000000000000000000001', deploymentBlock: 1 }, rpcPolicy: { scanChunk: 1000 } },
    provider: {
      async getBlockNumber() { calls.push('head'); return 6000 },
      async getLogs(filter) { calls.push([filter.fromBlock, filter.toBlock]); if (filter.toBlock - filter.fromBlock + 1 > cap) throw opaque(); return [] },
    },
  }
  return { calls, client }
}

test('opaque MetaMask HTTP 400 shrinks the range and reuses the learned provider limit', async () => {
  const { calls, client } = fixture()
  const a = await readLogChunk(client, { fromBlock: 1, toBlock: 1000 })
  assert.deepEqual([a.fromBlock, a.toBlock], [1, 100])
  const b = await readLogChunk(client, { fromBlock: 101, toBlock: 1000 })
  assert.deepEqual([b.fromBlock, b.toBlock], [101, 200])
  assert.deepEqual(calls, [[1, 1000], [1, 100], [101, 200]])
})

test('explicit node range errors halve queries; persistent HTTP 400 stops at one block', async () => {
  const { client } = fixture()
  client.provider.getLogs = async filter => {
    if (filter.toBlock - filter.fromBlock + 1 > 4) throw { info: { error: { message: 'block range limit' } } }
    return []
  }
  assert.equal((await readLogChunk(client, { fromBlock: 1, toBlock: 12 })).toBlock, 3)
  const unavailable = fixture(0)
  await assert.rejects(readLogChunk(unavailable.client, { fromBlock: 1, toBlock: 1000 }), { code: 'LOG_QUERY_UNAVAILABLE' })
  assert.deepEqual(unavailable.calls, [[1, 1000], [1, 100], [1, 50], [1, 25], [1, 12], [1, 6], [1, 3], [1, 1]])
})

test('authorization and rate limits do not cause smaller-range request storms', async () => {
  for (const error of [{ code: 4001, data: { httpStatus: 400 } }, { code: -32080, data: { httpStatus: 429 } }]) {
    const { client, calls } = fixture()
    client.provider.getLogs = async () => { calls.push('request'); throw error }
    await assert.rejects(readLogChunk(client, { fromBlock: 1, toBlock: 1000 }), actual => actual === error)
    assert.deepEqual(calls, ['request'])
  }
  assert.equal(retryable({ code: -32080, data: { httpStatus: 500 } }), true)
  assert.equal(retryable({ info: { error: { data: { httpStatus: 429 } } } }), true)
  assert.equal(retryable(opaque()), false)
  assert.equal(retryable({ code: 4001, cause: { status: 503 } }), false)
})
