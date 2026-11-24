import { zeroPadValue } from 'ethers'
import { getBatchInterface } from './client.js'
import { namespace, readRecord, writeRecord, updateRecord, deleteRecord, deleteRecords } from '../storage.js'
import { readLogChunk } from '../logs.js'
import { appError } from '../errors.js'
import { sameAddress } from '../../utils/format.js'

export const batchScope = (network, wallet) => namespace(network, wallet, 'batch') + ':batch'
const indexKey = (network, wallet) => batchScope(network, wallet) + ':index'
export const emptyBatchIndex = network => ({ scanFrom: network.pactLockBatch.deploymentBlock, cursor: network.pactLockBatch.deploymentBlock - 1, cursorHash: null, logs: [], target: null })
export const loadBatchIndex = async (network, wallet) => await readRecord(indexKey(network, wallet)) || emptyBatchIndex(network)
export async function clearBatchIndex(network, wallet) {
  await deleteRecord(indexKey(network, wallet))
  await deleteRecords(batchScope(network, wallet) + ':snapshot:')
}
export function receiptRecords(logs, wallet, contractAddress, unfinalized = false) {
  const records = []
  for (const log of logs) {
    if (log.removed || !sameAddress(log.address, contractAddress)) continue
    try {
      const event = getBatchInterface().parseLog(log), args = event?.args
      if (!['ListingCreated', 'PurchaseCreated'].includes(event?.name)) continue
      if (!sameAddress(args.payee, wallet) && !sameAddress(args.payer, wallet)) continue
      records.push({ key: log.transactionHash + ':' + log.index + ':' + log.blockHash, event: event.name, id: String(args.purchaseId ?? args.listingId), listingId: String(args.listingId), payee: args.payee, payer: args.payer || '', quantity: String(args.quantity), blockNumber: log.blockNumber, blockHash: log.blockHash, logIndex: log.index, transactionHash: log.transactionHash, recordedAt: Date.now(), unfinalized })
    } catch {}
  }
  return records
}
export function batchRecords(index, wallet) {
  const records = new Map()
  for (const log of index?.logs || []) {
    if (log.event === 'ListingCreated' || sameAddress(log.payee, wallet)) {
      const key = 'listing:' + log.listingId, old = records.get(key)
      records.set(key, { ...old, key, id: log.listingId, entityKind: 'listing', seller: true, blockNumber: Math.max(old?.blockNumber || 0, log.blockNumber), recordedAt: Math.max(old?.recordedAt || 0, log.recordedAt || 0), unfinalized: Boolean(old?.unfinalized || log.unfinalized) })
    }
    if (log.event === 'PurchaseCreated') {
      const key = 'purchase:' + log.id
      records.set(key, { key, id: log.id, listingId: log.listingId, entityKind: 'purchase', buyer: sameAddress(log.payer, wallet), seller: sameAddress(log.payee, wallet), quantity: log.quantity, blockNumber: log.blockNumber, recordedAt: log.recordedAt || 0, unfinalized: log.unfinalized })
    }
  }
  for (const row of index?.discovered || []) {
    if (row.entityKind === 'listing' && !sameAddress(row.payee, wallet)) continue
    if (row.entityKind === 'purchase' && !sameAddress(row.payee, wallet) && !sameAddress(row.payer, wallet)) continue
    if (sameAddress(row.payee, wallet)) {
      const id = row.entityKind === 'listing' ? row.id : row.listingId, key = 'listing:' + id
      if (!records.has(key)) records.set(key, { key, id, entityKind: 'listing', seller: true, blockNumber: 0, recordedAt: row.recordedAt, unfinalized: false })
    }
    if (row.entityKind === 'purchase') {
      const key = 'purchase:' + row.id
      if (!records.has(key)) records.set(key, { key, id: row.id, listingId: row.listingId, entityKind: 'purchase', buyer: sameAddress(row.payer, wallet), seller: sameAddress(row.payee, wallet), quantity: row.quantity, blockNumber: 0, recordedAt: row.recordedAt, unfinalized: false })
    }
  }
  const sorted = [...records.values()].sort((a, b) => {
    const aPosition = Number(a.blockNumber) > 0 ? Number(a.blockNumber) : Number(a.recordedAt || 0)
    const bPosition = Number(b.blockNumber) > 0 ? Number(b.blockNumber) : Number(b.recordedAt || 0)
    return bPosition - aPosition || b.key.localeCompare(a.key)
  })
  return sorted.map(({ recordedAt, ...record }) => record)
}
export async function indexBatchReceipt(client, wallet, receipt) {
  const records = receiptRecords(receipt.logs, wallet, client.address, true)
  if (!records.length) return
  await updateRecord(indexKey(client.network, wallet), saved => {
    const current = saved || emptyBatchIndex(client.network)
    return { ...current, logs: [...new Map([...current.logs, ...records].map(log => [log.key, log])).values()] }
  })
}
// Save only the current wallet's participation, without inventing chain logs.
export async function rememberBatchRecord(network, wallet, record) {
  const kind = record?.entityKind, payee = kind === 'listing' ? record.payee : record?.listing?.payee
  if (!wallet || !record?.id || !['listing', 'purchase'].includes(kind)) return
  if (!sameAddress(payee, wallet) && (kind !== 'purchase' || !sameAddress(record.payer, wallet))) return
  const id = String(record.id), key = kind + ':' + id, summary = {
    key, id, entityKind: kind, listingId: kind === 'listing' ? id : String(record.listingId),
    payee, payer: kind === 'purchase' ? record.payer : '', quantity: String(record.quantity),
  }
  await writeRecord(batchScope(network, wallet) + ':snapshot:' + key, record)
  await updateRecord(indexKey(network, wallet), saved => {
    const current = saved || emptyBatchIndex(network)
    const previous = (current.discovered || []).find(row => row.key === key)
    const row = { ...summary, recordedAt: previous?.recordedAt || Date.now() }
    return { ...current, discovered: [...(current.discovered || []).filter(row => row.key !== key), row] }
  })
}
export async function setBatchStart(client, wallet, { startBlock, latest = false } = {}) {
  client.guard()
  const deployment = client.deployment.deploymentBlock
  if (!latest && (!/^\d+$/.test(String(startBlock)) || !Number.isSafeInteger(Number(startBlock)) || Number(startBlock) < deployment)) throw appError('INVALID_SCAN_BLOCK')
  const head = await client.provider.getBlock('latest')
  client.guard()
  if (!head?.hash || !Number.isSafeInteger(head.number)) throw appError('RPC_ERROR')
  const scanFrom = latest ? head.number + 1 : Number(startBlock)
  if (scanFrom < deployment || scanFrom > head.number + 1) throw appError('INVALID_SCAN_BLOCK')
  const cursor = scanFrom - 1
  const block = cursor === head.number ? head : cursor >= deployment ? await client.provider.getBlock(cursor) : null
  client.guard()
  if (cursor >= deployment && !block?.hash) throw appError('RPC_ERROR')
  return updateRecord(indexKey(client.network, wallet), saved => ({ ...(saved || emptyBatchIndex(client.network)), scanFrom, cursor, cursorHash: block?.hash || null, target: null }))
}
export async function scanBatch(client, wallet, { signal, initial, onProgress = () => {} } = {}) {
  const { provider, network } = client
  const assert = () => { client.guard(); if (signal?.aborted || (typeof document !== 'undefined' && document.hidden)) throw appError('SCAN_PAUSED') }
  assert()
  let index = initial || await loadBatchIndex(network, wallet), target
  try { target = (await provider.getBlock('finalized'))?.number } catch { assert() }
  if (!Number.isSafeInteger(target)) target = Math.max(client.deployment.deploymentBlock - 1, await provider.getBlockNumber() - network.rpcPolicy.confirmations)
  assert()
  const scanFrom = Math.max(client.deployment.deploymentBlock, index.scanFrom || client.deployment.deploymentBlock)
  let start = Math.max(scanFrom, index.cursor - network.rpcPolicy.overlap + 1)
  if (index.cursorHash) {
    const block = await provider.getBlock(index.cursor)
    assert()
    if (!block || block.hash !== index.cursorHash) { index = { ...emptyBatchIndex(network), scanFrom, cursor: scanFrom - 1 }; start = scanFrom; await updateRecord(indexKey(network, wallet), () => index) }
  }
  index = { ...index, target }; onProgress(index)
  const listing = getBatchInterface().getEvent('ListingCreated').topicHash, purchase = getBatchInterface().getEvent('PurchaseCreated').topicHash
  const topic = zeroPadValue(wallet, 32)
  while (start <= target) {
    assert()
    const a = await readLogChunk(client, { address: client.address, fromBlock: start, toBlock: target, topics: [[listing, purchase], null, topic] }, { assert })
    const b = await readLogChunk(client, { address: client.address, fromBlock: start, toBlock: a.toBlock, topics: [purchase, null, null, topic] }, { assert })
    assert()
    const end = Math.min(a.toBlock, b.toBlock), block = await provider.getBlock(end)
    assert()
    if (!block?.hash) throw appError('RPC_ERROR')
    const records = receiptRecords([...a.logs, ...b.logs].filter(log => log.blockNumber <= end), wallet, client.address)
    index = await updateRecord(indexKey(network, wallet), saved => {
      const current = saved || index
      return { ...current, scanFrom, target, cursor: Math.max(end, current.cursor), cursorHash: end >= current.cursor ? block.hash : current.cursorHash, logs: [...new Map([...current.logs.filter(log => log.blockNumber < start || log.blockNumber > end), ...records].map(log => [log.key, log])).values()] }
    })
    onProgress(index); start = end + 1
  }
  return index
}
