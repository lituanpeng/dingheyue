import { positiveInteger, batchPath } from './batch/model.js'
export function parseOrderLink(value) {
  let path
  try { path = new URL(value, 'https://local.invalid').pathname } catch { return null }
  const batch = path.match(/\/batch\/(\d+)\/(listings|purchases)\/(\d+)\/?$/)
  if (batch) {
    if (!Number.isSafeInteger(Number(batch[1]))) return null
    try { return batchPath(batch[1], batch[2] === 'purchases' ? 'purchase' : 'listing', positiveInteger(batch[3])) } catch { return null }
  }
  const single = path.match(/\/orders\/(\d+)\/(0x[0-9a-fA-F]{64})\/?$/)
  return single && Number.isSafeInteger(Number(single[1])) ? `/orders/${single[1]}/${single[2]}` : null
}
