import { createContext, useContext, useMemo, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  hasMasterAccess,
  hasSupplierAccess,
  hasSupplierRepAccess,
  hasSystemAdmin,
  useAuth,
  type User,
} from '@/features/auth/AuthProvider'
import { apiRequest, ApiError } from '@/shared/api/client'
import { useMyOrgs, type OrgItem } from '@/shared/lib/commerce'
import { usePreference } from '@/shared/lib/preferences'
import { hasLegacyEmployeeFormat, uniqueCanonicalWorkTypes, workTypeLabel } from '@/shared/lib/work-types'

export type CabinetKind =
  | 'client'
  | 'private_master'
  | 'chair_master'
  | 'mobile_master'
  | 'salon_employee'
  | 'salon_owner'
  | 'chain_owner'
  | 'salon_admin'
  | 'supplier'
  | 'supplier_rep'
  | 'platform_admin'

export type NavLink = {
  to: string
  label: string
  end?: boolean
  /** Contextual routes that belong to this section without getting their own menu row. */
  alsoActive?: string[]
  /** Platform administration retains its existing groups. */
  children?: NavLink[]
}

/** Flat list of destinations (group roots + children) for route/guard audits. */
export function flattenNavLinks(links: NavLink[]): NavLink[] {
  const out: NavLink[] = []
  for (const l of links) {
    out.push({ to: l.to, label: l.label, end: l.end, alsoActive: l.alsoActive })
    if (l.children?.length) out.push(...flattenNavLinks(l.children))
  }
  return out
}

export function navHasPath(links: NavLink[], to: string): boolean {
  return flattenNavLinks(links).some((l) => l.to === to)
}

/** Top-level items only (groups count as one). */
export function topLevelNavCount(links: NavLink[]): number {
  return links.length
}

export type MasterProfile = {
  id?: string
  work_type?: string
  work_types?: string[]
  display_name?: string
  city?: string
  organization_id?: string
  branch_id?: string
}

/**
 * Orthogonal capability flags — independent of UI interaction mode and work formats.
 * Owner/admin *actions* require active membership. Legacy work_type / identity claims
 * only drive shell navigation (kind), never action gates in `can()`.
 */
export type UserCapabilities = {
  isClient: boolean
  isMaster: boolean
  /** Active membership role=owner — gates staff/reports/salon_settings. */
  isSalonOwner: boolean
  /** Active membership role=admin — gates admin actions. */
  isSalonAdmin: boolean
  isSalonMasterMember: boolean
  /** Two+ salons with active owner membership — org switcher. */
  isChainOps: boolean
  isSupplier: boolean
  isSupplierRep: boolean
  isPlatformAdmin: boolean
  /** Pre-migration work_type ownership codes — display shell only. */
  legacyOwnerShell: 'salon_owner' | 'chain_owner' | null
  /** Identity role salon_owner without (or before) membership sync — display shell only. */
  identityOwnerClaim: boolean
  workFormats: string[]
  hasLegacyEmployeeFormat: boolean
}

export type InteractionMode = 'master' | 'client'

export const INTERACTION_MODE_PREF_KEY = 'ui.interaction_mode'

export type CabinetFeature =
  | 'staff'
  | 'reports'
  | 'cosmetics'
  | 'knowledge'
  | 'shop'
  | 'warehouse'
  | 'team'
  | 'analytics'
  | 'calendar'
  | 'clients'
  | 'services'
  | 'location'
  | 'pickup_orders'
  | 'salon_settings'

type CabinetState = {
  kind: CabinetKind
  label: string
  workType?: string
  workTypes: string[]
  capabilities: UserCapabilities
  interactionMode: InteractionMode
  setInteractionMode: (mode: InteractionMode) => void
  canUseMasterMode: boolean
  master?: MasterProfile | null
  orgs: OrgItem[]
  selectedOrg: OrgItem | null
  selectedBranch: OrgItem['branches'][number] | null
  setSelectedOrgId: (id: string) => void
  setSelectedBranchId: (id: string) => void
  ready: boolean
  can: (feature: CabinetFeature) => boolean
  side: NavLink[]
}

const CabinetContext = createContext<CabinetState | null>(null)

const ORG_KEY = 'sx.selectedOrg'
const BRANCH_KEY = 'sx.selectedBranch'

function salonOrgs(orgs: OrgItem[]) {
  return orgs.filter((o) => o.organization.type !== 'supplier')
}

function hasOrgRole(orgs: OrgItem[], role: string) {
  return salonOrgs(orgs).some((o) => o.roles.map((r) => r.toLowerCase()).includes(role))
}

