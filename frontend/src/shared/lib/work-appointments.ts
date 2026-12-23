import { useQuery } from '@tanstack/react-query'
import { apiRequest } from '@/shared/api/client'

type WorkAppointment = {
  id: string
  service_name: string
  client_display_name?: string
  master_display_name?: string
  status: string
  starts_at: string
  branch_id?: string
  location_name?: string
  location_timezone?: string
  location_city?: string
  price_minor?: number
}

type WorkAppointments = {
  panel: 'pending' | 'archive'
  userId?: string
  token: string | null
  salon?: { organizationId: string; branchId: string }
  enabled?: boolean
}

/** The home counter and the work panel share a queue independent of the visible dates. */
export function useWorkAppointments({ panel, userId, token, salon, enabled = true }: WorkAppointments) {
  const archive = panel === 'archive'
  return useQuery({
    queryKey: ['appointments', 'work-panel', userId, panel, salon?.organizationId, salon?.branchId],
    queryFn: () => {
      if (archive || !salon) return apiRequest<{ items: WorkAppointment[] }>(
        `/v1/appointments/mine?role=master${archive ? '&hidden=1' : '&status=pending_confirmation'}`, { token },
      )
      const params = new URLSearchParams({
        organization_id: salon.organizationId,
        branch_id: salon.branchId,
        from: '0001-01-01T00:00:00Z',
        to: '9999-12-31T23:59:59Z',
        status: 'pending_confirmation',
      })
      return apiRequest<{ items: WorkAppointment[] }>(`/v1/calendar/appointments?${params}`, { token })
    },
    select: data => (data.items ?? [])
      .filter(item => archive || (item.status === 'pending_confirmation' && (!salon || item.branch_id === salon.branchId)))
      .sort((a, b) => archive ? Date.parse(b.starts_at) - Date.parse(a.starts_at) : Date.parse(a.starts_at) - Date.parse(b.starts_at)),
    enabled: Boolean(enabled && token && userId),
    retry: false,
  })
}
