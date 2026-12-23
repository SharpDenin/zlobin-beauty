import { Link } from 'react-router-dom'
import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiRequest } from '@/shared/api/client'
import { useAuth } from '@/features/auth/AuthProvider'
import { useSupplierOrg } from '@/shared/lib/commerce'
import { AppIcon, type AppIconName } from '@/shared/ui/AppIcon'
import { BrandLogo } from '@/shared/ui/BrandLogo'
import { EmptyState } from '@/shared/ui/EmptyState'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import { toast } from '@/shared/ui/Toast'
import { SupplierOrderListRow, supplierOrderStages, supplierOrdersTo, useSupplierOrderQueue } from './SupplierOrdersPage'
import './commercial-role.css'

const shortcuts: { to: string; label: string; icon: AppIconName }[] = [
  { to: '/supplier/orders', label: 'Входящие', icon: 'clipboard' },
  { to: '/supplier/products', label: 'Каталог', icon: 'box' },
  { to: '/warehouse', label: 'Остатки', icon: 'warehouse' },
  { to: '/supplier/analytics', label: 'Статистика', icon: 'reports' },
]

export function SupplierHomePage() {
  const { accessToken, user } = useAuth()
  const qc = useQueryClient()
  const { supplierOrg, supplierOrgId, orgs } = useSupplierOrg()
  const [createName, setCreateName] = useState('')
  const [createCity, setCreateCity] = useState('')
  const [createAddress, setCreateAddress] = useState('')
  const [createPhone, setCreatePhone] = useState('')
  const [phoneWarning, setPhoneWarning] = useState(false)
  const { orders, rows, deliveryLoading, deliveryError } = useSupplierOrderQueue(accessToken, supplierOrgId)

  const createSupplier = useMutation({
    mutationFn: async () => {
      const { branch } = await apiRequest<{ branch: { id: string } | null }>('/v1/organizations', {
        token: accessToken,
        body: {
          name: createName.trim(),
          branch_name: 'Склад',
          city: createCity.trim(),
          address_line: createAddress.trim(),
          type: 'supplier',
        },
      })
      if (!createPhone.trim()) return true
      if (!branch?.id) return false
      return apiRequest(`/v1/branches/${branch.id}`, {
          method: 'PATCH',
          token: accessToken,
          body: { phone: createPhone.trim() },
        }).then(() => true, () => false)
    },
    onSuccess: async (phoneSaved) => {
      setPhoneWarning(!phoneSaved)
      toast.success('Организация поставщика создана')
      await qc.invalidateQueries({ queryKey: ['orgs-mine'] })
    },
  })

  if (orgs.isLoading) return <main className="page"><div className="skeleton skeleton-card" aria-busy="true" /></main>
  if (orgs.isError && !supplierOrgId) {
    return (
      <main className="page stack">
        <ErrorBanner error={orgs.error} fallbackTitle="Не удалось загрузить организацию" />
        <button className="btn btn-secondary" type="button" onClick={() => void orgs.refetch()}>Повторить</button>
      </main>
    )
  }

  if (!supplierOrgId) {
    return (
      <main className="page stack">
        <section className="hero">
          <div className="stack">
            <BrandLogo size="md" />
            <h1>Профиль поставщика</h1>
            <p>Создайте организацию, чтобы публиковать товары для салонов.</p>
          </div>
        </section>
        <ErrorBanner error={createSupplier.error} fallbackTitle="Не удалось создать поставщика" />
        <form className="card stack" onSubmit={(event) => {
          event.preventDefault()
          if (!createSupplier.isPending && !createSupplier.isSuccess) createSupplier.mutate()
        }}>
          <div className="field">
            <label htmlFor="sup-name">Название</label>
            <input id="sup-name" value={createName} onChange={(e) => setCreateName(e.target.value)} required />
          </div>
          <div className="field">
            <label htmlFor="sup-city">Город</label>
            <input id="sup-city" value={createCity} onChange={(e) => setCreateCity(e.target.value)} required />
          </div>
          <div className="field">
            <label htmlFor="sup-address">Адрес склада</label>
            <input id="sup-address" value={createAddress} onChange={(e) => setCreateAddress(e.target.value)} required />
          </div>
          <div className="field">
            <label htmlFor="sup-phone">Телефон</label>
            <input id="sup-phone" type="tel" value={createPhone} onChange={(e) => setCreatePhone(e.target.value)} />
          </div>
          <button
            className="btn btn-primary btn-block"
            type="submit"
            disabled={createSupplier.isPending || createSupplier.isSuccess || !createName.trim() || !createCity.trim() || !createAddress.trim()}
          >
            {createSupplier.isPending ? 'Создаём…' : 'Создать поставщика'}
          </button>
          {createSupplier.isSuccess && (
            <button className="btn btn-secondary" type="button" onClick={() => void orgs.refetch()}>Загрузить профиль поставщика</button>
          )}
        </form>
      </main>
    )
  }

  const warehouseBranch = supplierOrg?.branches.find((branch) => branch.active !== false)
  const warehouseLine = [warehouseBranch?.name, warehouseBranch?.city, warehouseBranch?.address_line].filter(Boolean).join(' · ')
  const newOrders = rows.filter(({ stage }) => stage === 'new').slice(0, 3)

  return (
    <main className="page stack commercial-workspace">
      <header className="hero commercial-hero">
        <div className="stack-sm">
          <p className="eyebrow">Главная поставщика</p>
          <h1>{supplierOrg?.organization.name || user?.display_name || 'Поставщик'}</h1>
          {warehouseLine && <p>{warehouseLine}</p>}
          {warehouseBranch?.phone && <p>Телефон: {warehouseBranch.phone}</p>}
        </div>
      </header>
      {phoneWarning && <ErrorBanner error="Организация создана, но телефон склада не сохранился." />}
      <div className="commercial-kpis" aria-label="Статусы заказов">
        {supplierOrderStages.map(({ value, label }) => {
          const known = Boolean(orders.data) && (value === 'new' || (!deliveryLoading && !deliveryError))
          return (
            <Link className="dashboard-tile commercial-kpi" key={value} to={supplierOrdersTo(value)}>
              <strong>{known ? rows.filter(({ stage }) => stage === value).length : '—'}</strong>
              <span>{label}</span>
            </Link>
          )
        })}
      </div>
      <div className="commercial-shortcuts" aria-label="Быстрые действия">
        {shortcuts.map(({ to, label, icon }) => (
          <Link className="btn btn-secondary commercial-shortcut" key={to} to={to}>
            <AppIcon name={icon} size={20} />
            {label}
          </Link>
        ))}
      </div>
      <section className="stack" aria-labelledby="supplier-new-orders">
        <div className="row between">
          <h2 id="supplier-new-orders">Новые заказы</h2>
          <Link className="btn btn-primary" to="/supplier/orders">Открыть все заказы</Link>
        </div>
        {orders.isLoading && <div className="skeleton skeleton-card" aria-busy="true" />}
        <ErrorBanner error={orders.error} fallbackTitle="Не удалось загрузить заказы" />
        <ErrorBanner error={deliveryError} fallbackTitle="Не удалось проверить статус некоторых доставок" />
        {orders.data && !orders.isError && newOrders.length === 0 && (
          <EmptyState title="Новых заказов нет" text="Здесь появятся новые заказы ваших салонов." />
        )}
        {newOrders.length > 0 && (
          <div className="list">
            {newOrders.map((row) => (
              <SupplierOrderListRow key={row.order.id} row={row} token={accessToken} to={supplierOrdersTo('new', row.order.id)} />
            ))}
          </div>
        )}
      </section>
      {supplierOrg?.roles.some((role) => role === 'owner' || role === 'admin') && (
        <section className="card commercial-work-context row between" aria-labelledby="supplier-team-context">
          <div className="stack-sm">
            <h2 id="supplier-team-context">Работа с представителями</h2>
            <p>Назначение представителей и задач для визитов в салоны.</p>
          </div>
          <Link className="btn btn-secondary" to="/supplier/team">Представители</Link>
        </section>
      )}
    </main>
  )
}