function ownedSalonCount(orgs: OrgItem[]) {
  return salonOrgs(orgs).filter((o) => o.roles.map((r) => r.toLowerCase()).includes('owner')).length
}

/** Soft legacy hint: ownership historically stored as work_type until data migration. */
export function legacyOwnershipFromWorkType(workType?: string): 'chain_owner' | 'salon_owner' | null {
  const wt = (workType || '').toLowerCase()
  if (wt === 'chain_owner') return 'chain_owner'
  if (wt === 'owner' || wt === 'salon_owner') return 'salon_owner'
  return null
}

export function resolveCapabilities(
  user: User | null | undefined,
  orgs: OrgItem[] = [],
  master?: MasterProfile | null,
): UserCapabilities {
  const formats = uniqueCanonicalWorkTypes(
    master?.work_types?.length
      ? master.work_types
      : master?.work_type
        ? [master.work_type]
        : [],
  )
  const legacyOwnerShell = legacyOwnershipFromWorkType(master?.work_type)
  const identityOwnerClaim = Boolean(user?.roles.includes('salon_owner')) && !hasOrgRole(orgs, 'owner')
  const isPlatformAdmin = hasSystemAdmin(user)
  const isSupplier = Boolean(user && hasSupplierAccess(user) && !hasMasterAccess(user))
  const isSupplierRep = Boolean(
    user && hasSupplierRepAccess(user) && !hasMasterAccess(user) && !hasSupplierAccess(user),
  )
  // Action capabilities: only active membership from /organizations/mine (status=active).
  const isSalonOwner = hasOrgRole(orgs, 'owner')
  const isSalonAdmin = hasOrgRole(orgs, 'admin') && !isSalonOwner
  const isSalonMasterMember =
    hasOrgRole(orgs, 'master') && !isSalonOwner && !isSalonAdmin
  // REG-03: owner/admin membership and legacy owner shell do NOT imply master capabilities.
  const isMaster =
    Boolean(user?.roles.includes('master'))
    || Boolean(master?.id)
    || isSalonMasterMember
  const isChainOps = ownedSalonCount(orgs) > 1

  return {
    isClient: Boolean(user && user.status === 'active'),
    isMaster,
    isSalonOwner,
    isSalonAdmin,
    isSalonMasterMember,
    isChainOps,
    isSupplier,
    isSupplierRep,
    isPlatformAdmin,
    legacyOwnerShell,
    identityOwnerClaim,
    workFormats: formats,
    hasLegacyEmployeeFormat: hasLegacyEmployeeFormat(
      master?.work_types?.length ? master.work_types : master?.work_type,
    ),
  }
}

/** True when shell should look like owner/chain even without membership-backed actions. */
export function hasOwnerShell(caps: UserCapabilities): boolean {
  return caps.isSalonOwner || caps.identityOwnerClaim || caps.legacyOwnerShell != null
}

export type ResolveCabinetOpts = {
  orgs?: OrgItem[]
  master?: MasterProfile | null
  interactionMode?: InteractionMode
  /** @deprecated soft fallback for pre-migration ownership codes */
  workType?: string
}

/**
 * Preferred home/nav context. Ownership and staff come from membership/identity,
 * not from work_type. Second arg may be legacy workType string for call-site compat.
 */
export function resolveCabinetKind(
  user: User | null | undefined,
  workTypeOrOpts?: string | ResolveCabinetOpts,
): CabinetKind {
  const opts: ResolveCabinetOpts =
    typeof workTypeOrOpts === 'string' ? { workType: workTypeOrOpts } : workTypeOrOpts ?? {}
  const master = opts.master ?? (opts.workType ? { work_type: opts.workType } : null)
  const caps = resolveCapabilities(user, opts.orgs ?? [], master)
  const mode = opts.interactionMode ?? 'master'

  if (!user) return 'client'
  if (caps.isPlatformAdmin) return 'platform_admin'
  if (caps.isSupplier) return 'supplier'
  if (caps.isSupplierRep) return 'supplier_rep'

  // Without master access, 'client' is the provider's fallback, not an explicit
  // mode switch. Owners and admins still need their membership-backed shell.
  if (mode === 'client' && caps.isClient && caps.isMaster) {
    return 'client'
  }

  // Owner shell: membership owner, or legacy/identity display-only hints (actions stay gated by can()).
  if (hasOwnerShell(caps)) {
    if (caps.isChainOps || caps.legacyOwnerShell === 'chain_owner') return 'chain_owner'
    return 'salon_owner'
  }
  if (caps.isSalonAdmin || (user.roles.includes('salon_admin') && hasOrgRole(opts.orgs ?? [], 'admin'))) {
    return 'salon_admin'
  }
  // Identity salon_admin without membership: do not elevate to admin shell (no org to administer).
  if (caps.isSalonMasterMember) return 'salon_employee'
  if (caps.isMaster) {
    // Soft UX hint from formats (not exclusive cabinet roles)
    if (caps.workFormats.includes('chair_rental') && caps.workFormats.length === 1) return 'chair_master'
    if (caps.workFormats.includes('mobile_service') && caps.workFormats.length === 1) return 'mobile_master'
    return 'private_master'
  }
  return 'client'
}

