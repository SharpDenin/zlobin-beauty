import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { QueryClientProvider } from '@tanstack/react-query'
import { queryClient } from '@/shared/api/query-client'
import { AuthProvider, homePathForUser, useAuth } from '@/features/auth/AuthProvider'
import { AppShell, RequireAdmin, RequireAuth, RequireCabinetFeature, RequireMaster, RequireSupplier } from '@/app/layout'
import { CabinetProvider, useCabinet } from '@/shared/lib/cabinet'
import { LoginPage } from '@/pages/LoginPage'
import { RegisterPage } from '@/pages/RegisterPage'
import { ForgotPasswordPage } from '@/pages/ForgotPasswordPage'
import { ResetPasswordPage } from '@/pages/ResetPasswordPage'
import { VerifyEmailPage } from '@/pages/VerifyEmailPage'
import { InvitePage } from '@/pages/InvitePage'
import { InviteClientAcceptPage } from '@/pages/InviteClientAcceptPage'
import { InviteClientPage } from '@/pages/InviteClientPage'
import { ContactAddPage } from '@/pages/ContactAddPage'
import { HomePage } from '@/pages/HomePage'
import { SearchPage } from '@/pages/SearchPage'
import { MasterPage } from '@/pages/MasterPage'
import { AppointmentsPage } from '@/pages/AppointmentsPage'
import { MasterCabinetPage } from '@/pages/MasterCabinetPage'
import { HairConsultationDetailPage, HairConsultationsPage } from '@/pages/HairConsultationsPage'
import { MasterStatisticsPage } from '@/pages/MasterStatisticsPage'
import { PortfolioPage } from '@/pages/PortfolioPage'
import { AppointmentDetailPage } from '@/pages/AppointmentDetailPage'
import { ClientCardPage } from '@/pages/ClientCardPage'
import { ClientsPage } from '@/pages/ClientsPage'
import { ProfilePage } from '@/pages/ProfilePage'
import { NotificationsPage } from '@/pages/NotificationsPage'
import { WarehousePage } from '@/pages/WarehousePage'
import { SupplierHomePage } from '@/pages/SupplierHomePage'
import { SupplierProductsPage } from '@/pages/SupplierProductsPage'
import { SupplierProductEditPage } from '@/pages/SupplierProductEditPage'
import { SupplierOrdersPage } from '@/pages/SupplierOrdersPage'
import { ShopPage } from '@/pages/ShopPage'
import { SalonPickupPage } from '@/pages/SalonPickupPage'
import { SupplierClientOrdersPage } from '@/pages/SupplierClientOrdersPage'
import { AdminCatalogsPage } from '@/pages/AdminCatalogsPage'
import { AdminDashboardPage } from '@/features/admin/AdminDashboardPage'
import { AdminUserDetailPage, AdminUsersPage } from '@/features/admin/AdminUsersPage'
import { AdminMigrationDetailPage, AdminMigrationsPage } from '@/features/admin/AdminMigrationsPage'
import { MigrateClaimPage } from '@/pages/MigrateClaimPage'
import {
  AdminAppointmentDetailPage,
  AdminAppointmentsPage,
  AdminAuditPage,
  AdminDisputeDetailPage,
  AdminDisputesPage,
  AdminKnowledgeDetailPage,
  AdminKnowledgePage,
  AdminMasterDetailPage,
  AdminMastersPage,
  AdminOrderDetailPage,
  AdminOrdersPage,
  AdminOrganizationDetailPage,
  AdminOrganizationsPage,
  AdminProductDetailPage,
  AdminProductsPage,
  AdminServiceDetailPage,
  AdminServicesPage,
  AdminSupplierDetailPage,
  AdminSuppliersPage,
} from '@/features/admin/AdminResources'
import { CalendarPage } from '@/pages/CalendarPage'
import { CosmeticsPage } from '@/pages/CosmeticsPage'
import { CosmeticsSupplierPage } from '@/pages/CosmeticsSupplierPage'
import { CosmeticsProductPage } from '@/pages/CosmeticsProductPage'
import { CosmeticsOrdersPage } from '@/pages/CosmeticsOrdersPage'
import { ServicesPage } from '@/pages/ServicesPage'
import { KnowledgeListPage } from '@/pages/KnowledgeListPage'
import { KnowledgeArticlePage } from '@/pages/KnowledgeArticlePage'
import { SupplierTeamPage } from '@/pages/SupplierTeamPage'
import { RecurringPage } from '@/pages/RecurringPage'
import { StaffPage } from '@/pages/StaffPage'
import { InviteMasterPage } from '@/pages/InviteMasterPage'
import { SalonSettingsPage } from '@/pages/SalonSettingsPage'
import { SalonOverviewPage } from '@/pages/SalonOverviewPage'
import { SettingsLayout } from '@/pages/settings/SettingsLayout'
import { SettingsAppearancePage } from '@/pages/settings/SettingsAppearancePage'
import { SettingsNotificationsPage } from '@/pages/settings/SettingsNotificationsPage'
import { SettingsSalonsPage } from '@/pages/settings/SettingsSalonsPage'
import { SettingsAccountPage } from '@/pages/settings/SettingsAccountPage'
import { ChairMarketplacePage } from '@/pages/ChairMarketplacePage'
import { MessagesPage } from '@/pages/MessagesPage'
import { ContactsPage } from '@/pages/ContactsPage'
import { MasterclassCreatePage, MasterclassDetailPage, MasterclassListPage } from '@/pages/MasterclassPages'
import { MasterInventoryPage, MasterReceiptsPage } from '@/pages/MasterInventoryPage'
import { ErrorBoundary } from '@/shared/ui/ErrorBoundary'
import { ToastProvider } from '@/shared/ui/Toast'
import { PwaProvider } from '@/features/pwa/PwaProvider'
import { PageLoading } from '@/shared/ui/PageLoading'
import { lazy, type ReactNode } from 'react'

