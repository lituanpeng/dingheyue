// Local-only EVM: this fixture deliberately never loads the deployment .env.
const path = require('node:path')
const { createRequire } = require('node:module')
const hardhatRequire = createRequire(path.resolve(__dirname, '../../hardhat/package.json'))
hardhatRequire('@nomicfoundation/hardhat-ethers')
module.exports = {
  solidity: { version: '0.8.28', settings: { evmVersion: 'paris', optimizer: { enabled: true, runs: 200 } } },
  paths: { root: path.resolve(__dirname, '../../hardhat'), sources: './contracts', artifacts: './artifacts', cache: './cache' },
  networks: { hardhat: { chainId: 31337 } },
}