export function cabinetLabel(kind: CabinetKind) {
  switch (kind) {
    case 'platform_admin':
      return 'Администрирование платформы'
    case 'supplier':
      return 'Руководитель поставщика'
    case 'supplier_rep':
      return 'Торговый представитель'
    case 'salon_owner':
      return 'Владелец салона'
    case 'chain_owner':
      return 'Владелец сети'
    case 'salon_admin':
      return 'Администратор салона'
    case 'chair_master':
      return 'На аренде'
    case 'mobile_master':
      return 'Выездной мастер'
    case 'salon_employee':
      return 'Мастер салона'
    case 'private_master':
      return 'Свободный мастер'
    default:
      return 'Salon-X'
  }
}

/** Action gates — membership-backed only for owner/admin features (never legacy shell alone). */
export function canFeatureFromCaps(caps: UserCapabilities, feature: CabinetFeature): boolean {
  const ownerLike = caps.isSalonOwner
  const adminLike = caps.isSalonAdmin
  const masterLike = caps.isMaster && !caps.isSupplier && !caps.isSupplierRep && !caps.isPlatformAdmin
  switch (feature) {
    case 'staff':
      return ownerLike || adminLike
    case 'reports':
      return ownerLike
    case 'cosmetics':
      return masterLike && !adminLike
    case 'knowledge':
      return (masterLike || caps.isSupplier || caps.isSupplierRep) && !adminLike
    case 'salon_settings':
      return ownerLike
    case 'shop':
      return caps.isClient
    case 'warehouse':
      return caps.isSupplier || caps.isSupplierRep
    case 'team':
      return caps.isSupplier
    case 'analytics':
      return ownerLike || caps.isSupplier || caps.isSupplierRep || masterLike
    case 'calendar':
      return masterLike || ownerLike || adminLike
    case 'clients':
      return masterLike || ownerLike || adminLike
    case 'services':
      return masterLike && !adminLike
    case 'location':
      return ownerLike || caps.isSalonMasterMember || caps.workFormats.includes('chair_rental') || caps.workFormats.includes('mobile_service')
    case 'pickup_orders':
      return ownerLike || adminLike || caps.isSalonMasterMember || caps.workFormats.includes('chair_rental')
    default:
      return false
  }
}

/** Kind-based feature gate used by nav builders (kind already encodes preferred context). */
function canFeature(kind: CabinetKind, feature: CabinetFeature) {
  const ownerLike = kind === 'salon_owner' || kind === 'chain_owner'
  switch (feature) {
    case 'staff':
      return ownerLike || kind === 'salon_admin'
    case 'reports':
      return ownerLike
    case 'cosmetics':
      return kind !== 'client' && kind !== 'supplier' && kind !== 'supplier_rep' && kind !== 'salon_admin'
    case 'knowledge':
      return kind !== 'client' && kind !== 'salon_admin'
    case 'salon_settings':
      return ownerLike
    case 'shop':
      return kind === 'client'
    case 'warehouse':
      return kind === 'supplier' || kind === 'supplier_rep'
    case 'team':
      return kind === 'supplier'
    case 'analytics':
      return ownerLike || kind === 'supplier' || kind === 'supplier_rep' || kind === 'private_master' || kind === 'chair_master' || kind === 'mobile_master' || kind === 'salon_employee'
    case 'calendar':
      return kind !== 'client' && kind !== 'supplier'
    case 'clients':
      return kind !== 'client' && kind !== 'supplier' && kind !== 'supplier_rep'
    case 'services':
      // Portfolio/services are master surfaces; owners reach them only with a master profile (actionCan).
      return kind === 'private_master' || kind === 'chair_master' || kind === 'mobile_master' || kind === 'salon_employee'
    case 'location':
      return kind === 'chair_master' || kind === 'mobile_master' || kind === 'salon_employee' || ownerLike
    case 'pickup_orders':
      return ownerLike || kind === 'salon_admin' || kind === 'salon_employee' || kind === 'chair_master'
    default:
      return false
  }
}

