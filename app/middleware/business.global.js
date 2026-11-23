export default defineNuxtRouteMiddleware(to => {
  const store = usePreferencesStore()
  if (/(^|\/)batch\//.test(to.path)) { store.business = 'batch'; return }
  if (to.params.orderId) { store.business = 'single'; return }
  if (to.query.business === 'batch' || to.query.business === 'single') { store.business = to.query.business; return }
  if (store.business === 'batch') return navigateTo({ path: to.path, query: { ...to.query, business: 'batch' }, hash: to.hash }, { replace: true })
})
