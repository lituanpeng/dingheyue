import { batchScope } from './indexer.js'
import { readRecord, updateRecord } from '../storage.js'
const key = (network, wallet) => batchScope(network, wallet) + ':pending'
export const pendingBatchTransactions = async (network, wallet) => await readRecord(key(network, wallet)) || []
export const rememberBatchPending = (network, wallet, record) => updateRecord(key(network, wallet), saved => [record, ...(saved || []).filter(item => item.hash !== record.hash)].slice(0, 30))
export const forgetBatchPending = (network, wallet, hash) => updateRecord(key(network, wallet), saved => (saved || []).filter(item => item.hash !== hash))
