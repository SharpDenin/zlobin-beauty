import { Navigate, Outlet, Link, matchPath, useLocation } from 'react-router-dom'
import { useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { hasMasterAccess, hasSalonAdmin, hasSupplierAccess, hasSupplierRepAccess, hasSystemAdmin, useAuth } from '@/features/auth/AuthProvider'
import { useCabinet, applyNavOrder, moveNavPath, type CabinetFeature, type NavLink } from '@/shared/lib/cabinet'
import { usePreference } from '@/shared/lib/preferences'
import { workTypesLabel } from '@/shared/lib/work-types'
import { NavHistoryTracker } from '@/shared/ui/BackButton'
import { AppIcon } from '@/shared/ui/AppIcon'
import { BrandLogo } from '@/shared/ui/BrandLogo'
import { Drawer } from '@/shared/ui/Drawer'
import { EmptyState } from '@/shared/ui/EmptyState'
import { InteractionModeSwitch } from '@/shared/ui/InteractionModeSwitch'
import { NavIcon } from '@/shared/ui/NavIcon'
import { PageLoading } from '@/shared/ui/PageLoading'
import { branchLabel } from '@/shared/lib/branch-label'
import { MessengerProvider, useMessengerOptional } from '@/features/messenger/MessengerProvider'
import { PremiumStatusLink } from '@/features/dashboard/PremiumStatusLink'
import { releaseOrphanedOverlayLock } from '@/shared/ui/overlayLock'
import { HomeBackgroundPreferenceSync } from '@/features/settings/HomeBackgroundPreferenceSync'
import { EmailVerifyPromptModal } from '@/features/auth/EmailVerifyPromptModal'
import { useMobileLayout } from '@/shared/ui/useMobileLayout'

export function RequireAuth() {
  const { user, loading } = useAuth()
  const location = useLocation()
  if (loading) return <PageLoading label="Загрузка сессии" />
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />
  return <Outlet />
}

function Forbidden({ title, text }: { title: string; text: string }) {
  return (
    <main className="page">
      <EmptyState title={title} text={text} />
    </main>
  )
}

export function RequireAdmin() {
  const { user, loading } = useAuth()
  if (loading) return <PageLoading />
  if (!hasSystemAdmin(user)) {
    return <Forbidden title="Нет доступа" text="Этот раздел доступен только системным администраторам." />
  }
  return <Outlet />
}

export function RequireMaster() {
  const { user, loading } = useAuth()
  if (loading) return <PageLoading />
  if (!hasMasterAccess(user) && !hasSalonAdmin(user)) {
    return <Forbidden title="Нет доступа" text="Этот раздел доступен мастерам, администраторам и владельцам салона." />
  }
  return <Outlet />
}

export function RequireSupplier() {
  const { user, loading } = useAuth()
  if (loading) return <PageLoading />
  if (!hasSupplierAccess(user) && !hasSupplierRepAccess(user)) {
    return <Forbidden title="Нет доступа" text="Этот раздел доступен только поставщикам." />
  }
  return <Outlet />
}

export function RequireCabinetFeature({ feature }: { feature: CabinetFeature }) {
  const cabinet = useCabinet()
  if (!cabinet.ready) return <PageLoading />
  if (!cabinet.can(feature)) {
    return <Forbidden title="Нет доступа" text="Этот раздел недоступен для вашей роли." />
  }
  return <Outlet />
}

function linkActive(pathname: string, to: string, end?: boolean) {
  if (to === '/more') return false
  if (end || to === '/') return pathname === to
  if (to === '/supplier/products') return pathname.startsWith('/supplier/products')
  if (to === '/rep') return pathname === '/rep'
  return pathname === to || pathname.startsWith(`${to}/`)
}

function NavLeaf({
  link,
  pathname,
  onNavigate,
  className,
  nested,
  sectionActive,
}: {
  link: NavLink
  pathname: string
  onNavigate?: () => void
  className?: string
  nested?: boolean
  sectionActive?: boolean
}) {
  const messenger = useMessengerOptional()
  const messagesActive = link.to === '/messages' && Boolean(messenger?.overlayOpen)
  const current = linkActive(pathname, link.to, link.end) || messagesActive
  return (
    <Link
      to={link.to === '/more' ? '#' : link.to}
      className={`${className ?? ''} ${nested ? 'nav-link-nested' : ''} ${current || sectionActive ? 'active' : ''}`.trim()}
      aria-current={current ? 'page' : undefined}
      onClick={(e) => {
        if (link.to === '/more') {
          e.preventDefault()
          onNavigate?.()
          return
        }
        if (link.to === '/messages' && messenger?.isDesktop) {
          e.preventDefault()
          messenger.openList()
          onNavigate?.()
          return
        }
        onNavigate?.()
      }}
    >
      <NavIcon to={link.to} />
      <span>{link.label}</span>
      {link.to === '/messages' && (messenger?.unreadTotal ?? 0) > 0 && (
        <span className="nav-unread" aria-label={`${messenger!.unreadTotal} непрочитанных`}>
          {messenger!.unreadTotal > 99 ? '99+' : messenger!.unreadTotal}
        </span>
      )}
    </Link>
  )
}

function NavGroup({
  link,
  pathname,
  onNavigate,
  className,
  sidebar = false,
}: {
  link: NavLink
  pathname: string
  onNavigate?: () => void
  className?: string
  sidebar?: boolean
}) {
  const children = link.children ?? []
  const childActive = children.some((c) => linkActive(pathname, c.to, c.end))
  const [open, setOpen] = useState(!sidebar && childActive)
  const childrenId = useId()

  useEffect(() => {
    if (!sidebar && childActive) setOpen(true)
  }, [sidebar, childActive])

  const moreLinks = sidebar ? children.filter((c) => c.to !== link.to) : children

  return (
    <div className={`nav-group${open ? ' is-open' : ''}${childActive ? ' has-active' : ''}`} data-testid={`nav-group-${link.label}`}>
      {sidebar ? (
        <div className="sidenav-group-row">
          <NavLeaf
            link={link.to === '/messages' ? { ...link, label: 'Сообщения' } : link}
            pathname={pathname}
            onNavigate={onNavigate}
            className={className}
            sectionActive={childActive}
          />
          {moreLinks.length > 0 && (
            <button
              type="button"
              className="btn btn-ghost btn-icon sidenav-group-toggle"
              aria-label={`Подразделы: ${link.label}`}
              aria-expanded={open}
              aria-controls={open ? childrenId : undefined}
              onClick={() => setOpen((v) => !v)}
            >
              <AppIcon name="chevronDown" size={14} />
            </button>
          )}
        </div>
      ) : (
        <button
          type="button"
          className={`${className ?? ''} nav-group-toggle${childActive ? ' active' : ''}`.trim()}
          aria-expanded={open}
          aria-controls={open ? childrenId : undefined}
          onClick={() => setOpen((v) => !v)}
        >
          <NavIcon to={link.to} />
          <span>{link.label}</span>
          <span className="nav-group-chevron" aria-hidden="true">{open ? '▾' : '▸'}</span>
        </button>
      )}
      {open && (
        <div className="nav-group-children stack-sm" id={childrenId}>
          {moreLinks.map((c) => (
            <NavLeaf key={`${link.label}-${c.to}-${c.label}`} link={c} pathname={pathname} onNavigate={onNavigate} className={className} nested />
          ))}
        </div>
      )}
    </div>
  )
}

function NavLinks({
  links,
  pathname,
  onNavigate,
  className,
  sidebar,
}: {
  links: NavLink[]
  pathname: string
  onNavigate?: () => void
  className?: string
  sidebar?: boolean
}) {
  return (
    <>
      {links.map((l) => {
        if (l.children?.length) {
          return (
            <NavGroup
              key={`group-${l.label}-${l.to}`}
              link={l}
              pathname={pathname}
              onNavigate={onNavigate}
              className={className}
              sidebar={sidebar}
            />
          )
        }
        return (
          <NavLeaf key={`${l.to}-${l.label}`} link={l} pathname={pathname} onNavigate={onNavigate} className={className} />
        )
      })}
    </>
  )
}

function MoreDrawer({
  open,
  onClose,
  links,
  pathname,
}: {
  open: boolean
  onClose: () => void
  links: NavLink[]
  pathname: string
}) {
  const { user } = useAuth()
  const cabinet = useCabinet()
  const [navOrder, setNavOrder] = usePreference<string[]>('nav.order', [])
  const [editing, setEditing] = useState(false)
  const ordered = applyNavOrder(links.filter((l) => l.to !== '/more'), navOrder)
  const drag = useRef<{ from: number; y: number } | null>(null)
  const [dragging, setDragging] = useState<number | null>(null)
  const [over, setOver] = useState<number | null>(null)

  useEffect(() => {
    if (!open) setEditing(false)
  }, [open])

  function persistOrder(from: number, to: number) {
    setNavOrder(moveNavPath(ordered.map((l) => l.to), from, to))
  }

  function onHandlePointerDown(index: number, e: ReactPointerEvent<HTMLButtonElement>) {
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { from: index, y: e.clientY }
    setDragging(index)
    setOver(index)
  }

  function onHandlePointerMove(e: ReactPointerEvent<HTMLButtonElement>) {
    if (drag.current == null) return
    const row = e.currentTarget.closest('[data-nav-order-row]')
    const list = row?.parentElement
    if (!list) return
    const rows = Array.from(list.querySelectorAll('[data-nav-order-row]'))
    const y = e.clientY
    let next = drag.current.from
    rows.forEach((el, i) => {
      const box = el.getBoundingClientRect()
      if (y >= box.top && y <= box.bottom) next = i
    })
    setOver(next)
  }

  function onHandlePointerUp() {
    if (drag.current != null && over != null) persistOrder(drag.current.from, over)
    drag.current = null
    setDragging(null)
    setOver(null)
  }

  return (
    <Drawer open={open} onClose={onClose} title="Меню" panelClassName="stack-sm more-menu-panel">
      <section className="stack-sm more-account">
        <p className="more-account-name">{user?.display_name}</p>
        <p className="muted">
          {cabinet.label}
          {cabinet.workTypes.length ? ` · ${workTypesLabel(cabinet.workTypes)}` : ''}
        </p>
        <InteractionModeSwitch
          mode={cabinet.interactionMode}
          onChange={cabinet.setInteractionMode}
          canUseMasterMode={cabinet.canUseMasterMode}
        />
        <div className="row wrap gap">
          <Link className="btn btn-secondary btn-compact" to="/profile" onClick={onClose}>Профиль</Link>
          <Link className="btn btn-secondary btn-compact" to="/settings" onClick={onClose}>Настройки</Link>
          <Link className="btn btn-secondary btn-compact" to="/profile/subscription" onClick={onClose} data-testid="more-premium">
            Premium
          </Link>
        </div>
      </section>

      <div className="row between">
        <h2 className="nav-order-title">Навигация</h2>
        <button
          className="btn btn-ghost btn-compact"
          type="button"
          data-testid="menu-edit-order"
          onClick={() => setEditing((v) => !v)}
        >
          {editing ? 'Готово' : 'Редактировать порядок'}
        </button>
      </div>

      {editing ? (
        <section className="stack-sm nav-order" data-testid="menu-order-editor">
          <p className="muted">Перетащите за ручку. Порядок сохранится в меню навигации.</p>
          {ordered.map((l, i) => (
            <div
              key={l.to}
              data-nav-order-row
              className={`row between nav-order-row${dragging === i ? ' is-dragging' : ''}${over === i && dragging !== i ? ' is-drop' : ''}`}
            >
              <span className="row gap">
                <NavIcon to={l.to} />
                <span>{l.label}</span>
              </span>
              <button
                className="nav-order-handle"
                type="button"
                aria-label={`Переместить ${l.label}`}
                onPointerDown={(e) => onHandlePointerDown(i, e)}
                onPointerMove={onHandlePointerMove}
                onPointerUp={onHandlePointerUp}
                onPointerCancel={onHandlePointerUp}
              >
                <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.75">
                  <path d="M8 7h8M8 12h8M8 17h8" />
                </svg>
              </button>
            </div>
          ))}
        </section>
      ) : (
        <nav className="stack-sm more-nav-list">
          <NavLinks links={ordered} pathname={pathname} onNavigate={onClose} />
        </nav>
      )}

      <div className="stack-sm more-footer">
        <Link
          className="btn btn-secondary btn-block"
          to="/settings/account"
          onClick={onClose}
        >
          Аккаунт и выход
        </Link>
      </div>
    </Drawer>
  )
}

function SidebarContent({ pathname, onNavigate }: { pathname: string; onNavigate?: () => void }) {
  const { user } = useAuth()
  const cabinet = useCabinet()
  const orgOptions = cabinet.orgs.filter((o) => o.organization.type !== 'supplier')
  const { isSalonOwner, isSalonAdmin, isChainOps } = cabinet.capabilities

  return (
    <>
      <nav className="sidenav-links" aria-label="Разделы приложения">
        <NavLinks links={cabinet.side} pathname={pathname} onNavigate={onNavigate} className="sidenav-link" sidebar />
      </nav>
      <div className="sidenav-context stack-sm">
        <p className="sidenav-account-name">{user?.display_name}</p>
        <p className="muted cabinet-label">
          {cabinet.label}
          {cabinet.workTypes.length > 0 ? ` · ${workTypesLabel(cabinet.workTypes)}` : ''}
        </p>
        {(isSalonOwner || isSalonAdmin || isChainOps) && orgOptions.length > 1 && (
          <label className="field">
            <span className="muted">Салон</span>
            <select
              className="location-select"
              data-testid="org-switcher"
              value={cabinet.selectedOrg?.organization.id ?? ''}
              onChange={(e) => cabinet.setSelectedOrgId(e.target.value)}
            >
              {orgOptions.map((o) => (
                <option key={o.organization.id} value={o.organization.id}>{o.organization.name}</option>
              ))}
            </select>
          </label>
        )}
        <InteractionModeSwitch
          mode={cabinet.interactionMode}
          onChange={cabinet.setInteractionMode}
          canUseMasterMode={cabinet.canUseMasterMode}
          compact
        />
        <div className="sidenav-account-links">
          <Link className="btn btn-secondary btn-compact" to="/settings/account" onClick={onNavigate}>Аккаунт</Link>
          <PremiumStatusLink compact />
        </div>
      </div>
    </>
  )
}

export function AppShell() {
  return (
    <MessengerProvider>
      <HomeBackgroundPreferenceSync />
      <EmailVerifyPromptModal />
      <AppShellInner />
    </MessengerProvider>
  )
}

function AppShellInner() {
  const location = useLocation()
  const mobile = useMobileLayout()
  const sidebarId = useId()
  const [moreOpen, setMoreOpen] = useState(false)
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true)
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false)
  const cabinet = useCabinet()
  const messenger = useMessengerOptional()

  useEffect(() => {
    if (!mobile) setMobileSidebarOpen(false)
  }, [mobile])

  useEffect(() => {
    setMobileSidebarOpen(false)
    setMoreOpen(false)
    releaseOrphanedOverlayLock()
  }, [location.pathname])

  const calendarRoute = matchPath('/calendar', location.pathname) !== null
  const fillShell = calendarRoute || location.pathname.startsWith('/messages') || Boolean(messenger?.overlayOpen)
  const homeRoute = location.pathname === '/'
  const sidebarOpen = mobile ? mobileSidebarOpen : desktopSidebarOpen
  const { isSalonOwner, isSalonAdmin, isChainOps } = cabinet.capabilities
  const branches = cabinet.selectedOrg?.branches ?? []

  return (
    <div
      className={`app-shell app-shell--workspace${desktopSidebarOpen ? ' app-shell--sidebar-open' : ''}${fillShell ? ' app-shell--fill' : ''}${homeRoute ? ' app-shell--home' : ''}`}
    >
      <NavHistoryTracker />
      {!mobile && (
        <aside className="sidenav" id={sidebarId} inert={!desktopSidebarOpen} aria-hidden={!desktopSidebarOpen || undefined}>
          <div className="sidenav-title"><BrandLogo size="sm" /><span>Salon-X</span></div>
          <SidebarContent pathname={location.pathname} />
        </aside>
      )}
      <div className="shell-main">
        <header className="topbar topbar--compact">
          <div className="topbar-leading">
            <button
              className="btn btn-ghost btn-icon topbar-sidebar-btn"
              type="button"
              aria-label={sidebarOpen ? 'Свернуть боковое меню' : 'Открыть боковое меню'}
              aria-expanded={sidebarOpen}
              aria-controls={mobile ? undefined : sidebarId}
              aria-haspopup={mobile ? 'dialog' : undefined}
              title={sidebarOpen ? 'Свернуть боковое меню' : 'Открыть боковое меню'}
              onClick={() => mobile ? setMobileSidebarOpen(true) : setDesktopSidebarOpen((open) => !open)}
            >
              <AppIcon name="panelLeft" size={20} />
            </button>
            {(mobile || !desktopSidebarOpen) && <BrandLogo size="sm" />}
          </div>
          <div className="row topbar-actions">
            {!calendarRoute && (isSalonOwner || isSalonAdmin || isChainOps) && branches.length > 1 && (
              <select
                className="topbar-branch location-select"
                data-testid="chain-branch-switcher"
                aria-label="Филиал"
                value={cabinet.selectedBranch?.id ?? ''}
                onChange={(e) => cabinet.setSelectedBranchId(e.target.value)}
              >
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>{branchLabel(b, branches)}</option>
                ))}
              </select>
            )}
            <button
              className="btn btn-secondary btn-compact topbar-menu-btn"
              type="button"
              aria-label="Открыть меню"
              aria-expanded={moreOpen}
              aria-haspopup="dialog"
              onClick={() => setMoreOpen(true)}
            >
              Меню
            </button>
          </div>
        </header>
        <Outlet />
      </div>
      <Drawer
        open={mobile && mobileSidebarOpen}
        onClose={() => setMobileSidebarOpen(false)}
        className="sidenav-drawer"
        panelClassName="sidenav-drawer-panel"
        label="Боковое меню"
        showClose={false}
      >
        <div className="sidenav-title sidenav-title--drawer">
          <BrandLogo size="sm" /><span>Разделы</span>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            aria-label="Свернуть боковое меню"
            data-overlay-initial-focus
            onClick={() => setMobileSidebarOpen(false)}
          >
            <AppIcon name="x" size={18} />
          </button>
        </div>
        <SidebarContent pathname={location.pathname} onNavigate={() => setMobileSidebarOpen(false)} />
      </Drawer>
      <MoreDrawer open={moreOpen} onClose={() => setMoreOpen(false)} links={cabinet.secondary} pathname={location.pathname} />
    </div>
  )
}

export function PageHeader({
  title,
  subtitle,
  actions,
  back: _back,
}: {
  title: string
  subtitle?: ReactNode
  actions?: ReactNode
  /** @deprecated Visible back control removed; system/gesture back is used instead. */
  back?: boolean
}) {
  void _back
  return (
    <div className="page-header-block">
      <div className="row between page-header">
        <div className="page-header-copy">
          <h1>{title}</h1>
          {subtitle ? (typeof subtitle === 'string' ? <p className="muted">{subtitle}</p> : subtitle) : null}
        </div>
        {actions}
      </div>
    </div>
  )
}
