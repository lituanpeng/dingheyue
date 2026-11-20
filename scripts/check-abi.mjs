import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
const local = JSON.parse(await readFile(new URL('../app/contracts/abi.json', import.meta.url), 'utf8'))
try {
  const artifact = JSON.parse(await readFile(new URL('../../hardhat/artifacts/contracts/PactLock.sol/PactLock.json', import.meta.url), 'utf8'))
  assert.deepEqual(local, artifact.abi, 'PactLock ABI differs from the compiled artifact. Compile the contract, then sync the frontend ABI.')
  console.log('PactLock ABI matches the current Hardhat artifact.')
} catch (error) {
  if (error.code !== 'ENOENT') throw error
  console.log('Hardhat artifact not present; frontend ABI SHA-256: ' + createHash('sha256').update(JSON.stringify(local)).digest('hex'))
}
