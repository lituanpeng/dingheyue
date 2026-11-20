import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatAmount, parseAmount } from '../app/utils/format.js'
test('financial amounts retain every on-chain decimal including single wei',()=>{
 assert.equal(formatAmount('1234567890123456789',18),'1.234567890123456789')
 assert.equal(formatAmount('1',18),'0.000000000000000001')
 assert.equal(formatAmount('1000001',6),'1.000001')
 assert.equal(parseAmount(formatAmount('1234567890123456789',18),18),1234567890123456789n)
 assert.equal(formatAmount('1000000000000000000000',18),'1,000')
})
