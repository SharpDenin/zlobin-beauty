import { Navigate } from 'react-router-dom'
import { NotificationBubbles } from '@/features/notifications/NotificationBubbles'
import { OwnerStartPage } from '@/features/owner-home/OwnerStartPage'
import { RepPage } from '@/pages/RepPage'
import { SupplierHomePage } from '@/pages/SupplierHomePage'
import { useCabinet } from '@/shared/lib/cabinet'

/** The selected work context determines which start screen opens. */
export function HomePage() {
  const { kind } = useCabinet()
  if (kind === 'platform_admin') return <Navigate to="/admin" replace />
  if (kind === 'supplier' || kind === 'supplier_rep') {
    return <><NotificationBubbles />{kind === 'supplier' ? <SupplierHomePage /> : <RepPage />}</>
  }
  return <OwnerStartPage />
}
