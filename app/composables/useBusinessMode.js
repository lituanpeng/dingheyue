export function useBusinessMode() {
  const store = usePreferencesStore()
  const route = useRoute()
  const localePath = useLocalePath()
  const getRouteBaseName = useRouteBaseName()
  const isBatchRoute = computed(() => /(^|\/)batch\//.test(route.path))
  const mode = computed(() => isBatchRoute.value ? 'batch' : route.params.orderId ? 'single' : route.query.business === 'batch' ? 'batch' : 'single')
  const isBatch = computed(() => mode.value === 'batch')
  const path = (value, kind = mode.value) => ({ path: value, query: kind === 'batch' ? { business: 'batch' } : {} })
  async function select(value) {
    if (!['single', 'batch'].includes(value) || value === mode.value) return
    store.business = value
    const base = getRouteBaseName(route)
    const target = route.params.orderId || isBatchRoute.value ? '/orders' : base === 'orders-new' ? '/orders/new' : base === 'account' ? '/account' : base === 'guide' ? '/guide' : base === 'orders' ? '/orders' : '/'
    await navigateTo(localePath(path(target, value)))
  }
  return { mode, isBatch, isBatchRoute, path, select }
}
