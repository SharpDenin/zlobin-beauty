import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useEffect, useMemo, useRef, useState } from 'react'
import { apiRequest, ApiError } from '@/shared/api/client'
import { userError } from '@/shared/lib/app-error'
import { useAuth } from '@/features/auth/AuthProvider'
import { formatMoney } from '@/shared/lib/money'
import { masterProfessionLabel } from '@/shared/lib/profession-types'
import { formatDualTime, formatLocalInTimezone, formatRangeInTimezone } from '@/shared/lib/time'
import { resolveServiceTimezone } from '@/shared/lib/service-timezone'
import { MediaImage } from '@/shared/ui/MediaImage'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import { EmptyState } from '@/shared/ui/EmptyState'
import { useToast } from '@/shared/ui/Toast'
import { useMobileLayout } from '@/shared/ui/useMobileLayout'
import { useMessenger } from '@/features/messenger/MessengerProvider'
import { MobileBooking } from '@/pages/MobileBooking'
import { MultiServiceBookingDialog, type BookedVisitLeg } from '@/pages/MultiServiceBookingDialog'
import { appointmentStatusLabel } from '@/shared/lib/status'
import { canJoinMultiService } from '@/pages/visit-plan-helpers'
import {
  PortfolioCategoryChips,
  PortfolioGrid,
  PortfolioViewer,
} from '@/features/portfolio/PortfolioUI'
import {
  collectPortfolioCategories,
  filterPortfolioByCategory,
  teaserPortfolio,
  type PortfolioListResponse,
} from '@/features/portfolio/types'
import '@/features/master-profile/master-profile.css'
import '@/features/portfolio/portfolio.css'
import '@/features/media-cards/media-cards.css'

type BookingMode = 'flexible' | 'fixed_window'

type Service = {
  id: string
  name: string
  category: string
  duration_minutes: number
  price_minor: number
  price_display: string
  currency?: string
  description?: string
  booking_mode?: BookingMode | string
  photo_media_id?: string | null
}

type MasterDetails = {
  master: {
    id: string
    user_id: string
    display_name: string
    bio: string
    city: string
    specializations: string[]
    work_type?: string
    profession_types?: { id: string; slug: string; name: string }[]
    photo_media_id?: string | null
    organization_id?: string
    branch_id?: string | null
    experience_years?: number
    rating_avg?: number
    rating_count?: number
  }
  services: Service[]
}

type Slot = { starts_at: string; ends_at: string }
type BusyBlock = { starts_at: string; ends_at: string; kind?: string }
type SlotsResponse = { items: Slot[]; busy?: BusyBlock[]; timezone?: string }

type Occurrence = {
  id: string
  service_id: string
  starts_at: string
  ends_at: string
  timezone: string
  capacity: number
  booked_count: number
  remaining: number
  status: string
  title?: string
}

type BookedAppointment = {
  id: string
  status?: string
  starts_at?: string
  ends_at?: string
  location_name?: string
  location_city?: string
  location_address?: string
  location_timezone?: string
  booking_mode?: string
}

type Review = {
  id: string
  master_rating: number
  result_rating: number
  comment: string
  created_at: string
}

const FLEX_STEPS = ['Услуга', 'Дата', 'Время', 'Итого'] as const
const FIXED_STEPS = ['Услуга', 'Сеанс', 'Итого'] as const

function bookingModeLabel(mode?: string) {
  return mode === 'fixed_window' ? 'Фиксированное окно' : 'Гибкая запись'
}

function ymdLocalParts(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function nextOpenBookingDate(from = new Date()): string {
  const d = new Date(from)
  d.setHours(12, 0, 0, 0)
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1)
  return ymdLocalParts(d)
}

/** Nearby bookable civil dates — never use toISOString().slice(0,10) (UTC day shift). */
function nearbyDates(centerISO: string, span = 7): string[] {
  const base = new Date(`${centerISO}T12:00:00`)
  const out: string[] = []
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  for (let i = -1; i < span + 6; i++) {
    const d = new Date(base)
    d.setDate(base.getDate() + i)
    d.setHours(12, 0, 0, 0)
    if (d < today) continue
    if (d.getDay() === 0 || d.getDay() === 6) continue
    out.push(ymdLocalParts(d))
    if (out.length >= span) break
  }
  while (out.length < span) {
    const last = out[out.length - 1] ? new Date(`${out[out.length - 1]}T12:00:00`) : new Date()
    last.setDate(last.getDate() + 1)
    last.setHours(12, 0, 0, 0)
    if (last.getDay() === 0 || last.getDay() === 6) continue
    out.push(ymdLocalParts(last))
  }
  return out.slice(0, span)
}

function ratingDistribution(reviews: Review[]): number[] {
  const counts = [0, 0, 0, 0, 0]
  for (const r of reviews) {
    const star = Math.min(5, Math.max(1, Math.round(r.master_rating)))
    counts[5 - star] += 1
  }
  return counts
}

