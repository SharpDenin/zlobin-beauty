import { useLocation, useNavigationType } from 'react-router-dom'
import { useEffect } from 'react'
import { trackNavHistory } from '@/shared/lib/nav-history'

/** Mount once under the router to count in-app PUSH/POP depth. */
export function NavHistoryTracker() {
  const location = useLocation()
  const navType = useNavigationType()

  useEffect(() => {
    trackNavHistory(navType, location.key)
  }, [location.key, navType])

  return null
}

/**
 * Visible back control removed — iOS gestures and Android system back use browser history.
 * Kept as a no-op export so call sites compile until fully cleaned up.
 */
export function BackButton(_props?: { force?: boolean; className?: string; label?: string }) {
  return null
}
