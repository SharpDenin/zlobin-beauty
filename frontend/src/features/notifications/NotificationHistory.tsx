import { useState } from 'react'
import { AppIcon } from '@/shared/ui/AppIcon'
import { Overlay } from '@/shared/ui/Overlay'
import { NotificationFeed } from './NotificationFeed'
import './notification-bubbles.css'

export function NotificationHistory() {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  return (
    <>
      <button type="button" className="home-history-trigger" aria-label="История уведомлений"
        aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        <AppIcon name="bell" size={20} />
      </button>
      <Overlay open={open} onClose={close} label="История уведомлений" className="modal-backdrop home-history-backdrop">
        <div className="modal-sheet home-history stack" data-overlay-scroll>
          <NotificationFeed limit={30} onNavigate={close} />
          <button type="button" className="btn btn-secondary" onClick={close}>Закрыть</button>
        </div>
      </Overlay>
    </>
  )
}
