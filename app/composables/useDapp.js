import { createPactClient } from '~/contracts/client.js'
import { appError } from '~/contracts/errors.js'
import { getReadProvider } from '~/contracts/rpc.js'
import { createBatchClient } from '~/contracts/batch/client.js'

export function useDapp(requiredChain, { publicRead = false, preferredChain, contractKind = 'single', contractAddress } = {}) {
  const { businessNetworks, deploymentById, defaultChainId, defaultNetwork } = usePactConfig()
  const wallet = useWalletSession()
  const chainId = computed(() => Number(toValue(requiredChain) || (wallet.connected.value ? wallet.chainId.value : toValue(preferredChain) || defaultChainId)))
  const kind = computed(() => toValue(contractKind))
  const network = computed(() => deploymentById(chainId.value, kind.value))
  const deployment = computed(() => network.value?.[kind.value === 'batch' ? 'pactLockBatch' : 'pactLock'])
  const reason = computed(() => {
    if (!wallet.connected.value && !publicRead) return 'connect'
    if (!network.value || (toValue(contractAddress) && deployment.value?.address.toLowerCase() !== String(toValue(contractAddress)).toLowerCase())) return toValue(requiredChain) ? 'undeployed' : 'network'
    return wallet.connected.value && wallet.chainId.value !== chainId.value ? 'network' : null
  })
  const ready = computed(() => !reason.value)
  const writeReady = computed(() => wallet.connected.value && ready.value)
  const key = computed(() => [kind.value, chainId.value, deployment.value?.address, toValue(contractAddress), wallet.connected.value ? 'wallet:' + wallet.address.value.toLowerCase() + ':' + wallet.session.value.revision : 'public'].join(':'))
  function guard() {
    if (!ready.value) throw appError(reason.value === 'connect' ? 'ACCESS_REQUIRED' : 'UNSUPPORTED_NETWORK')
  }
  function client() {
    guard()
    const capturedKey = key.value
    const provider = wallet.connected.value ? wallet.getReadProvider() : getReadProvider(network.value)
    return (kind.value === 'batch' ? createBatchClient : createPactClient)(network.value, { provider, guard: () => { guard(); if (key.value !== capturedKey) throw appError('SESSION_CHANGED') } })
  }
  function guardWrite() {
    if (!wallet.connected.value) throw appError('ACCESS_REQUIRED')
    guard()
  }
  function identity() {
    guardWrite()
    const capturedKey = key.value
    const captured = { address: wallet.address.value, chainId: chainId.value, revision: wallet.session.value.revision }
    return {
      ...captured,
      assert() {
        guardWrite()
        if (key.value !== capturedKey || wallet.session.value.revision !== captured.revision || wallet.address.value !== captured.address || chainId.value !== captured.chainId) throw appError('SESSION_CHANGED')
      },
    }
  }
  return { wallet, chainId, network, deployment, kind, reason, ready, writeReady, key, guard, guardWrite, client, identity, businessNetworks, defaultNetwork }
}
