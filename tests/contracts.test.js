import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'
import { ZeroAddress, parseEther } from 'ethers'
import { createPactClient } from '../app/contracts/client.js'
import { getWalletReadProvider } from '../app/contracts/rpc.js'
import { prepareTransaction, prepareApproval, sendPrepared, orderIdFromReceipt } from '../app/contracts/transactions.js'
import { orderActions, claimable } from '../app/contracts/model.js'
import { loadIndex, scanOrders, indexedOrders } from '../app/contracts/indexer.js'
import { parseAmount } from '../app/utils/format.js'

test('production contract client: native/ERC20 lifecycles, preflight and incremental indexing', { timeout: 120000 }, async t => {
  process.env.HARDHAT_CONFIG = fileURLToPath(new URL('./hardhat.fixture.cjs', import.meta.url))
  const require = createRequire(new URL('../../hardhat/package.json', import.meta.url))
  let hre
  try { hre = require('hardhat') } catch (error) {
    if (error.code === 'MODULE_NOT_FOUND') { t.skip('Install the sibling hardhat project dependencies to run local EVM integration tests'); return }
    throw error
  }
  const signers = await hre.ethers.getSigners()
  const [payer, payee, outsider] = signers
  const pact = await (await hre.ethers.getContractFactory('PactLock')).deploy()
  await pact.waitForDeployment()
  const server = createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk
    const payload = JSON.parse(body)
    const call = async item => {
      try { return { id: item.id, jsonrpc: '2.0', result: await hre.network.provider.request({ method: item.method, params: item.params || [] }) } }
      catch (error) { return { id: item.id, jsonrpc: '2.0', error: { code: error.code || -32000, message: error.message, data: error.data } } }
    }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(Array.isArray(payload) ? await Promise.all(payload.map(call)) : await call(payload)))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const network = { chainId: 31337, rpcUrl: 'http://127.0.0.1:' + server.address().port, nativeSymbol: 'ETH', nativeDecimals: 18, tokens: [], pactLock: { address: await pact.getAddress(), deploymentBlock: 1, enabled: true }, rpcPolicy: { interval: 0, maxRetries: 0, scanChunk: 1000, confirmations: 0, overlap: 2 } }
  const client = createPactClient(network, { provider: getWalletReadProvider(network, hre.network.provider, { scope: 'integration' }) })
  t.after(() => { client.provider.destroy(); server.closeAllConnections(); server.close() })
  const identity = signer => ({ address: signer.address, chainId: 31337, assert() {} })
  async function execute(signer, request) {
    const actor = identity(signer)
    let plan = await prepareTransaction(client, request, actor)
    if (plan.approval) {
      if (plan.reset) {
        const reset = await prepareApproval(client, plan, actor, 0n)
        await (await sendPrepared(client, { ...reset, approval: true, asset: plan.asset }, actor, async () => signer)).wait()
      }
      const approval = await prepareApproval(client, plan, actor, plan.funding)
      await (await sendPrepared(client, { ...approval, approval: true, asset: plan.asset }, actor, async () => signer)).wait()
      plan = await prepareTransaction(client, request, actor)
      assert.equal(plan.approval, false)
    }
    const receipt = await (await sendPrepared(client, plan, actor, async () => signer)).wait()
    client.invalidate(request.method === 'createOrder' ? undefined : request.args?.[0])
    return receipt
  }
  const payment = parseEther('1'), dp = parseEther('0.2'), dq = parseEther('0.3')
  const request = (role, designated, asset, p = payment, a = dp, b = dq) => ({ method: 'createOrder', args: [role, designated, asset, p, a, b], asset, funding: role === 0 ? p + a : b })

  await t.test('public native: permission boundaries, activation, automatic settlement and separate claims', async () => {
    const receipt = await execute(payer, request(0, ZeroAddress, ZeroAddress))
    const id = orderIdFromReceipt(receipt, network.pactLock.address)
    assert.match(id, /^0x[0-9a-f]{64}$/)
    await assert.rejects(() => prepareTransaction(client, { method: 'acceptOrder', args: [id] }, identity(payer)))
    await execute(payee, { method: 'acceptOrder', args: [id] })
    let order = await client.getOrder(id, { force: true })
    assert.equal(order.state, '2')
    assert.deepEqual(orderActions(order, outsider.address), [])
    await execute(payer, { method: 'activateOrder', args: [id] })
    await assert.rejects(() => prepareTransaction(client, { method: 'cancelOrder', args: [id] }, identity(payer)))
    await execute(payer, { method: 'confirmCompletion', args: [id] })
    await assert.rejects(() => prepareTransaction(client, { method: 'confirmCompletion', args: [id] }, identity(payer)))
    await execute(payee, { method: 'confirmCompletion', args: [id] })
    order = await client.getOrder(id, { force: true })
    assert.equal(order.state, '5')
    assert.equal(claimable(order, payer.address), dp)
    assert.equal(claimable(order, payee.address), payment + dq)
    await assert.rejects(() => prepareTransaction(client, { method: 'claim', args: [id, ZeroAddress] }, identity(payer)))
    await execute(payer, { method: 'claim', args: [id, outsider.address] })
    assert.equal(claimable(await client.getOrder(id, { force: true }), payer.address), 0n)
    await execute(payee, { method: 'claim', args: [id, payee.address] })
    assert.equal(await pact.totalLiability(ZeroAddress), 0n)
  })
  await t.test('payee-created designated native: only designated payer can accept, no activation transaction', async () => {
    const id = orderIdFromReceipt(await execute(payee, request(1, payer.address, ZeroAddress, 0n)), network.pactLock.address)
    await assert.rejects(() => prepareTransaction(client, { method: 'acceptOrder', args: [id] }, identity(outsider)))
    await execute(payer, { method: 'acceptOrder', args: [id] })
    assert.equal((await client.getOrder(id, { force: true })).state, '3')
    await execute(payee, { method: 'confirmCompletion', args: [id] })
    await execute(payer, { method: 'confirmCompletion', args: [id] })
    await execute(payee, { method: 'claim', args: [id, payee.address] })
    await execute(payer, { method: 'claim', args: [id, payer.address] })
  })
  await t.test('ERC20 precision, exact allowances, reset and refunds before activation', async () => {
    const unusable = await (await hre.ethers.getContractFactory('TestERC20')).deploy(81)
    await assert.rejects(() => client.token(unusable.target), { code: 'INVALID_TOKEN' })
    const token = await (await hre.ethers.getContractFactory('TestERC20')).deploy(6)
    const asset = await token.getAddress()
    await token.mint(payer.address, 1000000000n); await token.mint(payee.address, 1000000000n)
    assert.equal((await client.token(asset)).decimals, 6)
    const p = parseAmount('100.123456', 6), a = 20000000n, b = 30000000n
    assert.throws(() => parseAmount('0.0000001', 6))
    assert.throws(() => parseAmount('1e6', 6))
    await token.connect(payee).approve(network.pactLock.address, 1n)
    const id = orderIdFromReceipt(await execute(payee, request(1, ZeroAddress, asset, p, a, b)), network.pactLock.address)
    assert.equal(await token.allowance(payee.address, network.pactLock.address), 0n)
    await execute(payer, { method: 'acceptOrder', args: [id] })
    assert.equal(await token.allowance(payer.address, network.pactLock.address), 0n)
    await execute(payer, { method: 'cancelOrder', args: [id] })
    assert.equal(claimable(await client.getOrder(id, { force: true }), payer.address), p + a)
    await execute(payer, { method: 'claim', args: [id, payer.address] })
    await execute(payee, { method: 'claim', args: [id, payee.address] })
    assert.equal(await token.balanceOf(payer.address), 1000000000n)
    assert.equal(await token.balanceOf(payee.address), 1000000000n)
    const id2 = orderIdFromReceipt(await execute(payer, request(0, payee.address, asset, p, a, b)), network.pactLock.address)
    await execute(payee, { method: 'acceptOrder', args: [id2] })
    await execute(payer, { method: 'confirmCompletion', args: [id2] })
    await execute(payee, { method: 'confirmCompletion', args: [id2] })
    await execute(payer, { method: 'claim', args: [id2, payer.address] })
    await execute(payee, { method: 'claim', args: [id2, payee.address] })
    assert.equal(await pact.totalLiability(asset), 0n)
  })
  await t.test('preflight failures never request a signer; rejected wallet and session changes propagate', async () => {
    let signerCalls = 0
    const bad = request(0, ZeroAddress, ZeroAddress, 0n, 0n, 1n)
    await assert.rejects(async () => {
      const plan = await prepareTransaction(client, bad, identity(payer))
      await sendPrepared(client, plan, identity(payer), async () => { signerCalls++; return payer })
    })
    assert.equal(signerCalls, 0)
    const plan = await prepareTransaction(client, request(0, ZeroAddress, ZeroAddress), identity(payer))
    await assert.rejects(() => sendPrepared(client, plan, identity(payer), async () => { throw Object.assign(new Error('Rejected'), { code: 4001 }) }), { code: 4001 })
    await assert.rejects(() => sendPrepared(client, plan, identity(payer), async () => outsider), { code: 'SESSION_CHANGED' })
  })
  await t.test('wallet event index is resumable, deduplicated and isolated', async () => {
    const first = await scanOrders(client, payer.address)
    assert.equal(indexedOrders(first).length, 4)
    const second = await scanOrders(client, payer.address)
    assert.equal(second.logs.length, first.logs.length)
    assert.equal((await loadIndex(network, payer.address)).cursor, second.cursor)
    assert.equal(indexedOrders(await scanOrders(client, outsider.address)).length, 0)
    const paused = new AbortController(); paused.abort()
    await assert.rejects(() => scanOrders(client, payer.address, { signal: paused.signal }), { code: 'SCAN_PAUSED' })
  })
  await t.test('legacy ERC20 without approve return data remains supported', async () => {
    const token = await (await hre.ethers.getContractFactory('NoReturnERC20')).deploy()
    const asset = await token.getAddress()
    await token.mint(payer.address, 1000n)
    const receipt = await execute(payer, request(0, ZeroAddress, asset, 10n, 20n, 30n))
    assert.ok(orderIdFromReceipt(receipt, network.pactLock.address))
  })
})