// Keep the editor and chart engines out of the startup bundle. Workbox still
// precaches these route chunks with the rest of the installed app.
const KnowledgeEditorPage = lazy(() => import('@/pages/KnowledgeEditorPage').then(m => ({ default: m.KnowledgeEditorPage })))
const SalonReportsPage = lazy(() => import('@/pages/SalonReportsPage').then(m => ({ default: m.SalonReportsPage })))
const SupplierAnalyticsPage = lazy(() => import('@/pages/SupplierAnalyticsPage').then(m => ({ default: m.SupplierAnalyticsPage })))
const SupplierRepDetailPage = lazy(() => import('@/pages/SupplierRepDetailPage').then(m => ({ default: m.SupplierRepDetailPage })))

function PublicOnly({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth()
  if (loading) return <PageLoading label="Загрузка сессии" />
  if (user) return <Navigate to={homePathForUser(user)} replace />
  return children
}

function LoginRoute() {
  const location = useLocation()
  const fromState = (location.state as { from?: string } | null)?.from
  const next = new URLSearchParams(location.search).get('next')
  const from = next || fromState
  return (
    <PublicOnly>
      <LoginPage redirectTo={from && from !== '/login' ? from : undefined} />
    </PublicOnly>
  )
}

function LegacyAppointmentsRoute() {
  const { kind, can } = useCabinet()
  const { search } = useLocation()
  if (kind === 'client') return <Navigate to={`/my-appointments${search}`} replace />
  if (can('calendar')) return <Navigate to={`/calendar${search || '?view=week'}`} replace />
  return <Navigate to={kind === 'platform_admin' ? '/admin' : '/'} replace />
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ErrorBoundary>
      <AuthProvider>
        <ToastProvider>
        <PwaProvider>
        <CabinetProvider>
        <BrowserRouter>
          <Routes>
            <Route path="/login" element={<LoginRoute />} />
            <Route path="/register" element={<RegisterPage />} />
            <Route path="/migrate/claim/:token" element={<MigrateClaimPage />} />
            <Route path="/forgot-password" element={<ForgotPasswordPage />} />
            <Route path="/reset-password" element={<ResetPasswordPage />} />
            <Route path="/verify-email" element={<VerifyEmailPage />} />
            <Route path="/invite/client/:token" element={<InviteClientAcceptPage />} />
            <Route path="/invite/:token" element={<InvitePage />} />
            <Route path="/contacts/add/:userId" element={<ContactAddPage />} />
            <Route element={<RequireAuth />}>
              <Route element={<AppShell />}>
                <Route path="/" element={<HomePage />} />
                <Route path="/search" element={<SearchPage />} />
                <Route path="/masters/:id" element={<MasterPage />} />
                <Route path="/appointments" element={<LegacyAppointmentsRoute />} />
                <Route path="/my-appointments" element={<AppointmentsPage />} />
                <Route path="/appointments/:id" element={<AppointmentDetailPage />} />
                <Route path="/clients/by-appointment/:appointmentId" element={<ClientCardPage />} />
                <Route path="/clients/:id" element={<ClientCardPage />} />
                <Route path="/notifications" element={<NotificationsPage />} />
                <Route path="/messages" element={<MessagesPage />} />
                <Route path="/messages/:id" element={<MessagesPage />} />
                <Route path="/contacts" element={<ContactsPage />} />
                <Route path="/consultations" element={<HairConsultationsPage />} />
                <Route path="/consultations/:id" element={<HairConsultationDetailPage />} />
                <Route path="/profile" element={<ProfilePage />} />
                <Route path="/profile/subscription" element={<Navigate to="/profile" replace />} />
                <Route path="/settings" element={<SettingsLayout />}>
                  <Route index element={<Navigate to="appearance" replace />} />
                  <Route path="appearance" element={<SettingsAppearancePage />} />
                  <Route path="notifications" element={<SettingsNotificationsPage />} />
                  <Route path="salons" element={<SettingsSalonsPage />} />
                  <Route path="account" element={<SettingsAccountPage />} />
                </Route>
                <Route path="/shop" element={<ShopPage />} />
                <Route path="/shop/cart" element={<ShopPage />} />
                <Route path="/shop/checkout" element={<ShopPage />} />
                <Route path="/shop/checkout/success" element={<ShopPage />} />
                <Route path="/shop/orders" element={<ShopPage />} />
                <Route path="/shop/orders/:orderId" element={<ShopPage />} />
                <Route path="/orders" element={<ShopPage />} />
                <Route path="/orders/:orderId" element={<ShopPage />} />
                <Route path="/shop/:id" element={<ShopPage />} />
                <Route path="/rep" element={<Navigate to="/" replace />} />
                <Route path="/rep/*" element={<Navigate to="/" replace />} />
                <Route path="/knowledge" element={<KnowledgeListPage />} />
                <Route path="/knowledge/new" element={<KnowledgeEditorPage />} />
                <Route path="/knowledge/:id/edit" element={<KnowledgeEditorPage />} />
                <Route path="/knowledge/:id" element={<KnowledgeArticlePage />} />
                <Route element={<RequireCabinetFeature feature="calendar" />}>
                  <Route path="/calendar" element={<CalendarPage />} />
                  <Route path="/schedule" element={<Navigate to="/calendar?panel=schedule" replace />} />
                </Route>
                <Route path="/warehouse" element={<WarehousePage />} />
                <Route path="/warehouse/receipts" element={<MasterReceiptsPage />} />
                <Route path="/warehouse/receipts/:orderId" element={<MasterReceiptsPage />} />
                <Route element={<RequireAdmin />}>
                  <Route path="/admin" element={<AdminDashboardPage />} />
                  <Route path="/admin/users" element={<AdminUsersPage />} />
                  <Route path="/admin/users/:id" element={<AdminUserDetailPage />} />
                  <Route path="/admin/migrations" element={<AdminMigrationsPage />} />
                  <Route path="/admin/migrations/:id" element={<AdminMigrationDetailPage />} />
                  <Route path="/admin/organizations" element={<AdminOrganizationsPage />} />
                  <Route path="/admin/organizations/:id" element={<AdminOrganizationDetailPage />} />
                  <Route path="/admin/masters" element={<AdminMastersPage />} />
                  <Route path="/admin/masters/:id" element={<AdminMasterDetailPage />} />
                  <Route path="/admin/suppliers" element={<AdminSuppliersPage />} />
                  <Route path="/admin/suppliers/:id" element={<AdminSupplierDetailPage />} />
                  <Route path="/admin/products" element={<AdminProductsPage />} />
                  <Route path="/admin/products/:id" element={<AdminProductDetailPage />} />
                  <Route path="/admin/services" element={<AdminServicesPage />} />
                  <Route path="/admin/services/:id" element={<AdminServiceDetailPage />} />
                  <Route path="/admin/knowledge" element={<AdminKnowledgePage />} />
                  <Route path="/admin/knowledge/:id" element={<AdminKnowledgeDetailPage />} />
                  <Route path="/admin/appointments" element={<AdminAppointmentsPage />} />
                  <Route path="/admin/appointments/:id" element={<AdminAppointmentDetailPage />} />
                  <Route path="/admin/orders" element={<AdminOrdersPage />} />
                  <Route path="/admin/orders/:id" element={<AdminOrderDetailPage />} />
                  <Route path="/admin/disputes" element={<AdminDisputesPage />} />
                  <Route path="/admin/disputes/:id" element={<AdminDisputeDetailPage />} />
                  <Route path="/admin/audit" element={<AdminAuditPage />} />
                  <Route path="/admin/catalogs" element={<AdminCatalogsPage />} />
                </Route>
                <Route element={<RequireMaster />}>
                  <Route path="/master" element={<MasterCabinetPage />} />
                  <Route path="/dashboard" element={<Navigate to="/master/statistics" replace />} />
                  <Route path="/master/statistics" element={<MasterStatisticsPage />} />
                  <Route path="/portfolio" element={<PortfolioPage />} />
                  <Route path="/masterclasses" element={<MasterclassListPage />} />
                  <Route path="/masterclasses/new" element={<MasterclassCreatePage />} />
                  <Route path="/masterclasses/:id" element={<MasterclassDetailPage />} />
                  <Route path="/chairs" element={<ChairMarketplacePage />} />
                  <Route path="/clients/invite" element={<InviteClientPage />} />
                  <Route path="/services" element={<ServicesPage />} />
                  <Route path="/services/:id" element={<ServicesPage />} />
                  <Route path="/cosmetics" element={<CosmeticsPage />} />
                  <Route path="/cosmetics/orders" element={<CosmeticsOrdersPage />} />
                  <Route path="/cosmetics/recurring" element={<RecurringPage />} />
                  <Route path="/cosmetics/products/:productId" element={<CosmeticsProductPage />} />
                  <Route path="/cosmetics/:supplierId" element={<CosmeticsSupplierPage />} />
                  <Route path="/inventory/receipts/:orderId" element={<MasterReceiptsPage />} />
                  <Route path="/inventory/receipts" element={<MasterReceiptsPage />} />
                  <Route path="/inventory/:productId" element={<MasterInventoryPage />} />
                  <Route path="/inventory" element={<MasterInventoryPage />} />
                </Route>
                <Route element={<RequireCabinetFeature feature="clients" />}>
                  <Route path="/clients" element={<ClientsPage />} />
                </Route>
                <Route element={<RequireCabinetFeature feature="pickup_orders" />}>
                  <Route path="/pickup-orders" element={<SalonPickupPage />} />
                </Route>
                {/* Owner/admin org tools: membership via RequireCabinetFeature — no identity salon_owner required. */}
                <Route element={<RequireCabinetFeature feature="staff" />}>
                  <Route path="/salon" element={<SalonOverviewPage />} />
                  <Route path="/staff" element={<StaffPage />} />
                  <Route path="/staff/invite" element={<InviteMasterPage />} />
                </Route>
                <Route element={<RequireCabinetFeature feature="reports" />}>
                  <Route path="/reports" element={<SalonReportsPage />} />
                </Route>
                <Route element={<RequireCabinetFeature feature="salon_settings" />}>
                  <Route path="/salon/settings" element={<SalonSettingsPage />} />
                </Route>
                <Route element={<RequireSupplier />}>
                  <Route path="/supplier" element={<SupplierHomePage />} />
                  <Route path="/supplier/products" element={<SupplierProductsPage />} />
                  <Route path="/supplier/products/new" element={<SupplierProductEditPage />} />
                  <Route path="/supplier/products/:id" element={<SupplierProductEditPage />} />
                  <Route path="/supplier/orders" element={<SupplierOrdersPage />} />
                  <Route path="/supplier/analytics" element={<SupplierAnalyticsPage />} />
                  <Route path="/supplier/team" element={<SupplierTeamPage />} />
                  <Route path="/supplier/team/:id" element={<SupplierRepDetailPage />} />
                  <Route path="/supplier/client-orders" element={<SupplierClientOrdersPage />} />
                  <Route path="/supplier/recurring" element={<RecurringPage />} />
                </Route>
              </Route>
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </BrowserRouter>
        </CabinetProvider>
        </PwaProvider>
        </ToastProvider>
      </AuthProvider>
      </ErrorBoundary>
    </QueryClientProvider>
  )
}
