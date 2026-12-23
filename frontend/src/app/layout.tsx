import { Navigate, Outlet, Link, matchPath, useLocation, useNavigate } from 'react-router-dom'
import { Suspense, useEffect, useId, useState, type ReactNode } from 'react'
import { hasMasterAccess, hasSalonAdmin, hasSupplierAccess, hasSupplierRepAccess, hasSystemAdmin, useAuth } from '@/features/auth/AuthProvider'
import { useCabinet, type CabinetFeature, type NavLink } from '@/shared/lib/cabinet'
import { NavHistoryTracker } from '@/shared/ui/BackButton'
import { AppIcon } from '@/shared/ui/AppIcon'
import { BrandLogo } from '@/shared/ui/BrandLogo'
import { NotificationHistory } from '@/features/notifications/NotificationHistory'
import { Drawer } from '@/shared/ui/Drawer'
import { EmptyState } from '@/shared/ui/EmptyState'
import { Modal } from '@/shared/ui/Modal'
import { NavIcon } from '@/shared/ui/NavIcon'
import { PageLoading } from '@/shared/ui/PageLoading'
import { branchLabel } from '@/shared/lib/branch-label'
import { MessengerProvider, useMessengerOptional } from '@/features/messenger/MessengerProvider'
import { releaseOrphanedOverlayLock } from '@/shared/ui/overlayLock'
import { HomeBackgroundPreferenceSync } from '@/features/settings/HomeBackgroundPreferenceSync'
import { EmailVerifyPromptModal } from '@/features/auth/EmailVerifyPromptModal'
import { useMobileLayout } from '@/shared/ui/useMobileLayout'