export function navForCabinet(
  kind: CabinetKind,
  /** When set, owner/admin action links follow membership-backed can() instead of kind alone. */
  actionCan?: (feature: CabinetFeature) => boolean,
): { side: NavLink[] } {
  const check = (feature: CabinetFeature) => (actionCan ? actionCan(feature) : canFeature(kind, feature))
  const home: NavLink = { to: '/', label: 'Главная', end: true }
  const messages: NavLink = { to: '/messages', label: 'Сообщения', alsoActive: ['/contacts'] }
  const knowledge: NavLink = { to: '/knowledge', label: 'Справочник', alsoActive: ['/masterclasses'] }
  const settings: NavLink = { to: '/settings', label: 'Настройки', alsoActive: ['/profile', '/notifications'] }
  if (kind === 'platform_admin') {
    return { side: [
      { to: '/admin', label: 'Сводка', end: true },
      { to: '/admin/users', label: 'Пользователи' },
      { to: '/admin/migrations', label: 'Переносы' },
      { to: '/admin/organizations', label: 'Организации' },
      {
        to: '/admin/masters',
        label: 'Каталог',
        children: [
          { to: '/admin/masters', label: 'Мастера' },
          { to: '/admin/suppliers', label: 'Поставщики' },
          { to: '/admin/products', label: 'Товары' },
          { to: '/admin/services', label: 'Услуги' },
          { to: '/admin/catalogs', label: 'Справочники' },
        ],
      },
      {
        to: '/admin/appointments',
        label: 'Операции',
        children: [
          { to: '/admin/appointments', label: 'Записи' },
          { to: '/admin/orders', label: 'Заказы' },
          { to: '/admin/disputes', label: 'Споры' },
        ],
      },
      { to: '/admin/knowledge', label: 'Справочник' },
      { to: '/admin/audit', label: 'Журнал' },
      settings,
    ] }
  }
  if (kind === 'supplier') {
    return { side: [
      { ...home, alsoActive: ['/supplier'] },
      { to: '/supplier/products', label: 'Каталог', alsoActive: ['/warehouse'] },
      { to: '/supplier/orders', label: 'Входящие заказы', alsoActive: ['/supplier/client-orders', '/supplier/recurring'] },
      messages,
      knowledge,
      settings,
    ] }
  }
  if (kind === 'supplier_rep') {
    return { side: [{ ...home, alsoActive: ['/rep'] }, messages, settings] }
  }
  if (kind === 'client') {
    return { side: [
      home,
      { to: '/search', label: 'Найти мастера', alsoActive: ['/masters'] },
      { to: '/my-appointments', label: 'Мои записи', alsoActive: ['/appointments'] },
      messages,
      { to: '/shop', label: 'Домашний уход', alsoActive: ['/orders'] },
      settings,
    ] }
  }

  const side: NavLink[] = [home]
  if (check('calendar')) side.push({ to: '/calendar', label: 'Календарь', alsoActive: ['/appointments'] })
  if (check('clients')) side.push({ to: '/clients', label: 'Клиенты', alsoActive: ['/consultations'] })
  side.push(messages)
  if (check('services')) side.push({ to: '/portfolio', label: 'Портфолио' })
  if (check('staff')) side.push({ to: '/salon', label: 'Салон', alsoActive: ['/staff', '/reports'] })
  if (check('cosmetics')) {
    side.push({ to: '/inventory', label: 'Склад', alsoActive: ['/cosmetics', '/pickup-orders'] })
  } else if (check('pickup_orders')) {
    side.push({ to: '/pickup-orders', label: 'Склад' })
  }
  if (check('knowledge')) side.push(knowledge)
  side.push(settings)
  return { side }
}

function emptyCapabilities(): UserCapabilities {
  return {
    isClient: false,
    isMaster: false,
    isSalonOwner: false,
    isSalonAdmin: false,
    isSalonMasterMember: false,
    isChainOps: false,
    isSupplier: false,
    isSupplierRep: false,
    isPlatformAdmin: false,
    legacyOwnerShell: null,
    identityOwnerClaim: false,
    workFormats: [],
    hasLegacyEmployeeFormat: false,
  }
}

