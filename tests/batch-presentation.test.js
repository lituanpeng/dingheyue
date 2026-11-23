import test from 'node:test'
import assert from 'node:assert/strict'
import { purchaseFunding, inventoryPercentage } from '../app/contracts/batch/presentation.js'

test('purchase display totals retain precision beyond Number safe integers', () => {
  const quantity = '9007199254740993'
  const result = purchaseFunding({ quantity, listing: { paymentAmount: '20', payerDeposit: '5', payeeDeposit: '10' } })
  assert.deepEqual(result, {
    payment: 180143985094819860n,
    buyer: 45035996273704965n,
    seller: 90071992547409930n,
    total: 315251973915934755n,
    sellerPayout: 270215977642229790n
  })
  assert.equal(purchaseFunding(null), null)
})

test('inventory progress uses loaded quantities with bounded decimal precision', () => {
  assert.equal(inventoryPercentage({ quantity: '100', remainingQuantity: '94' }), 94)
  assert.equal(inventoryPercentage({ quantity: '3', remainingQuantity: '1' }), 33.33)
  assert.equal(inventoryPercentage({ quantity: '0', remainingQuantity: '0' }), 0)
  assert.equal(inventoryPercentage(null), 0)
})