export function RequireAuth() {
  const { user, loading } = useAuth()
  const location = useLocation()
  if (loading) return <PageLoading label="Загрузка сессии" />
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname + location.search + location.hash }} />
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
  if (end || to === '/') return pathname === to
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
  const active = current || sectionActive || link.alsoActive?.some((path) => linkActive(pathname, path, link.end))
  return (
    <Link
      to={link.to}
      className={`${className ?? ''} ${nested ? 'nav-link-nested' : ''} ${active ? 'active' : ''}`.trim()}
      aria-current={active ? (current ? 'page' : 'location') : undefined}
      onClick={(e) => {
        if (link.to === '/messages' && messenger?.isDesktop && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
          e.preventDefault()
          messenger.openList()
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
}: {
  link: NavLink
  pathname: string
  onNavigate?: () => void
  className?: string
}) {
  const children = link.children ?? []
  const childActive = children.some((c) => linkActive(pathname, c.to, c.end))
  const [open, setOpen] = useState(childActive)
  const childrenId = useId()

  const childLinks = children.filter((c) => c.to !== link.to)

  return (
    <div className={`nav-group${open ? ' is-open' : ''}${childActive ? ' has-active' : ''}`} data-testid={`nav-group-${link.label}`}>
      <div className="sidenav-group-row">
        <NavLeaf link={link} pathname={pathname} onNavigate={onNavigate} className={className} sectionActive={childActive} />
        {childLinks.length > 0 && (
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
      {open && (
        <div className="nav-group-children stack-sm" id={childrenId}>
          {childLinks.map((c) => (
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
}: {
  links: NavLink[]
  pathname: string
  onNavigate?: () => void
  className?: string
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

function SidebarContent({ pathname, onNavigate, onLogout }: { pathname: string; onNavigate?: () => void; onLogout: () => void }) {
  const { user } = useAuth()
  const cabinet = useCabinet()
  const manageSalon = cabinet.kind === 'salon_owner' || cabinet.kind === 'chain_owner' || cabinet.kind === 'salon_admin'
  const orgOptions = cabinet.orgs.filter((o) =>
    o.organization.type !== 'supplier' && o.roles.some((role) => ['owner', 'admin'].includes(role.toLowerCase())),
  )
  const branches = cabinet.selectedOrg?.branches.filter((b) => b.active !== false) ?? []

  return (
    <>
      <Link to="/profile" className="sidenav-link sidenav-profile" aria-label="Профиль" onClick={onNavigate}>
        <AppIcon name="user" size={22} />
        <span>
          <strong>{user?.display_name || 'Профиль'}</strong>
          <small className="muted">{cabinet.label}</small>
        </span>
      </Link>
      <nav className="sidenav-links" aria-label="Разделы приложения">
        <NavLinks links={cabinet.side} pathname={pathname} onNavigate={onNavigate} className="sidenav-link" />
      </nav>
      <div className="sidenav-context stack-sm">
        {manageSalon && orgOptions.length > 1 && (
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
        {manageSalon && branches.length > 1 && (
          <label className="field">
            <span className="muted">Филиал</span>
            <select
              className="location-select"
              data-testid="chain-branch-switcher"
              value={cabinet.selectedBranch?.id ?? ''}
              onChange={(e) => cabinet.setSelectedBranchId(e.target.value)}
            >
              {branches.map((b) => <option key={b.id} value={b.id}>{branchLabel(b, branches)}</option>)}
            </select>
          </label>
        )}
        <button type="button" className="sidenav-link sidenav-logout" onClick={onLogout}>
          <AppIcon name="logout" size={22} /> Выход
        </button>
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
  const navigate = useNavigate()
  const { logout } = useAuth()
  const mobile = useMobileLayout()
  const sidebarId = useId()
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true)
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false)
  const [logoutOpen, setLogoutOpen] = useState(false)
  const [logoutBusy, setLogoutBusy] = useState(false)
  const cabinet = useCabinet()
  const messenger = useMessengerOptional()

  useEffect(() => {
    if (!mobile) setMobileSidebarOpen(false)
  }, [mobile])

  useEffect(() => {
    setMobileSidebarOpen(false)
    releaseOrphanedOverlayLock()
  }, [location.pathname])

  const calendarRoute = matchPath('/calendar', location.pathname) !== null
  const fillShell = calendarRoute || location.pathname.startsWith('/messages') || Boolean(messenger?.overlayOpen)
  const homeRoute = location.pathname === '/'
  const sidebarOpen = mobile ? mobileSidebarOpen : desktopSidebarOpen

  function openLogout() {
    setMobileSidebarOpen(false)
    setLogoutOpen(true)
  }

  async function submitLogout() {
    if (logoutBusy) return
    setLogoutBusy(true)
    try {
      await logout()
      navigate('/login', { replace: true })
    } finally {
      setLogoutBusy(false)
    }
  }

  return (
    <div
      className={`app-shell app-shell--workspace${desktopSidebarOpen ? ' app-shell--sidebar-open' : ''}${fillShell ? ' app-shell--fill' : ''}${homeRoute ? ' app-shell--home' : ''}`}
    >
      <NavHistoryTracker />
      {!mobile && (
        <aside className="sidenav" id={sidebarId} inert={!desktopSidebarOpen} aria-hidden={!desktopSidebarOpen || undefined}>
          <Link to="/" className="sidenav-title home-logo" aria-label="На главную"><BrandLogo size="sm" /><span>Salon-X</span></Link>
          <SidebarContent pathname={location.pathname} onLogout={openLogout} />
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
            {(mobile || !desktopSidebarOpen) && <Link to="/" className="home-logo" aria-label="На главную"><BrandLogo size="sm" /></Link>}
          </div>
          {(homeRoute || location.pathname === '/admin') && <NotificationHistory />}
        </header>
        {cabinet.ready ? <Suspense fallback={<PageLoading />}><Outlet /></Suspense> : <PageLoading label="Загрузка разделов" />}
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
          <Link to="/" className="home-logo" aria-label="На главную" onClick={() => setMobileSidebarOpen(false)}><BrandLogo size="sm" /></Link><span>Разделы</span>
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
        <SidebarContent pathname={location.pathname} onNavigate={() => setMobileSidebarOpen(false)} onLogout={openLogout} />
      </Drawer>
      <Modal
        open={logoutOpen}
        onClose={() => { if (!logoutBusy) setLogoutOpen(false) }}
        title="Выйти из аккаунта?"
        size="sm"
        closeOnBackdrop={!logoutBusy}
        closeOnEscape={!logoutBusy}
      >
        <div className="row gap wrap">
          <button className="btn btn-secondary" type="button" disabled={logoutBusy} onClick={() => setLogoutOpen(false)}>Отмена</button>
          <button className="btn btn-primary" type="button" disabled={logoutBusy} onClick={() => void submitLogout()}>
            {logoutBusy ? 'Выходим…' : 'Выйти'}
          </button>
        </div>
      </Modal>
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