export function MasterPage() {
  const { id } = useParams()
  const [searchParams, setSearchParams] = useSearchParams()
  const { accessToken, user } = useAuth()
  const messenger = useMessenger()
  const qc = useQueryClient()
  const toast = useToast()
  const [step, setStep] = useState(0)
  const [serviceId, setServiceId] = useState<string>('')
  const [date, setDate] = useState(() => nextOpenBookingDate())
  const [slot, setSlot] = useState<string>('')
  const [occurrenceId, setOccurrenceId] = useState<string>('')
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const [booked, setBooked] = useState<BookedAppointment | null>(null)
  const [bookedLegs, setBookedLegs] = useState<BookedVisitLeg[]>([])
  const [multiOpen, setMultiOpen] = useState(false)
  const [aboutExpanded, setAboutExpanded] = useState(false)
  const [portfolioCategory, setPortfolioCategory] = useState('Все')
  const [serviceCategory, setServiceCategory] = useState('Все')
  const [viewerOpen, setViewerOpen] = useState(false)
  const [viewerIndex, setViewerIndex] = useState(0)
  const [bookingFocus, setBookingFocus] = useState(false)
  const [serviceDeepLinkHandled, setServiceDeepLinkHandled] = useState(false)
  const [bookedForOther, setBookedForOther] = useState(false)
  const [bookedForNote, setBookedForNote] = useState('')
  const compact = useMobileLayout()
  const idempotencyKeyRef = useRef<string | null>(null)

  const masterQuery = useQuery({
    queryKey: ['master', id],
    queryFn: () => apiRequest<MasterDetails>(`/v1/masters/${id}`),
    enabled: Boolean(id),
  })

  const selectedService = useMemo(
    () => masterQuery.data?.services.find((s) => s.id === serviceId),
    [masterQuery.data, serviceId],
  )

  const syncServiceParam = (nextId: string) => {
    const next = new URLSearchParams(searchParams)
    if (nextId) next.set('service', nextId)
    else next.delete('service')
    setSearchParams(next, { replace: true })
  }

  useEffect(() => {
    setServiceDeepLinkHandled(false)
    setServiceId('')
    setStep(0)
    setDone(false)
    setBooked(null)
    setBookedLegs([])
    setBookedForOther(false)
    setBookedForNote('')
    idempotencyKeyRef.current = null
  }, [id])

  useEffect(() => {
    if (!masterQuery.data || serviceDeepLinkHandled) return
    const fromUrl = (searchParams.get('service') || searchParams.get('serviceId') || '').trim()
    if (!fromUrl) {
      setServiceDeepLinkHandled(true)
      return
    }
    const match = masterQuery.data.services.find((s) => s.id === fromUrl)
    if (!match) {
      const msg = 'Эта услуга не принадлежит выбранному мастеру.'
      setError(msg)
      toast.error(msg)
      const next = new URLSearchParams(searchParams)
      next.delete('service')
      next.delete('serviceId')
      setSearchParams(next, { replace: true })
      setServiceDeepLinkHandled(true)
      return
    }
    setServiceId(match.id)
    setSlot('')
    setOccurrenceId('')
    setError(null)
    setStep(1)
    setBookingFocus(true)
    setServiceDeepLinkHandled(true)
    if (searchParams.get('service') !== match.id || searchParams.has('serviceId')) {
      const next = new URLSearchParams(searchParams)
      next.set('service', match.id)
      next.delete('serviceId')
      setSearchParams(next, { replace: true })
    }
    if (!compact) {
      requestAnimationFrame(() => {
        document.getElementById('mp-booking')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      })
    }
  }, [compact, masterQuery.data, searchParams, serviceDeepLinkHandled, toast, setSearchParams])

  const isFixed = selectedService?.booking_mode === 'fixed_window'
  const steps = isFixed ? FIXED_STEPS : FLEX_STEPS

  const slotsQuery = useQuery({
    queryKey: ['slots', masterQuery.data?.master.user_id, date, selectedService?.duration_minutes],
    queryFn: () =>
      apiRequest<SlotsResponse>(
        `/v1/masters/${masterQuery.data!.master.user_id}/slots?date=${date}&duration_minutes=${selectedService!.duration_minutes}`,
      ),
    enabled: Boolean(masterQuery.data?.master.user_id && selectedService && !isFixed && (step >= 2 || bookingFocus || (compact && step >= 1))),
  })

  const branchId = masterQuery.data?.master.branch_id
  const bookingBranch = useQuery({
    queryKey: ['booking-branch', branchId],
    queryFn: () => apiRequest<{ name: string; city: string; address_line: string; timezone?: string }>(`/v1/branches/${encodeURIComponent(branchId!)}`),
    enabled: compact && Boolean(branchId && selectedService && step >= 1),
    retry: false,
  })

  const occurrencesQuery = useQuery({
    queryKey: ['service-occurrences', serviceId],
    queryFn: () => apiRequest<{ items: Occurrence[] }>(`/v1/services/${serviceId}/occurrences`),
    enabled: Boolean(serviceId && isFixed && step >= 1),
  })

  const selectedOccurrence = useMemo(
    () => occurrencesQuery.data?.items.find((o) => o.id === occurrenceId),
    [occurrencesQuery.data, occurrenceId],
  )

  const reviewsQuery = useQuery({
    queryKey: ['master-reviews', masterQuery.data?.master.user_id],
    queryFn: () =>
      apiRequest<{ items: Review[] }>(`/v1/masters/${masterQuery.data!.master.user_id}/reviews`),
    enabled: Boolean(masterQuery.data?.master.user_id),
  })

  const portfolioQuery = useQuery({
    queryKey: ['master-portfolio', id],
    queryFn: () => apiRequest<PortfolioListResponse>(`/v1/masters/${id}/portfolio`),
    enabled: Boolean(id),
  })

  const book = useMutation({
    mutationFn: async () => {
      if (!accessToken) throw new ApiError('Требуется вход', 'unauthorized', 401)
      const masterId = masterQuery.data?.master.id || id
      if (!masterId) throw new ApiError('Мастер не найден', 'master_unavailable', 404)
      if (!idempotencyKeyRef.current) {
        idempotencyKeyRef.current = crypto.randomUUID()
      }
      if (bookedForOther && !bookedForNote.trim()) {
        throw new ApiError('Укажите, кого записываете', 'validation_error', 400)
      }
      const body = isFixed
        ? {
            master_id: masterId,
            service_id: serviceId,
            occurrence_id: occurrenceId,
            starts_at: selectedOccurrence!.starts_at,
            booked_for_other: bookedForOther,
            booked_for_note: bookedForOther ? bookedForNote.trim() : undefined,
          }
        : {
            master_id: masterId,
            service_id: serviceId,
            starts_at: slot,
            booked_for_other: bookedForOther,
            booked_for_note: bookedForOther ? bookedForNote.trim() : undefined,
          }
      return apiRequest<BookedAppointment>('/v1/appointments', {
        token: accessToken,
        body,
        idempotencyKey: idempotencyKeyRef.current,
      })
    },
    onSuccess: async (res) => {
      idempotencyKeyRef.current = null
      const confirmed = res.status === 'confirmed'
      setMessage(confirmed ? 'Запись подтверждена автоматически' : 'Запись создана и ожидает подтверждения мастера')
      setError(null)
      setBooked(res)
      setDone(true)
      toast.success(confirmed ? 'Запись подтверждена' : 'Запись отправлена мастеру')
      await qc.invalidateQueries({ queryKey: ['appointments'] })
      await qc.invalidateQueries({ queryKey: ['slots'] })
      await qc.invalidateQueries({ queryKey: ['service-occurrences'] })
    },
    onError: (e) => {
      const msg = userError(e, 'Не удалось создать запись')
      setMessage(null)
      setError(msg)
      toast.error(msg)
      // Keep the same idempotency key on conflict/network so retry cannot duplicate
      // a successful first attempt. Rotate only when the client must pick a new slot.
      const code = (e as { code?: string } | null)?.code
      if (code === 'appointment_time_conflict' || code === 'occurrence_unavailable' || code === 'occurrence_full') {
        idempotencyKeyRef.current = null
        setSlot('')
        setOccurrenceId('')
        if (!isFixed) setStep(2)
        else setStep(1)
      }
    },
  })

  const portfolioItems = portfolioQuery.data?.items ?? []
  const portfolioCategories = useMemo(() => collectPortfolioCategories(portfolioItems), [portfolioItems])
  const filteredPortfolio = useMemo(
    () => filterPortfolioByCategory(portfolioItems, portfolioCategory),
    [portfolioItems, portfolioCategory],
  )

  const reviews = reviewsQuery.data?.items ?? []
  const dist = useMemo(() => ratingDistribution(reviews), [reviews])

  if (masterQuery.isLoading) return <div className="page state-box">Загрузка профиля…</div>
  if (masterQuery.isError) {
    return (
      <main className="page">
        <ErrorBanner error={masterQuery.error} fallbackTitle="Не удалось открыть профиль мастера" />
      </main>
    )
  }
  if (!masterQuery.data) {
    return (
      <main className="page">
        <EmptyState title="Мастер не найден" text="Профиль недоступен или больше не опубликован." />
      </main>
    )
  }

  const { master, services } = masterQuery.data
  const ratingAvg = master.rating_avg ?? 0
  const ratingCount = master.rating_count ?? 0
  const experienceYears = master.experience_years ?? 0
  const isSelf = Boolean(user?.id && master.user_id === user.id)

  const summaryStartsAt = isFixed ? selectedOccurrence?.starts_at : slot
  const summaryEndsAt = summaryStartsAt && selectedService
    ? new Date(new Date(summaryStartsAt).getTime() + selectedService.duration_minutes * 60_000).toISOString()
    : null
  const summaryTz = selectedOccurrence?.timezone || booked?.location_timezone || slotsQuery.data?.timezone || resolveServiceTimezone(undefined, master.city)
  const summaryAddress = booked?.location_address
  const confirmStep = isFixed ? 2 : 3
  const canConfirm = !isSelf && (isFixed ? Boolean(occurrenceId && selectedOccurrence) : Boolean(slot))
  const busyBlocks = slotsQuery.data?.busy ?? []
  const slotsTz = resolveServiceTimezone(slotsQuery.data?.timezone, master.city)

  function scrollToBooking() {
    if (isSelf) return
    setBookingFocus(true)
    setStep(0)
    document.getElementById('mp-booking')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  function selectSlot(startsAt: string) {
    if (slot !== startsAt) idempotencyKeyRef.current = null
    setSlot(startsAt)
    setError(null)
    setStep(3)
  }

  function selectOccurrence(oid: string) {
    if (occurrenceId !== oid) idempotencyKeyRef.current = null
    setOccurrenceId(oid)
    setError(null)
    setStep(2)
  }

  function starsLabel(n: number) {
    const full = Math.max(0, Math.min(5, Math.round(n)))
    return '★'.repeat(full) + '☆'.repeat(5 - full)
  }

  const multiBooking = !isSelf && selectedService && master.organization_id && (
    <MultiServiceBookingDialog
      open={multiOpen}
      onClose={() => setMultiOpen(false)}
      token={accessToken}
      organizationId={master.organization_id}
      firstService={selectedService}
      onSuccess={(items) => {
        setDone(true)
        setBookedLegs(items)
        setMessage('Визит из двух услуг создан')
      }}
    />
  )

  if (compact && done && bookedLegs.length > 0) {
    return (
      <main className="saloni-mobile-screen">
        <div className="saloni-mobile-body">
          <h1>Визит из двух услуг создан</h1>
          {bookedLegs.map((leg) => (
            <section className="saloni-summary" key={leg.id}>
              <h2>{leg.service_name || 'Услуга'}</h2>
              {leg.starts_at && <p>{formatDualTime(leg.starts_at, resolveServiceTimezone(leg.location_timezone), { withDate: true })}</p>}
              {leg.status && <p role="status">{leg.status === 'pending_confirmation' ? 'Ожидает подтверждения мастера' : appointmentStatusLabel(leg.status)}</p>}
            </section>
          ))}
        </div>
        <footer className="saloni-actions"><Link className="saloni-control saloni-control--primary" to="/my-appointments">Мои записи</Link></footer>
      </main>
    )
  }

  if (compact && !isSelf && selectedService && (step >= 1 || done) && (!done || booked)) {
    const stage = done ? 'result' : step === confirmStep ? 'review' : 'time'
    const timeStep = isFixed ? 1 : 2
    const locationUnverified = isFixed || ['mobile_service', 'mobile_master'].includes(master.work_type || '')
    const selectableOccurrence = selectedOccurrence?.status === 'scheduled' && selectedOccurrence.remaining > 0
      ? selectedOccurrence : null
    const selection = done && booked?.starts_at && booked.ends_at
      ? { starts_at: booked.starts_at, ends_at: booked.ends_at }
      : isFixed ? (stage === 'time' ? selectableOccurrence : selectedOccurrence) : slotsQuery.data?.items.find((item) => item.starts_at === slot)
        ?? (stage !== 'time' && summaryStartsAt && summaryEndsAt ? { starts_at: summaryStartsAt, ends_at: summaryEndsAt } : null)
    return (
      <>
        <MobileBooking
          stage={stage}
          service={selectedService}
          master={master.display_name}
          city={booked?.location_city || bookingBranch.data?.city || master.city}
          branch={booked?.location_name || bookingBranch.data?.name}
          address={summaryAddress || (locationUnverified ? undefined : bookingBranch.data?.address_line)}
          locationHint={locationUnverified && !summaryAddress ? 'Точный адрес не указан' : undefined}
          fixed={isFixed}
          date={date}
          dates={nearbyDates(date)}
          earliestDate={ymdLocalParts(new Date())}
          timezone={booked?.location_timezone || selectedOccurrence?.timezone || slotsQuery.data?.timezone || bookingBranch.data?.timezone || slotsTz}
          selectionId={isFixed ? occurrenceId : slot}
          selection={selection}
          slots={slotsQuery.data?.items ?? []}
          busy={busyBlocks}
          sessions={occurrencesQuery.data?.items ?? []}
          loading={isFixed ? occurrencesQuery.isLoading : slotsQuery.isLoading}
          availabilityError={isFixed
            ? occurrencesQuery.isError ? userError(occurrencesQuery.error, 'Не удалось загрузить сеансы') : undefined
            : slotsQuery.isError ? userError(slotsQuery.error, 'Не удалось получить свободное время') : undefined}
          submissionError={error}
          forOther={bookedForOther}
          note={bookedForNote}
          saving={book.isPending}
          result={booked}
          resultMessage={message}
          onBack={() => {
            setError(null)
            if (stage === 'review') setStep(timeStep)
            else {
              setStep(0)
              requestAnimationFrame(() => document.getElementById('mp-booking')?.scrollIntoView({ block: 'start' }))
            }
          }}
          onDate={(next) => {
            if (next === date) return
            idempotencyKeyRef.current = null
            setDate(next)
            setSlot('')
            setError(null)
          }}
          onSelect={(next) => {
            if (next !== (isFixed ? occurrenceId : slot)) idempotencyKeyRef.current = null
            if (isFixed) setOccurrenceId(next)
            else setSlot(next)
            setError(null)
          }}
          onReview={() => { if (selection) setStep(confirmStep) }}
          onForOther={(value) => {
            setBookedForOther(value)
            if (!value) setBookedForNote('')
          }}
          onNote={setBookedForNote}
          onSubmit={() => book.mutate()}
          alternate={accessToken && canJoinMultiService(selectedService) && master.organization_id && !isFixed && (
            <button type="button" className="saloni-control" data-testid="add-second-service" onClick={() => setMultiOpen(true)}>
              Добавить вторую услугу
            </button>
          )}
        />
        {multiBooking}
      </>
    )
  }

  if (done) {
    return (
      <main className="page stack">
        <div className="empty-state">
          <h2>Запись отправлена</h2>
          <p>{message}</p>
          {selectedService && summaryStartsAt && (
            <p>
              {selectedService.name}
              {' · '}
              {formatDualTime(summaryStartsAt, summaryTz, { withDate: true })}
            </p>
          )}
          {(summaryAddress || booked?.location_city) && (
            <p className="muted">
              {[booked?.location_name, booked?.location_city, booked?.location_address].filter(Boolean).join(' · ')}
            </p>
          )}
          <div className="row">
            <Link className="btn btn-primary" to="/my-appointments">Мои записи</Link>
            <Link className="btn btn-secondary" to="/">На главную</Link>
          </div>
        </div>
      </main>
    )
  }

  const dates = nearbyDates(date)

  const roleLabels = master.profession_types?.length
    ? master.profession_types.map((t) => t.name)
    : [masterProfessionLabel(master, 'Красота и уход')]
  const serviceCategorySet = new Set<string>()
  for (const s of services) {
    const c = s.category?.trim()
    if (c) serviceCategorySet.add(c)
  }
  const serviceCategories = ['Все', ...Array.from(serviceCategorySet)]
  const filteredServices =
    serviceCategory === 'Все' ? services : services.filter((s) => s.category === serviceCategory)

  return (
    <main className="page mp-page">
      <section className="mp-hero" aria-label="Профиль мастера">
        <div className="mp-hero-photo">
          <MediaImage
            mediaId={master.photo_media_id}
            token={accessToken}
            alt={master.display_name}
            fallback={master.display_name.slice(0, 1)}
            variant="cover"
          />
          <span className="mp-verified" aria-hidden="true" title="Профиль">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
              <path d="M5 12.5 10 17l9-10" />
            </svg>
          </span>
        </div>
        <div className="mp-hero-body">
          <h1 className="mp-hero-name">{master.display_name}</h1>
          <p className="mp-hero-role">{roleLabels.join(' • ')}</p>
          {(master.specializations?.length ?? 0) > 0 && (
            <div className="chip-row mp-spec-chips" data-testid="master-public-specializations" role="list" aria-label="Специализации">
              {master.specializations!.map((tag) => (
                <span key={tag} className="chip badge-default" role="listitem">{tag}</span>
              ))}
            </div>
          )}
          <div className="mp-hero-meta">
            <div className="mp-hero-meta-row">
              {ratingCount > 0 && (
                <span className="mp-hero-rating">
                  <span className="mp-star" aria-hidden="true">★</span>
                  <strong>{ratingAvg.toFixed(1)}</strong>
                  <span>({ratingCount} {ratingCount === 1 ? 'отзыв' : 'отзывов'})</span>
                </span>
              )}
            </div>
            {master.city && (
              <div className="mp-hero-meta-row">
                <span className="mp-hero-loc">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                    <path d="M12 21s7-5.4 7-11a7 7 0 1 0-14 0c0 5.6 7 11 7 11z" />
                    <circle cx="12" cy="10" r="2.5" />
                  </svg>
                  {master.city}
                </span>
              </div>
            )}
          </div>
        </div>
        <div className="mp-hero-cta">
          {isSelf ? (
            <span className="badge badge-default mp-self-badge" data-testid="mp-self-badge">Это вы</span>
          ) : (
            <button className="btn btn-primary" type="button" onClick={scrollToBooking} data-testid="mp-hero-book">
              Записаться
            </button>
          )}
          {!isSelf && accessToken && (
            <Link
              className="btn btn-secondary"
              to={`/consultations?master=${master.user_id}`}
              data-testid="consult-master"
            >
              Консультация
            </Link>
          )}
          {!isSelf && accessToken && (
            <button
              className="btn btn-secondary mp-msg-btn"
              type="button"
              data-testid="write-master"
              aria-label="Написать"
              onClick={async () => {
                try {
                  await messenger.start({ type: 'client_master', master_user_id: master.user_id })
                } catch (e) {
                  setError(userError(e, 'Не удалось открыть переписку'))
                }
              }}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
                <path d="M4 6h16v10H7l-3 3V6z" strokeLinejoin="round" />
              </svg>
            </button>
          )}
        </div>
      </section>

      {(experienceYears > 0 || ratingCount > 0 || services.length > 0) && (
        <div className="mp-stats" aria-label="Показатели мастера">
          {experienceYears > 0 && (
            <div className="mp-stat">
              <strong>{experienceYears}</strong>
              <span>{experienceYears === 1 ? 'год опыта' : 'лет опыта'}</span>
            </div>
          )}
          {ratingCount > 0 && (
            <div className="mp-stat">
              <strong>{ratingAvg.toFixed(1)}</strong>
              <span>{ratingCount} отзывов</span>
            </div>
          )}
          {services.length > 0 && (
            <div className="mp-stat">
              <strong>{services.length}</strong>
              <span>услуг</span>
            </div>
          )}
        </div>
      )}

      {(master.bio?.trim().length ?? 0) > 0 && (
        <section className={`mp-about ${aboutExpanded ? '' : 'is-collapsed'}`.trim()}>
          <h2 className="mp-section-title">О мастере</h2>
          <p>{master.bio}</p>
          {master.bio.trim().length > 160 && (
            <button
              type="button"
              className="btn-link"
              onClick={() => setAboutExpanded((v) => !v)}
            >
              {aboutExpanded ? 'Свернуть' : 'Подробнее ›'}
            </button>
          )}
        </section>
      )}

      {portfolioItems.length > 0 && (
        <section className="stack">
          <div className="row between">
            <h2 className="mp-section-title">Портфолио</h2>
            {filteredPortfolio.length > 6 && (
              <button
                type="button"
                className="btn-link"
                onClick={() => {
                  setViewerIndex(0)
                  setViewerOpen(true)
                }}
              >
                Все работы
              </button>
            )}
          </div>
          <PortfolioCategoryChips
            categories={portfolioCategories}
            value={portfolioCategory}
            onChange={setPortfolioCategory}
          />
          <PortfolioGrid
            items={teaserPortfolio(filteredPortfolio, 6)}
            token={accessToken}
            onOpen={(index) => {
              setViewerIndex(index)
              setViewerOpen(true)
            }}
          />
        </section>
      )}

      <section id="mp-booking" className="stack">
        {error && step < confirmStep ? <ErrorBanner error={error} /> : null}
        <h2 className="mp-section-title">
          {step === 0 ? 'Услуги' : step === 1 && selectedService ? selectedService.name : 'Запись'}
        </h2>
        {isSelf ? (
          <div className="empty-state" data-testid="mp-self-booking-blocked">
            <h2>Это ваш профиль</h2>
            <p>Записаться к самому себе нельзя. Выберите другого мастера в поиске.</p>
          </div>
        ) : (
          <>
        <div className="wizard-steps" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
          {steps.map((label, idx) => (
            <div
              key={label}
              className={`wizard-step ${idx === step ? 'active' : ''} ${idx < step ? 'done' : ''}`.trim()}
            >
              {label}
            </div>
          ))}
        </div>

        {step === 0 && (
          <div className="stack">
            {services.length === 0 && <div className="state-box">Услуги пока не опубликованы</div>}
            {serviceCategories.length > 2 && (
              <div className="mp-service-filters" role="toolbar" aria-label="Категории услуг">
                {serviceCategories.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    className={`portfolio-chip ${serviceCategory === cat ? 'is-active' : ''}`}
                    aria-pressed={serviceCategory === cat}
                    onClick={() => setServiceCategory(cat)}
                  >
                    {cat}
                  </button>
                ))}
              </div>
            )}
            {filteredServices.map((s) => (
              <button
                key={s.id}
                type="button"
                className={`mp-service-row ${serviceId === s.id ? 'is-selected' : ''}`}
                data-testid="mp-service"
                onClick={() => {
                  if (serviceId !== s.id) idempotencyKeyRef.current = null
                  setServiceId(s.id)
                  syncServiceParam(s.id)
                  setSlot('')
                  setOccurrenceId('')
                  setError(null)
                  setStep(1)
                }}
              >
                <div className="mp-service-thumb">
                  <MediaImage
                    mediaId={s.photo_media_id}
                    token={accessToken}
                    alt={s.name}
                    fallback={s.name.slice(0, 2).toUpperCase()}
                    variant="cover"
                  />
                </div>
                <div className="mp-service-main">
                  <strong>{s.name}</strong>
                  <span className="mp-service-dur">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
                      <circle cx="12" cy="12" r="9" />
                      <path d="M12 7v5l3 2" strokeLinecap="round" />
                    </svg>
                    от {s.duration_minutes} мин
                  </span>
                </div>
                <span className="mp-service-price">
                  {s.price_display || formatMoney(s.price_minor)}
                  <span className="mp-service-chevron" aria-hidden>›</span>
                </span>
              </button>
            ))}
          </div>
        )}

        {!isFixed && step === 1 && selectedService && (
          <div className="stack">
            <article className="mp-service-detail">
              <div className="mp-service-detail-hero">
                <MediaImage
                  mediaId={selectedService.photo_media_id}
                  token={accessToken}
                  alt={selectedService.name}
                  fallback={selectedService.name.slice(0, 2).toUpperCase()}
                  variant="cover"
                />
              </div>
              <div className="mp-service-detail-body">
                <h2>{selectedService.name}</h2>
                <div className="mp-service-detail-meta">
                  <span>{selectedService.price_display || formatMoney(selectedService.price_minor)}</span>
                  <span className="mp-service-dur">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
                      <circle cx="12" cy="12" r="9" />
                      <path d="M12 7v5l3 2" strokeLinecap="round" />
                    </svg>
                    от {selectedService.duration_minutes} мин
                  </span>
                </div>
                {selectedService.description && (
                  <p className="mp-service-detail-desc">{selectedService.description}</p>
                )}
                <div className="mp-service-benefits" aria-hidden="true">
                  <div className="mp-service-benefit">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                      <path d="M4 9h16v10H4zM8 9V7a4 4 0 0 1 8 0v2" strokeLinejoin="round" />
                    </svg>
                    <span>Проф. материалы</span>
                  </div>
                  <div className="mp-service-benefit">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                      <circle cx="12" cy="8" r="3.5" />
                      <path d="M5 19a7 7 0 0 1 14 0" strokeLinecap="round" />
                    </svg>
                    <span>Индивидуальный подход</span>
                  </div>
                  <div className="mp-service-benefit">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                      <path d="M12 3 4 6v6c0 5 3.5 8.5 8 9 4.5-.5 8-4 8-9V6l-8-3z" strokeLinejoin="round" />
                      <path d="m9 12 2 2 4-4" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <span>Гарантия результата</span>
                  </div>
                </div>
              </div>
            </article>
            <p className="mp-schedule-hint">Выберите дату</p>
            <div className="mp-date-strip" role="listbox" aria-label="Дата">
              {dates.map((d) => {
                const dt = new Date(`${d}T12:00:00`)
                const weekday = dt.toLocaleDateString('ru-RU', { weekday: 'short' })
                return (
                  <button
                    key={d}
                    type="button"
                    role="option"
                    aria-selected={date === d}
                    className={`mp-date-chip ${date === d ? 'is-active' : ''}`}
                    data-testid="mp-date"
                    onClick={() => { setDate(d); setSlot(''); setStep(2) }}
                  >
                    <span>{weekday}</span>
                    <strong>{dt.getDate()}</strong>
                  </button>
                )
              })}
            </div>
            <div className="field">
              <label htmlFor="date">Или выберите день</label>
              <input
                id="date"
                type="date"
                value={date}
                min={new Date().toISOString().slice(0, 10)}
                onChange={(e) => { setDate(e.target.value); setSlot('') }}
              />
            </div>
            <div className="row">
              <button className="btn btn-secondary" type="button" onClick={() => setStep(0)}>Назад</button>
              <button className="btn btn-primary" type="button" onClick={() => setStep(2)}>К времени</button>
            </div>
            {accessToken && selectedService && canJoinMultiService(selectedService) && master.organization_id && (
              <button
                className="btn btn-secondary"
                type="button"
                data-testid="add-second-service"
                onClick={() => setMultiOpen(true)}
              >
                Добавить вторую услугу
              </button>
            )}
          </div>
        )}

        {!isFixed && step === 2 && (
          <div className="stack">
            {slotsQuery.isLoading && <div className="state-box">Загрузка слотов…</div>}
            {slotsQuery.isError && <ErrorBanner error={slotsQuery.error} fallbackTitle="Не удалось получить свободное время" />}
            {slotsQuery.data && slotsQuery.data.items.length === 0 && (
              <div className="empty-state" data-testid="mp-slots-empty">
                <h2>Нет свободных окон</h2>
                <p>
                  На {new Date(`${date}T12:00:00`).toLocaleDateString('ru-RU', {
                    weekday: 'long',
                    day: 'numeric',
                    month: 'long',
                  })}{' '}
                  у мастера нет свободного времени для «{selectedService?.name ?? 'услуги'}»
                  {selectedService ? ` (${selectedService.duration_minutes} мин)` : ''}.
                </p>
                <button
                  className="btn btn-secondary"
                  type="button"
                  data-testid="mp-slots-pick-date"
                  onClick={() => { setSlot(''); setStep(1) }}
                >
                  Выбрать другую дату
                </button>
              </div>
            )}
            {slotsQuery.data && (slotsQuery.data.items.length > 0 || busyBlocks.length > 0) && (
              <p className="mp-schedule-hint">
                Расписание на{' '}
                {new Date(`${date}T12:00:00`).toLocaleDateString('ru-RU', {
                  weekday: 'long',
                  day: 'numeric',
                  month: 'long',
                })}
                {selectedService ? ` · услуга ${selectedService.duration_minutes} мин` : ''}
              </p>
            )}
            {busyBlocks.length > 0 && (
              <div className="mp-day-busy" data-testid="mp-day-busy" aria-label="Занятые интервалы">
                <p className="muted caption">Занято (без деталей чужих записей)</p>
                <ul className="mp-day-busy-list">
                  {busyBlocks.map((b) => {
                    const from = formatLocalInTimezone(b.starts_at, slotsTz)
                    const to = formatLocalInTimezone(b.ends_at, slotsTz)
                    return (
                      <li key={`${b.starts_at}-${b.ends_at}`} className="mp-day-busy-item" data-testid="mp-busy-block">
                        <span>{from}–{to}</span>
                        <span className="badge badge-default">Занято</span>
                      </li>
                    )
                  })}
                </ul>
              </div>
            )}
            <div className="slot-grid mp-slot-grid" data-testid="mp-slot-grid">
              {slotsQuery.data?.items.map((s) => {
                const label = formatLocalInTimezone(s.starts_at, slotsTz)
                return (
                  <button
                    key={s.starts_at}
                    type="button"
                    className={`slot ${slot === s.starts_at ? 'active' : ''}`}
                    data-testid="mp-slot"
                    onClick={() => selectSlot(s.starts_at)}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
            <div className="row">
              <button className="btn btn-secondary" type="button" onClick={() => setStep(1)}>Назад</button>
              <button className="btn btn-primary" type="button" disabled={!slot} onClick={() => setStep(3)}>К подтверждению</button>
            </div>
          </div>
        )}

        {isFixed && step === 1 && (
          <div className="stack">
            {occurrencesQuery.isLoading && <div className="skeleton skeleton-card" />}
            {occurrencesQuery.isError && <ErrorBanner error={occurrencesQuery.error} fallbackTitle="Не удалось загрузить сеансы" />}
            {occurrencesQuery.data && occurrencesQuery.data.items.filter((o) => o.status === 'scheduled' && o.remaining > 0).length === 0 && (
              <div className="empty-state">
                <h2>Нет доступных сеансов</h2>
                <p>Мастер ещё не открыл окна для этой услуги.</p>
              </div>
            )}
            <div className="list">
              {occurrencesQuery.data?.items
                .filter((o) => o.status !== 'cancelled')
                .map((o) => {
                  const disabled = o.status !== 'scheduled' || o.remaining <= 0
                  return (
                    <button
                      key={o.id}
                      type="button"
                      className={`occurrence-card ${occurrenceId === o.id ? 'selected' : ''}`}
                      disabled={disabled}
                      onClick={() => selectOccurrence(o.id)}
                    >
                      <div className="row between">
                        <strong>{o.title || 'Сеанс'}</strong>
                        <span className="badge badge-default">мест: {o.remaining}</span>
                      </div>
                      <p>{formatRangeInTimezone(o.starts_at, o.ends_at, o.timezone)}</p>
                      <p className="muted">{formatDualTime(o.starts_at, o.timezone)}</p>
                    </button>
                  )
                })}
            </div>
            <div className="row">
              <button className="btn btn-secondary" type="button" onClick={() => setStep(0)}>Назад</button>
              <button className="btn btn-primary" type="button" disabled={!occurrenceId} onClick={() => setStep(2)}>
                К подтверждению
              </button>
            </div>
          </div>
        )}

        {step === confirmStep && selectedService && summaryStartsAt && (
          <div className="stack">
            <article className="booking-summary">
              <h3>Итого</h3>
              <dl>
                <div>
                  <dt>Клиент</dt>
                  <dd>{user?.display_name || user?.email || 'Вы'}</dd>
                </div>
                <div>
                  <dt>Мастер</dt>
                  <dd>{master.display_name}</dd>
                </div>
                <div>
                  <dt>Услуга</dt>
                  <dd>{selectedService.name}</dd>
                </div>
                <div>
                  <dt>Город</dt>
                  <dd>{master.city}</dd>
                </div>
                {summaryAddress && (
                  <div>
                    <dt>Адрес</dt>
                    <dd>{summaryAddress}</dd>
                  </div>
                )}
                <div>
                  <dt>Время</dt>
                  <dd>
                    {summaryEndsAt
                      ? formatRangeInTimezone(summaryStartsAt, summaryEndsAt, summaryTz)
                      : formatDualTime(summaryStartsAt, summaryTz, { withDate: true })}
                  </dd>
                </div>
                <div>
                  <dt>Длительность</dt>
                  <dd>{selectedService.duration_minutes} мин</dd>
                </div>
                <div>
                  <dt>Цена</dt>
                  <dd>{selectedService.price_display || formatMoney(selectedService.price_minor)}</dd>
                </div>
                <div>
                  <dt>Тип записи</dt>
                  <dd>{bookingModeLabel(selectedService.booking_mode)}</dd>
                </div>
              </dl>
            </article>
            <label className="field-check" data-testid="booked-for-other">
              <input
                type="checkbox"
                checked={bookedForOther}
                onChange={(e) => {
                  setBookedForOther(e.target.checked)
                  if (!e.target.checked) setBookedForNote('')
                }}
              />
              <span>Записываю не себя</span>
            </label>
            {bookedForOther && (
              <div className="field">
                <label htmlFor="booked-for-note">Кого записываете</label>
                <input
                  id="booked-for-note"
                  data-testid="booked-for-note"
                  value={bookedForNote}
                  onChange={(e) => setBookedForNote(e.target.value)}
                  placeholder="Имя или комментарий"
                  required
                />
              </div>
            )}
            {error && <ErrorBanner error={error} />}
            <div className="row">
              <button className="btn btn-secondary" type="button" onClick={() => setStep(isFixed ? 1 : 2)}>Назад</button>
              <button
                className="btn btn-primary"
                type="button"
                disabled={!canConfirm || book.isPending || (bookedForOther && !bookedForNote.trim())}
                onClick={() => book.mutate()}
              >
                {book.isPending ? 'Создаём…' : 'Подтвердить запись'}
              </button>
            </div>
          </div>
        )}
          </>
        )}
      </section>

      {multiBooking}

      <section className="stack">
        <h2 className="mp-section-title">Отзывы</h2>
        {ratingCount > 0 && (
          <div className="mp-rating-header">
            <span className="mp-rating-num">{ratingAvg.toFixed(1)}</span>
            <div>
              <div className="mp-rating-stars" aria-hidden="true">{starsLabel(ratingAvg)}</div>
              <p className="muted caption">на основе {ratingCount} отзывов</p>
            </div>
          </div>
        )}
        {reviews.length > 0 && (
          <div className="mp-rating-bars">
            {dist.map((count, i) => {
              const star = 5 - i
              const pct = reviews.length ? Math.round((count / reviews.length) * 100) : 0
              return (
                <div key={star} className="mp-rating-bar-row">
                  <span>{star}</span>
                  <div className="mp-rating-bar-track">
                    <div className="mp-rating-bar-fill" style={{ width: `${pct}%` }} />
                  </div>
                  <span>{pct}%</span>
                </div>
              )
            })}
          </div>
        )}
        {reviewsQuery.data && reviews.length === 0 && (
          <div className="state-box">Пока нет опубликованных отзывов</div>
        )}
        <div className="stack-sm">
          {reviews.map((r, idx) => (
            <article key={r.id} className="mp-review">
              <div className="mp-review-avatar" aria-hidden="true">
                {['А', 'И', 'М', 'Е', 'К', 'О', 'С', 'Т'][idx % 8]}
              </div>
              <div>
                <div className="mp-review-head">
                  <div>
                    <strong>Клиент</strong>
                    <p className="muted">{new Date(r.created_at).toLocaleDateString('ru-RU')}</p>
                  </div>
                  <span className="mp-review-stars" aria-label={`Оценка ${r.master_rating} из 5`}>
                    {starsLabel(r.master_rating)}
                  </span>
                </div>
                {r.comment && <p className="mp-review-body">{r.comment}</p>}
              </div>
            </article>
          ))}
        </div>
      </section>

      <PortfolioViewer
        open={viewerOpen}
        items={filteredPortfolio}
        index={viewerIndex}
        token={accessToken}
        onClose={() => setViewerOpen(false)}
        onIndexChange={setViewerIndex}
      />
    </main>
  )
}
