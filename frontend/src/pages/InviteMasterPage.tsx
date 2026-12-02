import { Navigate } from 'react-router-dom'
import { useCabinet } from '@/shared/lib/cabinet'
import { PageLoading } from '@/shared/ui/PageLoading'

/** Deep-link: invite UI lives in StaffPage modal (`?invite=1`). */
export function InviteMasterPage() {
  const cabinet = useCabinet()
  if (!cabinet.ready) return <PageLoading />
  return <Navigate to="/staff?invite=1" replace />
}
