import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiRequest } from '@/shared/api/client'
import { useAuth } from '@/features/auth/AuthProvider'
import { useCabinet } from '@/shared/lib/cabinet'
import { userError } from '@/shared/lib/app-error'
import { ErrorBanner } from '@/shared/ui/ErrorBanner'
import { EmptyState } from '@/shared/ui/EmptyState'
import { Overlay } from '@/shared/ui/Overlay'
import { Drawer } from '@/shared/ui/Drawer'
import { Modal } from '@/shared/ui/Modal'
import { MediaImage } from '@/shared/ui/MediaImage'
import { AppIcon } from '@/shared/ui/AppIcon'
import { ChatMedia } from '@/features/messenger/ChatMedia'
import { ContactPickerModal } from '@/features/contacts/ContactPickerModal'
import { addContact, listContacts } from '@/features/contacts/api'
import {
  bookingMasterUserId,
  canSendMessage,
  CONVERSATION_LIST_POLL_HIDDEN_MS,
  CONVERSATION_LIST_POLL_VISIBLE_MS,
  conversationTypeLabel,
  emptyMessengerAction,
  formatMessageTime,
  isNearBottom,
  lastMessagePreview,
  MAX_MESSAGE_CHARS,
  mergeConversationMessages,
  MESSAGE_POLL_HIDDEN_MS,
  MESSAGE_POLL_VISIBLE_MS,
  messengerPollInterval,
  peerInitials,
} from '@/features/messenger/helpers'
import { MESSAGE_PAGE_SIZE, type ChatMessage, type Conversation, type MessageListResponse } from '@/features/messenger/types'
import { uploadMedia, MEDIA_ACCEPT_IMAGE_OR_VIDEO, validateMediaFile } from '@/shared/lib/mediaUpload'
import { cropAspectForPurpose, shouldOpenImageCrop } from '@/shared/lib/imageCrop'
import { ImageCropEditor } from '@/shared/ui/ImageCropEditor'
import { toast } from '@/shared/ui/Toast'
import { moderationError } from '@/shared/lib/moderation'

type Props = {
  mode: 'page' | 'overlay'
  conversationId?: string | null
  onSelectConversation: (id: string | null) => void
  onClose?: () => void
}

type LocalMessage = ChatMessage & { file?: File }