export function CabinetProvider({ children }: { children: ReactNode }) {
  const { user, accessToken } = useAuth()
  const orgs = useMyOrgs()
  const masterQ = useQuery({
    queryKey: ['me-master-cabinet'],
    queryFn: async () => {
      try {
        return await apiRequest<{ master: MasterProfile }>('/v1/me/master', { token: accessToken })
      } catch (e) {
        if (e instanceof ApiError && (e.status === 404 || e.status === 403)) return { master: {} as MasterProfile }
        throw e
      }
    },
    enabled: Boolean(accessToken && (user?.roles.includes('master') || user?.roles.includes('salon_admin'))),
    retry: false,
  })

  const orgItems = orgs.data?.items ?? []
  const master = masterQ.data?.master ?? null
  const capabilities = useMemo(
    () => resolveCapabilities(user, orgItems, master),
    [user, orgItems, master],
  )

  // REG-03: master UI mode only when real master capabilities exist (not owner membership alone).
  const canUseMasterMode = capabilities.isMaster && !capabilities.isPlatformAdmin

  const [modePref, setModePref] = usePreference<InteractionMode | ''>(INTERACTION_MODE_PREF_KEY, '')
  const interactionMode: InteractionMode = (() => {
    if (modePref === 'client') return 'client'
    if (modePref === 'master') return canUseMasterMode ? 'master' : 'client'
    return canUseMasterMode ? 'master' : 'client'
  })()

  const setInteractionMode = (mode: InteractionMode) => {
    if (mode === 'master' && !canUseMasterMode) return
    setModePref(mode)
  }

  const kind = resolveCabinetKind(user, {
    orgs: orgItems,
    master,
    interactionMode,
  })
  const actionCan = (feature: CabinetFeature) => canFeatureFromCaps(capabilities, feature)
  const { side } = navForCabinet(kind, actionCan)
  const [selectedOrgId, setSelectedOrgId] = useState(() => (typeof localStorage !== 'undefined' ? localStorage.getItem(ORG_KEY) : null))
  const [selectedBranchId, setSelectedBranchId] = useState(() => (typeof localStorage !== 'undefined' ? localStorage.getItem(BRANCH_KEY) : null))

  const selectedOrg = useMemo(() => {
    const managedContext = kind === 'salon_owner' || kind === 'chain_owner' || kind === 'salon_admin'
    const managed = salonOrgs(orgItems).filter((o) => o.roles.some((role) => ['owner', 'admin'].includes(role.toLowerCase())))
    const options = managedContext && managed.length ? managed : orgItems
    return options.find((o) => o.organization.id === selectedOrgId) ?? options[0] ?? null
  }, [kind, orgItems, selectedOrgId])

  const selectedBranch = useMemo(() => {
    const branches = selectedOrg?.branches ?? []
    return branches.find((b) => b.id === selectedBranchId && b.active !== false)
      ?? branches.find((b) => b.active !== false)
      ?? null
  }, [selectedOrg, selectedBranchId])

  const needsMaster = Boolean(accessToken && (user?.roles.includes('master') || user?.roles.includes('salon_admin')))
  const ready = (!accessToken || orgs.isFetched) && (!needsMaster || masterQ.isFetched)

  const workTypes = capabilities.workFormats
  const workType = master?.work_type || workTypes[0]

  const value: CabinetState = {
    kind,
    label: cabinetLabel(kind),
    workType,
    workTypes,
    capabilities,
    interactionMode,
    setInteractionMode,
    canUseMasterMode,
    master,
    orgs: orgItems,
    selectedOrg,
    selectedBranch,
    setSelectedOrgId: (id) => {
      localStorage.setItem(ORG_KEY, id)
      setSelectedOrgId(id)
      window.dispatchEvent(new Event('sx-org-change'))
    },
    setSelectedBranchId: (id) => {
      localStorage.setItem(BRANCH_KEY, id)
      setSelectedBranchId(id)
      window.dispatchEvent(new Event('sx-org-change'))
    },
    ready,
    // ACL-facing features follow capabilities, not the temporary UI mode.
    can: (feature) => canFeatureFromCaps(capabilities, feature),
    side,
  }

  return <CabinetContext.Provider value={value}>{children}</CabinetContext.Provider>
}

export function useCabinet() {
  const ctx = useContext(CabinetContext)
  if (!ctx) {
    return {
      kind: 'client' as CabinetKind,
      label: 'Salon-X',
      workType: undefined,
      workTypes: [] as string[],
      capabilities: emptyCapabilities(),
      interactionMode: 'client' as InteractionMode,
      setInteractionMode: () => undefined,
      canUseMasterMode: false,
      master: null,
      orgs: [],
      selectedOrg: null,
      selectedBranch: null,
      setSelectedOrgId: () => undefined,
      setSelectedBranchId: () => undefined,
      ready: true,
      can: () => false,
      side: navForCabinet('client').side,
    }
  }
  return ctx
}

export function workTypeHint(workType?: string) {
  return workTypeLabel(workType)
}
