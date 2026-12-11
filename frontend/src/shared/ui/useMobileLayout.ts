import { useSyncExternalStore } from 'react'

const query = '(max-width: 767px)'
function subscribe(onChange: () => void) {
  const media = globalThis.matchMedia?.(query)
  media?.addEventListener('change', onChange)
  return () => media?.removeEventListener('change', onChange)
}
function getSnapshot() {
  return globalThis.matchMedia?.(query).matches ?? false
}

export function useMobileLayout() {
  return useSyncExternalStore(subscribe, getSnapshot, () => false)
}