export function MessengerApp({ mode, conversationId, onSelectConversation, onClose }: Props) {
  const { accessToken, user } = useAuth()
  const cabinet = useCabinet()
  const qc = useQueryClient()
  const id = conversationId || undefined
  const [draft, setDraft] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [filePreview, setFilePreview] = useState<string | null>(null)
  const [cropFile, setCropFile] = useState<File | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [local, setLocal] = useState<LocalMessage[]>([])
  const [older, setOlder] = useState<ChatMessage[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [newBanner, setNewBanner] = useState(false)
  const [lightbox, setLightbox] = useState<string | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [listQ, setListQ] = useState('')
  const [listType, setListType] = useState('')
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [menuMessage, setMenuMessage] = useState<ChatMessage | null>(null)
  const [forwardMessage, setForwardMessage] = useState<ChatMessage | null>(null)
  const [forwardBusy, setForwardBusy] = useState(false)
  const [deleteForAllMessage, setDeleteForAllMessage] = useState<ChatMessage | null>(null)
  const [deleteForAllBusy, setDeleteForAllBusy] = useState(false)
  const composing = useRef(false)
  const historyRef = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const list = useQuery({
    queryKey: ['conversations', listQ, listType, unreadOnly],
    queryFn: () => {
      const params = new URLSearchParams({ limit: '50' })
      const q = listQ.trim()
      if (q) params.set('q', q)
      if (listType) params.set('type', listType)
      if (unreadOnly) params.set('unread', '1')
      return apiRequest<{ items: Conversation[] }>(`/v1/conversations?${params}`, { token: accessToken })
    },
    enabled: Boolean(accessToken),
    refetchInterval: () => messengerPollInterval(CONVERSATION_LIST_POLL_VISIBLE_MS, CONVERSATION_LIST_POLL_HIDDEN_MS),
    refetchOnWindowFocus: true,
  })

  const conversation = useQuery({
    queryKey: ['conversation', id],
    queryFn: () => apiRequest<Conversation>(`/v1/conversations/${id}`, { token: accessToken }),
    enabled: Boolean(accessToken && id),
    refetchInterval: () => messengerPollInterval(MESSAGE_POLL_VISIBLE_MS * 2, MESSAGE_POLL_HIDDEN_MS),
    refetchOnWindowFocus: true,
  })

  const messages = useQuery({
    queryKey: ['conversation-messages', id],
    queryFn: () =>
      apiRequest<MessageListResponse>(`/v1/conversations/${id}/messages?limit=${MESSAGE_PAGE_SIZE}`, { token: accessToken }),
    enabled: Boolean(accessToken && id),
    refetchInterval: () => messengerPollInterval(MESSAGE_POLL_VISIBLE_MS, MESSAGE_POLL_HIDDEN_MS),
    refetchOnWindowFocus: true,
    refetchIntervalInBackground: false,
  })

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      if (id) void qc.invalidateQueries({ queryKey: ['conversation-messages', id] })
      void qc.invalidateQueries({ queryKey: ['conversations'] })
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onVisible)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', onVisible)
    }
  }, [id, qc])

  useEffect(() => {
    setOlder([])
    setLocal([])
    setDraft('')
    setFile(null)
    setError(null)
    setNewBanner(false)
    stickToBottom.current = true
  }, [id])

  useEffect(() => {
    if (!file) {
      setFilePreview(null)
      return
    }
    const url = URL.createObjectURL(file)
    setFilePreview(url)
    return () => URL.revokeObjectURL(url)
  }, [file])

  const serverItems = messages.data?.items ?? []
  const lastServerMessageId = serverItems.length ? serverItems[serverItems.length - 1]?.id : null
  useEffect(() => {
    if (!accessToken || !id) return
    const timer = window.setTimeout(() => {
      void apiRequest(`/v1/conversations/${id}/read`, { method: 'POST', token: accessToken })
        .then(() => qc.invalidateQueries({ queryKey: ['conversations'] }))
        .catch(() => undefined)
    }, 450)
    return () => window.clearTimeout(timer)
  }, [accessToken, id, lastServerMessageId, qc])

  const merged = useMemo(
    () => mergeConversationMessages<LocalMessage>(older, serverItems, local),
    [older, serverItems, local],
  )

  useEffect(() => {
    const el = historyRef.current
    if (!el) return
    const latest = merged[merged.length - 1]
    if (!latest) return
    if (stickToBottom.current) {
      el.scrollTop = el.scrollHeight
      setNewBanner(false)
    } else if (latest.sender_user_id !== user?.id && latest.status !== 'sending') {
      setNewBanner(true)
    }
  }, [merged.length, merged, user?.id])

  useEffect(() => {
    setHasMore(Boolean(messages.data?.has_more))
  }, [messages.data?.has_more, id])

  const items = list.data?.items ?? []
  const peerParticipant = conversation.data?.participants.find((p) => p.user_id !== user?.id)
  const peer = conversation.data?.peer_name || peerParticipant?.display_name || 'Собеседник'
  const peerUserId = peerParticipant?.user_id
  const bookMasterId = bookingMasterUserId(conversation.data, user?.id)
  const emptyAction = emptyMessengerAction(cabinet.kind)
  const showList = mode === 'overlay' ? !id : true
  const showThread = Boolean(id)

  const contacts = useQuery({
    queryKey: ['contacts'],
    queryFn: () => listContacts(accessToken, { limit: 100 }),
    enabled: Boolean(accessToken && id && peerUserId),
  })
  const peerContact = (contacts.data?.items ?? []).find((c) => c.user_id === peerUserId)
  const addPeerMut = useMutation({
    mutationFn: () => addContact(accessToken, { user_id: peerUserId! }),
    onSuccess: () => {
      toast.success('Контакт добавлен')
      void qc.invalidateQueries({ queryKey: ['contacts'] })
    },
    onError: (e) => toast.error(userError(e, 'Не удалось добавить в контакты')),
  })

  async function loadOlder() {
    if (!id || !accessToken || loadingOlder || !hasMore) return
    const oldest = merged[0]
    if (!oldest?.created_at) return
    const el = historyRef.current
    const prevHeight = el?.scrollHeight ?? 0
    setLoadingOlder(true)
    try {
      const params = new URLSearchParams({
        limit: String(MESSAGE_PAGE_SIZE),
        before: oldest.created_at,
        before_id: oldest.id,
      })
      const res = await apiRequest<MessageListResponse>(
        `/v1/conversations/${id}/messages?${params}`,
        { token: accessToken },
      )
      setOlder((cur) => mergeConversationMessages(res.items ?? [], cur, []))
      setHasMore(Boolean(res.has_more))
      requestAnimationFrame(() => {
        if (!el) return
        el.scrollTop = el.scrollHeight - prevHeight
      })
    } catch (e) {
      setError(userError(e, 'Не удалось загрузить сообщения'))
    } finally {
      setLoadingOlder(false)
    }
  }

  function onHistoryScroll() {
    const el = historyRef.current
    if (!el) return
    stickToBottom.current = isNearBottom(el)
    if (stickToBottom.current) setNewBanner(false)
    if (el.scrollTop < 48) void loadOlder()
  }

  async function sendNow(retry?: LocalMessage) {
    if (!id || !accessToken || pending) return
    const text = retry?.body ?? draft
    const attachment = retry?.file ?? file
    if (!canSendMessage(text, attachment)) return
    const banned = moderationError(text)
    if (banned) {
      setError(banned)
      toast.error(banned)
      return
    }
    const mimeErr = attachment ? validateMediaFile(attachment, { allowVideo: true }) : null
    if (mimeErr) {
      setError(mimeErr)
      return
    }
    const clientId = retry?.client_id ?? `local-${Date.now()}`
    const optimistic: LocalMessage = retry ?? {
      id: clientId,
      client_id: clientId,
      conversation_id: id,
      sender_user_id: user?.id ?? '',
      kind: attachment?.type.startsWith('video/') ? 'video' : attachment ? 'image' : 'text',
      body: text.trim(),
      created_at: new Date().toISOString(),
      status: 'sending',
      file: attachment ?? undefined,
    }
    if (!retry) {
      setLocal((cur) => [...cur, { ...optimistic, status: 'sending' }])
      setDraft('')
      setFile(null)
    } else {
      setLocal((cur) => cur.map((m) => (m.client_id === clientId ? { ...m, status: 'sending' } : m)))
    }
    setPending(true)
    setError(null)
    stickToBottom.current = true
    try {
      let mediaId: string | undefined
      if (attachment) {
        const uploaded = await uploadMedia(attachment, 'message', accessToken, undefined, {
          allowVideo: true,
          preservePurpose: true,
        })
        mediaId = uploaded.id
      }
      const saved = await apiRequest<ChatMessage>(`/v1/conversations/${id}/messages`, {
        method: 'POST',
        token: accessToken,
        body: { body: text.trim(), media_id: mediaId, client_id: clientId },
      })
      const confirmed: ChatMessage = { ...saved, client_id: saved.client_id || clientId }
      qc.setQueryData<MessageListResponse>(['conversation-messages', id], (prev) => {
        const items = prev?.items ?? []
        if (items.some((m) => m.id === confirmed.id || (confirmed.client_id && m.client_id === confirmed.client_id))) {
          return prev ?? { items, has_more: false }
        }
        return { ...(prev ?? { has_more: false }), items: [...items, confirmed] }
      })
      setLocal((cur) => cur.filter((m) => m.client_id !== clientId && m.id !== confirmed.id))
      await qc.invalidateQueries({ queryKey: ['conversation-messages', id] })
      await qc.invalidateQueries({ queryKey: ['conversations'] })
    } catch (e) {
      const msg = userError(e, 'Не удалось отправить сообщение')
      setError(msg)
      toast.error(msg)
      setLocal((cur) => cur.map((m) => (m.client_id === clientId ? { ...m, status: 'failed', body: text.trim(), file: attachment ?? m.file } : m)))
    } finally {
      setPending(false)
    }
  }

  function onComposerKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key !== 'Enter' || e.shiftKey || composing.current) return
    e.preventDefault()
    void sendNow()
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    void sendNow()
  }

  function stripMessageLocally(messageId: string) {
    const strip = (items: ChatMessage[]) => items.filter((m) => m.id !== messageId)
    qc.setQueryData<MessageListResponse>(['conversation-messages', id], (prev) =>
      prev ? { ...prev, items: strip(prev.items) } : prev,
    )
    setOlder((cur) => strip(cur))
    setLocal((cur) => cur.filter((m) => m.id !== messageId))
  }

  async function hideMessage(msg: ChatMessage) {
    if (!accessToken || !id || msg.status === 'sending' || msg.status === 'failed') return
    setMenuMessage(null)
    try {
      await apiRequest(`/v1/conversations/${id}/messages/${msg.id}`, {
        method: 'DELETE',
        token: accessToken,
      })
      stripMessageLocally(msg.id)
      toast.success('Сообщение удалено у вас')
      await qc.invalidateQueries({ queryKey: ['conversations'] })
      await qc.invalidateQueries({ queryKey: ['conversation-messages', id] })
    } catch (e) {
      toast.error(userError(e, 'Не удалось удалить сообщение'))
    }
  }

  async function deleteMessageForAll(msg: ChatMessage) {
    if (!accessToken || !id || msg.status === 'sending' || msg.status === 'failed') return
    setDeleteForAllBusy(true)
    try {
      await apiRequest(`/v1/conversations/${id}/messages/${msg.id}/delete-for-all`, {
        method: 'POST',
        token: accessToken,
        body: {},
      })
      stripMessageLocally(msg.id)
      setDeleteForAllMessage(null)
      toast.success('Сообщение удалено для всех')
      await qc.invalidateQueries({ queryKey: ['conversations'] })
      await qc.invalidateQueries({ queryKey: ['conversation-messages', id] })
      await qc.invalidateQueries({ queryKey: ['notifications'] })
    } catch (e) {
      toast.error(userError(e, 'Не удалось удалить сообщение для всех'))
    } finally {
      setDeleteForAllBusy(false)
    }
  }

  async function forwardToConversation(targetId: string) {
    if (!accessToken || !id || !forwardMessage) return
    setForwardBusy(true)
    try {
      const clientId = `fwd-${Date.now()}`
      await apiRequest<ChatMessage>(`/v1/conversations/${id}/messages/${forwardMessage.id}/forward`, {
        method: 'POST',
        token: accessToken,
        body: { conversation_id: targetId, client_id: clientId },
      })
      toast.success('Сообщение переслано')
      setForwardMessage(null)
      await qc.invalidateQueries({ queryKey: ['conversations'] })
      if (targetId === id) {
        await qc.invalidateQueries({ queryKey: ['conversation-messages', id] })
      } else {
        onSelectConversation(targetId)
      }
    } catch (e) {
      toast.error(userError(e, 'Не удалось переслать сообщение'))
    } finally {
      setForwardBusy(false)
    }
  }

  function pickFile(next: File | null) {
    if (!next) {
      setFile(null)
      setCropFile(null)
      return
    }
    const err = validateMediaFile(next, { allowVideo: true })
    if (err) {
      setError(err)
      return
    }
    setError(null)
    if (shouldOpenImageCrop(next)) {
      setCropFile(next)
      return
    }
    setFile(next)
  }

  const listBlock = (
    <section className="messenger-list" data-testid="conversations-list">
      <div className="messenger-list-head">
        <h2>Диалоги</h2>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          <Link
            className="btn btn-secondary btn-compact"
            to="/contacts"
            state={{ openQr: true }}
            data-testid="messenger-my-qr"
          >
            Мой QR
          </Link>
          <button
            className="btn btn-primary btn-compact"
            type="button"
            onClick={() => setPickerOpen(true)}
            data-testid="messenger-new-chat"
          >
            Новый чат
          </button>
          {onClose && (
            <button className="btn btn-secondary btn-compact" type="button" onClick={onClose} aria-label="Закрыть" data-overlay-initial-focus>
              Закрыть
            </button>
          )}
        </div>
      </div>
      <div className="messenger-filters stack-sm" data-testid="messenger-filters">
        <label className="field" htmlFor="messenger-search">
          <span className="sr-only">Поиск по имени</span>
          <input
            id="messenger-search"
            type="search"
            placeholder="Поиск по имени"
            value={listQ}
            onChange={(e) => setListQ(e.target.value)}
            autoComplete="off"
          />
        </label>
        <div className="row gap wrap messenger-filter-chips" role="group" aria-label="Фильтры диалогов">
          <button type="button" className={`chip${listType === '' ? ' active' : ''}`} onClick={() => setListType('')}>Все</button>
          <button type="button" className={`chip${listType === 'client_master' ? ' active' : ''}`} onClick={() => setListType('client_master')}>Клиент ↔ мастер</button>
          <button type="button" className={`chip${listType === 'master_supplier' ? ' active' : ''}`} onClick={() => setListType('master_supplier')}>Поставщик</button>
          <button type="button" className={`chip${unreadOnly ? ' active' : ''}`} onClick={() => setUnreadOnly((v) => !v)} aria-pressed={unreadOnly}>Непрочитанные</button>
        </div>
      </div>
      {list.isLoading && <div className="state-box">Загрузка…</div>}
      {list.isError && <ErrorBanner error={list.error} fallbackTitle="Не удалось загрузить диалоги" />}
      {!list.isLoading && items.length === 0 && (
        <EmptyState
          title={listQ || listType || unreadOnly ? 'Ничего не найдено' : 'Пока нет сообщений'}
          text={listQ || listType || unreadOnly ? 'Попробуйте изменить поиск или фильтры.' : emptyAction ? undefined : 'Новые сообщения появятся здесь.'}
          action={
            !listQ && !listType && !unreadOnly && emptyAction ? (
              <Link className="btn btn-secondary" to={emptyAction.to} onClick={onClose}>
                {emptyAction.label}
              </Link>
            ) : undefined
          }
        />
      )}
      <div className="messenger-list-scroll">
        {items.map((c) => {
          const name = c.peer_name || 'Собеседник'
          return (
            <button
              key={c.id}
              type="button"
              className={`messenger-row ${c.id === id ? 'is-selected' : ''}`}
              onClick={() => onSelectConversation(c.id)}
              data-testid={`conversation-${c.id}`}
            >
              <span className="messenger-avatar" aria-hidden="true">{peerInitials(name)}</span>
              <span className="messenger-row-body">
                <span className="row between">
                  <strong>{name}</strong>
                  {c.unread_count > 0 && (
                    <span className="badge badge-default" aria-label={`${c.unread_count} непрочитанных`}>
                      {c.unread_count}
                    </span>
                  )}
                </span>
                <span className="muted messenger-preview">{lastMessagePreview(c.last_message)}</span>
                <span className="muted messenger-meta">
                  {conversationTypeLabel(c.type)} · {formatMessageTime(c.last_message?.created_at || c.updated_at)}
                </span>
              </span>
            </button>
          )
        })}
      </div>
    </section>
  )

  const threadBlock = id ? (
    <section className="messenger-thread">
      <header className="messenger-thread-head">
        <button
          className="btn btn-ghost btn-compact messenger-back"
          type="button"
          onClick={() => onSelectConversation(null)}
          aria-label="К списку диалогов"
        >
          Назад
        </button>
        <div className="messenger-thread-title">
          <h2>{peer}</h2>
          <p className="muted">{conversation.data ? conversationTypeLabel(conversation.data.type) : 'Диалог'}</p>
        </div>
        <div className="messenger-thread-actions">
          {bookMasterId && (
            <Link
              className="btn btn-primary btn-compact"
              to={`/masters/${bookMasterId}`}
              data-testid="messenger-book-master"
            >
              Запись
            </Link>
          )}
          {peerUserId && (
            peerContact ? (
              <span className="badge badge-success" data-testid="messenger-in-contacts">В контактах</span>
            ) : (
              <button
                className="btn btn-secondary btn-compact"
                type="button"
                disabled={addPeerMut.isPending}
                onClick={() => addPeerMut.mutate()}
                data-testid="messenger-add-contact"
              >
                В контакты
              </button>
            )
          )}
          {onClose && mode === 'overlay' && showThread && !showList && (
            <button className="btn btn-secondary btn-compact" type="button" onClick={onClose} aria-label="Закрыть">
              Закрыть
            </button>
          )}
        </div>
      </header>
      {conversation.isError && <ErrorBanner error={conversation.error} fallbackTitle="Нет доступа к диалогу" />}
      {error && <ErrorBanner error={error} fallbackTitle="Не удалось отправить сообщение" />}
      <div
        className="messenger-history"
        data-testid="message-history"
        ref={historyRef}
        onScroll={onHistoryScroll}
      >
        {loadingOlder && <p className="muted chat-load-older">Загрузка предыдущих сообщений…</p>}
        {messages.isLoading && <div className="state-box">Загрузка сообщений…</div>}
        {messages.isError && <ErrorBanner error={messages.error} fallbackTitle="Не удалось загрузить сообщения" />}
        {!messages.isLoading && merged.length === 0 && <p className="muted">Напишите первое сообщение.</p>}
        {merged.map((m, index) => {
          const own = m.sender_user_id === user?.id
          const dayLabel = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' }).format(new Date(m.created_at))
          const prev = index > 0 ? merged[index - 1] : null
          const prevDay = prev
            ? new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' }).format(new Date(prev.created_at))
            : null
          const showDay = dayLabel !== prevDay
          return (
            <div key={m.client_id || m.id} className="chat-row">
              {showDay ? <div className="chat-day-sep">{dayLabel}</div> : null}
              <article
                className={`chat-bubble ${own ? 'is-own' : 'is-in'} ${m.status === 'failed' ? 'is-failed' : ''}`}
              >
                {m.forwarded_from_message_id ? (
                  <p className="chat-forward-label muted">
                    Переслано{m.forwarded_from_sender_name ? ` · ${m.forwarded_from_sender_name}` : ''}
                  </p>
                ) : null}
                {m.deleted_at ? (
                  <p className="chat-bubble-text muted">Сообщение удалено</p>
                ) : (
                  <>
                    {m.body ? <p className="chat-bubble-text">{m.body}</p> : null}
                    {m.media_id && m.status !== 'sending' && (
                      <ChatMedia
                        mediaId={m.media_id}
                        token={accessToken}
                        kind={m.kind}
                        alt={m.kind === 'video' ? 'Видео' : 'Фото'}
                        onOpenImage={() => setLightbox(m.media_id!)}
                      />
                    )}
                    {m.file && !m.media_id && (
                      <PendingAttach file={m.file} />
                    )}
                  </>
                )}
                <div className="chat-bubble-footer">
                  <span className="chat-bubble-meta">
                    {formatMessageTime(m.created_at)}
                    {own && m.status === 'sending' ? ' · Отправка' : ''}
                    {own && m.status === 'failed' ? ' · Не отправлено' : ''}
                  </span>
                  {m.status !== 'sending' && m.status !== 'failed' && !m.deleted_at && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-compact chat-bubble-menu-btn"
                      aria-label="Действия с сообщением"
                      data-testid={`message-menu-${m.id}`}
                      onClick={() => setMenuMessage(m)}
                    >
                      ⋯
                    </button>
                  )}
                </div>
                {m.status === 'failed' && (
                  <button className="btn btn-ghost btn-compact" type="button" onClick={() => void sendNow(m)}>
                    Повторить
                  </button>
                )}
              </article>
            </div>
          )
        })}
      </div>
      {newBanner && (
        <button
          className="chat-new-msg"
          type="button"
          onClick={() => {
            const el = historyRef.current
            if (el) el.scrollTop = el.scrollHeight
            stickToBottom.current = true
            setNewBanner(false)
          }}
        >
          Новое сообщение
        </button>
      )}
      <form className="messenger-composer" onSubmit={onSubmit}>
        {file && (
          <div className="composer-preview">
            {file.type.startsWith('video/') ? (
              <video src={filePreview ?? undefined} muted playsInline />
            ) : (
              <img src={filePreview ?? undefined} alt="Предпросмотр" />
            )}
            <button className="btn btn-ghost btn-compact" type="button" onClick={() => setFile(null)} aria-label="Убрать файл">
              Убрать
            </button>
          </div>
        )}
        <div className="composer-row">
          <input
            ref={fileInputRef}
            type="file"
            accept={MEDIA_ACCEPT_IMAGE_OR_VIDEO}
            hidden
            onChange={(e) => {
              pickFile(e.target.files?.[0] ?? null)
              e.target.value = ''
            }}
          />
          <button
            className="btn btn-secondary composer-attach"
            type="button"
            aria-label="Прикрепить фото или видео"
            onClick={() => fileInputRef.current?.click()}
          >
            <AppIcon name="attach" size={20} />
          </button>
          <label className="visually-hidden" htmlFor={`message-body-${mode}`}>Сообщение</label>
          <textarea
            id={`message-body-${mode}`}
            data-testid="message-composer"
            rows={1}
            value={draft}
            maxLength={MAX_MESSAGE_CHARS}
            placeholder="Сообщение"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onComposerKey}
            onCompositionStart={() => { composing.current = true }}
            onCompositionEnd={() => { composing.current = false }}
          />
          <button
            className="btn btn-primary composer-send"
            type="submit"
            data-testid="send-message"
            aria-label="Отправить"
            disabled={pending || !canSendMessage(draft, file)}
          >
            <AppIcon name="send" size={20} />
          </button>
        </div>
      </form>
    </section>
  ) : null

  return (
    <div className={`messenger-app messenger-app--${mode} ${id ? 'has-thread' : ''}`}>
      {showList && listBlock}
      {showThread && threadBlock}
      <ContactPickerModal open={pickerOpen} onClose={() => setPickerOpen(false)} />
      <Drawer
        open={Boolean(menuMessage)}
        onClose={() => setMenuMessage(null)}
        title="Сообщение"
        label="Действия с сообщением"
      >
        <div className="stack gap messenger-msg-actions">
          <button
            type="button"
            className="btn btn-secondary btn-block"
            data-testid="message-forward"
            onClick={() => {
              if (!menuMessage) return
              setForwardMessage(menuMessage)
              setMenuMessage(null)
            }}
          >
            Переслать
          </button>
          <button
            type="button"
            className="btn btn-danger btn-block"
            data-testid="message-delete"
            onClick={() => {
              if (menuMessage) void hideMessage(menuMessage)
            }}
          >
            Удалить у себя
          </button>
          {menuMessage && menuMessage.sender_user_id === user?.id && menuMessage.status !== 'sending' && menuMessage.status !== 'failed' && (
            <button
              type="button"
              className="btn btn-danger btn-block"
              data-testid="message-delete-for-all"
              onClick={() => {
                setDeleteForAllMessage(menuMessage)
                setMenuMessage(null)
              }}
            >
              Удалить для всех
            </button>
          )}
          <button type="button" className="btn btn-ghost btn-block" onClick={() => setMenuMessage(null)}>
            Отмена
          </button>
        </div>
      </Drawer>
      <Modal
        open={Boolean(deleteForAllMessage)}
        onClose={() => !deleteForAllBusy && setDeleteForAllMessage(null)}
        title="Удалить для всех?"
        label="Подтверждение удаления сообщения для всех участников"
      >
        <div className="stack gap">
          <p data-testid="message-delete-for-all-warning">
            Сообщение исчезнет у всех участников диалога и будет удалено из серверных уведомлений.
            Это действие нельзя отменить.
          </p>
          <button
            type="button"
            className="btn btn-danger btn-block"
            data-testid="message-delete-for-all-confirm"
            disabled={deleteForAllBusy}
            onClick={() => {
              if (deleteForAllMessage) void deleteMessageForAll(deleteForAllMessage)
            }}
          >
            {deleteForAllBusy ? 'Удаляем…' : 'Удалить для всех'}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-block"
            disabled={deleteForAllBusy}
            onClick={() => setDeleteForAllMessage(null)}
          >
            Отмена
          </button>
        </div>
      </Modal>
      <Modal
        open={Boolean(forwardMessage)}
        onClose={() => !forwardBusy && setForwardMessage(null)}
        title="Переслать в диалог"
        label="Выбор диалога для пересылки"
      >
        <div className="stack gap messenger-forward-list">
          <p className="muted">Выберите существующий диалог. Можно переслать текст и вложения.</p>
          {(list.data?.items ?? [])
            .filter((c) => c.id)
            .map((c) => (
              <button
                key={c.id}
                type="button"
                className="btn btn-secondary btn-block messenger-forward-row"
                disabled={forwardBusy}
                data-testid={`forward-to-${c.id}`}
                onClick={() => void forwardToConversation(c.id)}
              >
                <span className="messenger-forward-peer">{c.peer_name || 'Диалог'}</span>
                <span className="muted">{conversationTypeLabel(c.type)}</span>
              </button>
            ))}
          {(list.data?.items.length ?? 0) === 0 && (
            <EmptyState title="Нет диалогов" text="Сначала начните переписку с контактом." />
          )}
        </div>
      </Modal>
      <Overlay
        open={Boolean(lightbox)}
        onClose={() => setLightbox(null)}
        closeOnAnyClick
        label="Просмотр изображения"
        className="kb-lightbox overlay-scrim"
      >
        {lightbox && <MediaImage mediaId={lightbox} token={accessToken} alt="Вложение" />}
      </Overlay>
      <ImageCropEditor
        open={Boolean(cropFile)}
        file={cropFile}
        aspect={cropAspectForPurpose('message')}
        title="Вложение"
        confirmLabel="Готово"
        onCancel={() => {
          setCropFile(null)
          if (fileInputRef.current) fileInputRef.current.value = ''
        }}
        onPickAnother={() => {
          setCropFile(null)
          requestAnimationFrame(() => fileInputRef.current?.click())
        }}
        onConfirm={(cropped) => {
          setCropFile(null)
          setFile(cropped)
        }}
      />
    </div>
  )
}

function PendingAttach({ file }: { file: File }) {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    const url = URL.createObjectURL(file)
    setSrc(url)
    return () => URL.revokeObjectURL(url)
  }, [file])
  if (!src) return null
  if (file.type.startsWith('video/')) {
    return <video src={src} muted playsInline className="chat-pending-thumb" />
  }
  return <img src={src} alt="" className="chat-pending-thumb" />
}
