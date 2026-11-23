const definition = {
  state: () => ({ scope: '', index: null, snapshots: {}, syncing: false, settingRange: false, refreshing: {}, phase: 'idle', error: '', volatile: false }),
  actions: {
    reset(scope) { this.$reset(); this.scope = scope },
    snapshot(order) { this.snapshots[order.entityKind ? order.entityKind + ':' + order.id : order.id.toLowerCase()] = order },
  },
}
export const useAccountStore = defineStore('account', definition)
export const useBatchAccountStore = defineStore('batch-account', definition)
