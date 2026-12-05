'use client'

// ---------------------------------------------------------------------------
// Раздел CRM «Instagram → Telegram» (только администратор).
//
// Включает и выключает автоматическую выгрузку, показывает, какой бот и канал
// используются, позволяет вести несколько аккаунтов-источников (действующая
// офисная страница и дополнительный @n15.realty) и проверять доступ реальным
// запросом к Instagram Graph API и Telegram Bot API.
//
// Сервер: src/lib/instagram-service.ts, правила — src/lib/instagram.ts.
// Существующая публикация объявлений на площадки (включая Telegram) не
// затрагивается: здесь отдельный журнал и отдельный проход.
// ---------------------------------------------------------------------------

import { useCallback, useEffect, useState, type FC } from 'react'

interface AccountUi {
  id: number
  label: string
  username: string
  igUserId: string
  apiMode: string
  enabled: boolean
  destinationChatId: string
  tokenFilled: boolean
  publishExistingOnFirstRun: boolean
  initialPostLimit: number
  lastSyncAt: string | null
  lastError: string
  tokenRefreshedAt: string | null
}

interface MirrorUi {
  id: number
  accountUsername: string
  mediaId: string
  mediaType: string
  productType: string
  status: string
  permalink: string
  caption: string
  publishedAt: string | null
  sentAt: string | null
  attempts: number
  error: string
  telegramMessageIds: unknown
}

interface BoardUi {
  enabled: boolean
  botMode: 'platform' | 'own'
  destinationChatId: string
  destinationTitle: string
  botUsername: string
  botTokenFilled: boolean
  botTokenSource: 'instagram' | 'platform' | 'env' | null
  lastRunAt: string | null
  nextRunAt: string | null
  lastReport: string
  accounts: AccountUi[]
  recent: MirrorUi[]
}

interface AccountDraft {
  label: string
  username: string
  igUserId: string
  apiMode: string
  accessToken: string
  enabled: boolean
  destinationChatId: string
  publishExistingOnFirstRun: boolean
  initialPostLimit: number
}

interface TestUi {
  ok: boolean
  username?: string
  mediaCount?: number
  botUsername?: string
  chatTitle?: string
  isAdmin?: boolean
  warning?: string
  error?: string
}

const inputStyle: React.CSSProperties = {
  border: '1px solid #cfc5b5',
  borderRadius: 7,
  background: '#fff',
  padding: '10px 12px',
  fontSize: 12,
  color: '#25241f',
  width: '100%',
  minHeight: 44,
  boxSizing: 'border-box',
}

const labelStyle: React.CSSProperties = { display: 'block', fontSize: 10, color: '#6f6a61', marginBottom: 4 }

const btnGold: React.CSSProperties = {
  border: 0,
  borderRadius: 7,
  background: '#2f4a3a',
  color: '#fff',
  padding: '10px 16px',
  minHeight: 44,
  fontSize: 10,
  textTransform: 'uppercase',
  letterSpacing: '.08em',
  cursor: 'pointer',
}

const btnQuiet: React.CSSProperties = {
  border: '1px solid #cfc5b5',
  borderRadius: 7,
  background: '#fff',
  color: '#5f5a51',
  padding: '10px 16px',
  minHeight: 44,
  fontSize: 10,
  textTransform: 'uppercase',
  letterSpacing: '.07em',
  cursor: 'pointer',
}

const btnDanger: React.CSSProperties = {
  border: '1px solid #e3cfc7',
  borderRadius: 7,
  background: '#fff',
  color: '#9b4e43',
  padding: '10px 16px',
  minHeight: 44,
  fontSize: 10,
  textTransform: 'uppercase',
  letterSpacing: '.07em',
  cursor: 'pointer',
}

const STATUS_STYLE: Record<string, { bg: string; color: string; label: string }> = {
  sent: { bg: '#e6efe1', color: '#3f6b34', label: 'Отправлено' },
  pending: { bg: '#fbf3e2', color: '#8b6a2b', label: 'Ожидает' },
  skipped: { bg: '#ece8e0', color: '#716b62', label: 'Пропущено' },
  error: { bg: '#f6e2dc', color: '#9b4e43', label: 'Ошибка' },
}

const fmtMoment = (iso?: string | null): string => {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

const emptyAccount = (overrides?: Partial<AccountDraft>): AccountDraft => ({
  label: '',
  username: '',
  igUserId: '',
  apiMode: 'instagram',
  accessToken: '',
  enabled: false,
  destinationChatId: '',
  publishExistingOnFirstRun: false,
  initialPostLimit: 1,
  ...overrides,
})

const draftFromAccount = (account: AccountUi): AccountDraft => ({
  label: account.label,
  username: account.username,
  igUserId: account.igUserId,
  apiMode: account.apiMode,
  accessToken: '',
  enabled: account.enabled,
  destinationChatId: account.destinationChatId,
  publishExistingOnFirstRun: account.publishExistingOnFirstRun,
  initialPostLimit: account.initialPostLimit,
})

const mediaLabel = (row: MirrorUi): string => {
  const type = String(row.mediaType || '').toUpperCase()
  const product = String(row.productType || '').toUpperCase()
  if (type === 'CAROUSEL_ALBUM') return 'Карусель'
  if (product === 'REELS') return 'Reels'
  if (type === 'VIDEO') return 'Видео'
  if (type === 'IMAGE') return 'Фото'
  return type || '—'
}

export const InstagramMirror: FC = () => {
  const [board, setBoard] = useState<BoardUi | null>(null)
  const [loadErr, setLoadErr] = useState('')
  const [notice, setNotice] = useState<{ kind: 'ok' | 'warn'; text: string } | null>(null)
  const [busy, setBusy] = useState('')
  const [settings, setSettings] = useState({
    enabled: false,
    botMode: 'platform' as 'platform' | 'own',
    destinationChatId: '@nedvizhimost15',
    botToken: '',
  })
  const [drafts, setDrafts] = useState<Record<number, AccountDraft>>({})
  const [newAccount, setNewAccount] = useState<AccountDraft>(() =>
    emptyAccount({ label: 'N15 Realty', username: 'n15.realty' }),
  )
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null)

  const applyBoard = useCallback((next: BoardUi) => {
    setBoard(next)
    setSettings({
      enabled: next.enabled,
      botMode: next.botMode,
      destinationChatId: next.destinationChatId,
      botToken: '',
    })
    const nextDrafts: Record<number, AccountDraft> = {}
    for (const account of next.accounts) nextDrafts[account.id] = draftFromAccount(account)
    setDrafts(nextDrafts)
  }, [])

  const action = useCallback(async (payload: Record<string, unknown>, busyKey: string) => {
    setBusy(busyKey)
    setNotice(null)
    try {
      const res = await fetch('/api/platforms/instagram', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload),
      })
      const data = (await res.json()) as {
        error?: string
        board?: BoardUi
        test?: TestUi
        result?: { sent?: number; skipped?: number; errors?: number; report?: string[] }
      }
      if (!res.ok) throw new Error(data.error || 'Не удалось выполнить действие')
      return data
    } catch (error) {
      setNotice({ kind: 'warn', text: error instanceof Error && error.message ? error.message : 'Не удалось выполнить действие' })
      return null
    } finally {
      setBusy('')
    }
  }, [])

  const load = useCallback(async () => {
    setLoadErr('')
    try {
      const res = await fetch('/api/platforms/instagram', { credentials: 'include' })
      const data = (await res.json()) as { error?: string; board?: BoardUi }
      if (!res.ok || !data.board) throw new Error(data.error || '')
      applyBoard(data.board)
    } catch {
      setLoadErr('Не удалось загрузить настройки выгрузки Instagram')
    }
  }, [applyBoard])

  useEffect(() => {
    void Promise.resolve().then(() => load())
  }, [load])

  const saveSettings = useCallback(async () => {
    const data = await action(
      {
        action: 'saveSettings',
        settings: {
          enabled: settings.enabled,
          botMode: settings.botMode,
          destinationChatId: settings.destinationChatId,
          ...(settings.botToken.trim() ? { botToken: settings.botToken.trim() } : {}),
        },
      },
      'saveSettings',
    )
    if (!data?.board) return
    applyBoard(data.board)
    setNotice({ kind: 'ok', text: 'Настройки выгрузки сохранены' })
  }, [action, applyBoard, settings])

  const saveAccount = useCallback(
    async (id?: number) => {
      const draft = id ? drafts[id] : newAccount
      if (!draft) return
      if (!draft.label.trim() || !draft.username.trim() || !draft.igUserId.trim()) {
        setNotice({ kind: 'warn', text: 'Заполните название, имя аккаунта и Instagram user id' })
        return
      }
      const data = await action(
        {
          action: 'saveAccount',
          account: {
            ...(id ? { id } : {}),
            label: draft.label.trim(),
            username: draft.username.trim(),
            igUserId: draft.igUserId.trim(),
            apiMode: draft.apiMode,
            enabled: draft.enabled,
            destinationChatId: draft.destinationChatId.trim(),
            publishExistingOnFirstRun: draft.publishExistingOnFirstRun,
            initialPostLimit: draft.initialPostLimit,
            ...(draft.accessToken.trim() ? { accessToken: draft.accessToken.trim() } : {}),
          },
        },
        `saveAccount:${id || 'new'}`,
      )
      if (!data?.board) return
      applyBoard(data.board)
      if (!id) setNewAccount(emptyAccount({ label: 'N15 Realty', username: 'n15.realty' }))
      setNotice({ kind: 'ok', text: id ? 'Аккаунт сохранён' : 'Аккаунт добавлен' })
    },
    [action, applyBoard, drafts, newAccount],
  )

  const deleteAccount = useCallback(
    async (id: number) => {
      const data = await action({ action: 'deleteAccount', id }, `delete:${id}`)
      setConfirmDelete(null)
      if (!data?.board) return
      applyBoard(data.board)
      setNotice({ kind: 'ok', text: 'Аккаунт удалён из списка источников' })
    },
    [action, applyBoard],
  )

  const testAccount = useCallback(
    async (id: number) => {
      const data = await action({ action: 'testAccount', id }, `testAccount:${id}`)
      if (!data?.test) return
      if (data.test.ok) {
        const count = typeof data.test.mediaCount === 'number' ? `, публикаций доступно для чтения: ${data.test.mediaCount}` : ''
        setNotice({ kind: 'ok', text: `Instagram принял токен${data.test.username ? ` (@${data.test.username})` : ''}${count}` })
        void load()
      } else {
        setNotice({ kind: 'warn', text: data.test.error || 'Instagram отклонил доступ' })
      }
    },
    [action, load],
  )

  const testTelegram = useCallback(async () => {
    const data = await action({ action: 'testTelegram' }, 'testTelegram')
    if (!data?.test) return
    if (data.board) applyBoard(data.board)
    if (!data.test.ok) {
      setNotice({ kind: 'warn', text: data.test.error || 'Telegram отклонил доступ' })
      return
    }
    const bot = data.test.botUsername ? `Бот ${data.test.botUsername}` : 'Бот'
    const chat = data.test.chatTitle ? `, канал ${data.test.chatTitle}` : ''
    setNotice({
      kind: data.test.isAdmin ? 'ok' : 'warn',
      text: data.test.isAdmin ? `${bot}${chat}: доступ к публикации есть` : data.test.warning || `${bot}${chat}: нет прав администратора`,
    })
  }, [action, applyBoard])

  const syncNow = useCallback(async () => {
    const data = await action({ action: 'syncNow' }, 'syncNow')
    if (!data) return
    if (data.board) applyBoard(data.board)
    const result = data.result
    if (result) {
      const text = `Проход выполнен: отправлено ${result.sent ?? 0}, пропущено ${result.skipped ?? 0}, ошибок ${result.errors ?? 0}`
      setNotice({ kind: (result.errors ?? 0) > 0 ? 'warn' : 'ok', text })
    }
  }, [action, applyBoard])

  if (!board && !loadErr) {
    return (
      <div
        aria-busy="true"
        style={{ marginTop: 22, background: '#fff', border: '1px solid #e8dfd0', borderRadius: 10, padding: '16px 18px' }}
      >
        <b style={{ fontSize: 18, color: '#25241f', fontFamily: "'New Standard', Georgia, serif", fontWeight: 400 }}>
          Instagram → Telegram
        </b>
        <div style={{ marginTop: 14, display: 'grid', gap: 8 }} aria-hidden="true">
          {[88, 64, 76, 52].map((width, index) => (
            <div key={index} style={{ height: 12, width: `${width}%`, borderRadius: 6, background: '#f0ebe2' }} />
          ))}
        </div>
        <div style={{ marginTop: 10, fontSize: 11, color: '#6f6a61' }}>Загружаем настройки выгрузки…</div>
      </div>
    )
  }

  if (loadErr) {
    return (
      <div style={{ marginTop: 18, background: '#fff', border: '1px solid #e8dfd0', borderRadius: 10, padding: '14px 16px' }}>
        <b style={{ fontSize: 16, fontFamily: "'New Standard', Georgia, serif", fontWeight: 400 }}>Instagram → Telegram</b>
        <p style={{ marginTop: 8, fontSize: 12, color: '#9b4e43' }}>{loadErr}</p>
      </div>
    )
  }

  const tokenSourceText =
    board?.botTokenSource === 'instagram'
      ? `свой бот${board.botUsername ? ` (${board.botUsername})` : ''}`
      : board?.botTokenSource === 'platform'
        ? `бот из «Интеграций площадок»${board.botUsername ? ` (${board.botUsername})` : ''}`
        : board?.botTokenSource === 'env'
          ? 'бот из переменной окружения сервера'
          : 'токен бота не задан'

  return (
    <div style={{ marginTop: 22, background: '#fff', border: '1px solid #e8dfd0', borderRadius: 10, padding: '16px 18px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <b style={{ fontSize: 18, color: '#25241f', fontFamily: "'New Standard', Georgia, serif", fontWeight: 400 }}>
          Instagram → Telegram
        </b>
        <span
          style={{
            padding: '4px 10px',
            borderRadius: 999,
            fontSize: 9,
            textTransform: 'uppercase',
            letterSpacing: '.06em',
            background: board?.enabled ? '#e6efe1' : '#ece8e0',
            color: board?.enabled ? '#3f6b34' : '#716b62',
          }}
        >
          {board?.enabled ? 'Выгрузка включена' : 'Выгрузка выключена'}
        </span>
      </div>
      <p style={{ margin: '6px 0 0', fontSize: 12, color: '#6f6a61', lineHeight: 1.6, maxWidth: 780 }}>
        Новые публикации выбранных аккаунтов Instagram (фото, карусели, Reels и описания) автоматически уходят в
        Telegram. Работает через официальный Instagram API и Telegram Bot API — без сторонних платных сервисов.
        Существующая публикация объявлений на площадки не меняется.
      </p>

      {notice && (
        <div
          style={{
            marginTop: 12,
            padding: '10px 14px',
            borderRadius: 8,
            fontSize: 11,
            lineHeight: 1.5,
            background: notice.kind === 'ok' ? '#e6efe1' : '#f7e6cf',
            color: notice.kind === 'ok' ? '#3f6b34' : '#8b5a2b',
          }}
        >
          {notice.text}
        </div>
      )}

      {/* --- Общие настройки --- */}
      <div style={{ marginTop: 16, border: '1px solid #f2ece1', borderRadius: 9, padding: '12px 14px', background: '#fdfbf7' }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(180px, 220px) minmax(220px, 1fr)', gap: 12 }}>
          <div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: '#25241f', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={settings.enabled}
                onChange={(event) => setSettings((prev) => ({ ...prev, enabled: event.target.checked }))}
              />
              Автоматическая выгрузка
            </label>
            <div style={{ marginTop: 4, fontSize: 10, color: '#777267' }}>
              Выключение не стирает журнал и не останавливает существующие интеграции.
            </div>
          </div>
          <div>
            <label style={labelStyle}>Канал назначения</label>
            <input
              aria-label="Канал назначения"
              style={inputStyle}
              value={settings.destinationChatId}
              onChange={(event) => setSettings((prev) => ({ ...prev, destinationChatId: event.target.value }))}
              placeholder="@nedvizhimost15"
            />
            <div style={{ marginTop: 4, fontSize: 10, color: '#777267' }}>
              {board?.destinationTitle ? `Последняя проверка: ${board.destinationTitle}` : 'Бот должен быть администратором канала.'}
            </div>
          </div>
          <div>
            <label style={labelStyle}>Бот для публикации</label>
            <select
              aria-label="Бот для публикации"
              style={inputStyle}
              value={settings.botMode}
              onChange={(event) => setSettings((prev) => ({ ...prev, botMode: event.target.value as 'platform' | 'own' }))}
            >
              <option value="platform">Бот из «Интеграций площадок» (существующая привязка)</option>
              <option value="own">Свой бот (токен ниже)</option>
            </select>
            <div style={{ marginTop: 4, fontSize: 10, color: '#777267' }}>Сейчас используется: {tokenSourceText}.</div>
          </div>
          <div>
            <label style={labelStyle}>Токен своего бота {board?.botTokenFilled ? '(сохранён — оставьте пустым, чтобы не менять)' : ''}</label>
            <input
              aria-label="Токен своего бота"
              type="password"
              autoComplete="new-password"
              style={inputStyle}
              value={settings.botToken}
              onChange={(event) => setSettings((prev) => ({ ...prev, botToken: event.target.value }))}
              placeholder={board?.botTokenFilled ? '••••••••' : 'Токен от @BotFather'}
              disabled={settings.botMode !== 'own'}
            />
            <div style={{ marginTop: 4, fontSize: 10, color: '#777267' }}>
              Например, токен @Nedvizhimost15Bot. Не показывается и не возвращается через API.
            </div>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
          <button style={btnGold} onClick={() => void saveSettings()} disabled={!!busy}>
            {busy === 'saveSettings' ? 'Сохраняем…' : 'Сохранить настройки'}
          </button>
          <button style={btnQuiet} onClick={() => void testTelegram()} disabled={!!busy}>
            {busy === 'testTelegram' ? 'Проверяем…' : 'Проверить бота и канал'}
          </button>
          <button style={btnQuiet} onClick={() => void syncNow()} disabled={!!busy}>
            {busy === 'syncNow' ? 'Выполняем проход…' : 'Синхронизировать сейчас'}
          </button>
        </div>
        <div style={{ marginTop: 8, fontSize: 10, color: '#777267' }}>
          Последний проход: {fmtMoment(board?.lastRunAt)} · следующий: {fmtMoment(board?.nextRunAt)}
        </div>
      </div>

      {/* --- Аккаунты-источники --- */}
      <div style={{ marginTop: 18 }}>
        <div style={{ fontSize: 13, color: '#25241f', fontWeight: 600 }}>Источники публикаций</div>
        <div style={{ marginTop: 3, fontSize: 11, color: '#6f6a61' }}>
          Каждый аккаунт включается отдельно: подключение нового не отключает действующий источник.
        </div>

        <div style={{ marginTop: 10, display: 'grid', gap: 12 }}>
          {(board?.accounts || []).map((account) => {
            const draft = drafts[account.id] || draftFromAccount(account)
            const patch = (changes: Partial<AccountDraft>) =>
              setDrafts((prev) => ({ ...prev, [account.id]: { ...draft, ...changes } }))
            return (
              <div key={account.id} style={{ border: '1px solid #e8dfd0', borderRadius: 9, padding: '12px 14px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <b style={{ fontSize: 14, color: '#25241f', fontWeight: 600 }}>{account.label || account.username || `Аккаунт ${account.id}`}</b>
                  <span style={{ fontSize: 11, color: '#6f6a61' }}>@{account.username || '—'}</span>
                  <span
                    style={{
                      padding: '3px 9px',
                      borderRadius: 999,
                      fontSize: 9,
                      textTransform: 'uppercase',
                      letterSpacing: '.06em',
                      background: account.enabled ? '#e6efe1' : '#ece8e0',
                      color: account.enabled ? '#3f6b34' : '#716b62',
                    }}
                  >
                    {account.enabled ? 'Включён' : 'Выключен'}
                  </span>
                  <span style={{ fontSize: 10, color: account.tokenFilled ? '#3f6b34' : '#9b4e43' }}>
                    {account.tokenFilled ? 'токен задан' : 'токен не задан'}
                  </span>
                </div>

                <div style={{ marginTop: 10, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 10 }}>
                  <div>
                    <label style={labelStyle}>Название источника</label>
                    <input aria-label="Название источника" style={inputStyle} value={draft.label} onChange={(event) => patch({ label: event.target.value })} />
                  </div>
                  <div>
                    <label style={labelStyle}>Аккаунт Instagram (без @)</label>
                    <input aria-label="Аккаунт Instagram" style={inputStyle} value={draft.username} onChange={(event) => patch({ username: event.target.value })} />
                  </div>
                  <div>
                    <label style={labelStyle}>Instagram user id</label>
                    <input aria-label="Instagram user id" style={inputStyle} value={draft.igUserId} onChange={(event) => patch({ igUserId: event.target.value })} />
                  </div>
                  <div>
                    <label style={labelStyle}>Способ доступа</label>
                    <select aria-label="Способ доступа" style={inputStyle} value={draft.apiMode} onChange={(event) => patch({ apiMode: event.target.value })}>
                      <option value="instagram">Instagram Login (graph.instagram.com)</option>
                      <option value="facebook">Facebook Login (graph.facebook.com)</option>
                    </select>
                  </div>
                  <div>
                    <label style={labelStyle}>Токен доступа {account.tokenFilled ? '(сохранён)' : ''}</label>
                    <input
                      aria-label="Токен доступа Instagram"
                      type="password"
                      autoComplete="new-password"
                      style={inputStyle}
                      value={draft.accessToken}
                      onChange={(event) => patch({ accessToken: event.target.value })}
                      placeholder={account.tokenFilled ? '••••••••' : 'Долгоживущий токен'}
                    />
                  </div>
                  <div>
                    <label style={labelStyle}>Свой канал (необязательно)</label>
                    <input
                      aria-label="Свой канал для аккаунта"
                      style={inputStyle}
                      value={draft.destinationChatId}
                      onChange={(event) => patch({ destinationChatId: event.target.value })}
                      placeholder="Пусто — общий канал"
                    />
                  </div>
                </div>

                <div style={{ marginTop: 10, display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, color: '#25241f', cursor: 'pointer' }}>
                    <input type="checkbox" checked={draft.enabled} onChange={(event) => patch({ enabled: event.target.checked })} />
                    Выгружать публикации
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, color: '#25241f', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={draft.publishExistingOnFirstRun}
                      onChange={(event) => patch({ publishExistingOnFirstRun: event.target.checked })}
                    />
                    При первом запуске выгрузить последние
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 11, color: '#716b62' }}>
                    Сколько:
                    <input
                      aria-label="Сколько последних публикаций выгрузить"
                      type="number"
                      min={1}
                      max={5}
                      style={{ ...inputStyle, width: 72 }}
                      value={draft.initialPostLimit}
                      onChange={(event) => patch({ initialPostLimit: Number(event.target.value) || 1 })}
                      disabled={!draft.publishExistingOnFirstRun}
                    />
                  </label>
                </div>

                <div style={{ marginTop: 8, fontSize: 10, color: '#777267', lineHeight: 1.5 }}>
                  Последняя синхронизация: {fmtMoment(account.lastSyncAt)}
                  {account.lastError ? <span style={{ color: '#9b4e43' }}> · Ошибка: {account.lastError}</span> : ''}
                </div>

                <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                  <button style={btnGold} onClick={() => void saveAccount(account.id)} disabled={!!busy}>
                    {busy === `saveAccount:${account.id}` ? 'Сохраняем…' : 'Сохранить аккаунт'}
                  </button>
                  <button style={btnQuiet} onClick={() => void testAccount(account.id)} disabled={!!busy}>
                    {busy === `testAccount:${account.id}` ? 'Проверяем…' : 'Проверить доступ'}
                  </button>
                  {confirmDelete === account.id ? (
                    <>
                      <button style={btnDanger} onClick={() => void deleteAccount(account.id)} disabled={!!busy}>
                        Точно удалить
                      </button>
                      <button style={btnQuiet} onClick={() => setConfirmDelete(null)}>
                        Отмена
                      </button>
                    </>
                  ) : (
                    <button style={btnDanger} onClick={() => setConfirmDelete(account.id)}>
                      Удалить
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>

        {/* --- Новый аккаунт --- */}
        <div style={{ marginTop: 14, border: '1px dashed #d9cfbf', borderRadius: 9, padding: '12px 14px', background: '#fdfbf7' }}>
          <div style={{ fontSize: 13, color: '#25241f', fontWeight: 600 }}>Добавить аккаунт</div>
          <div style={{ marginTop: 3, fontSize: 11, color: '#6f6a61' }}>
            Для @n15.realty: укажите Instagram user id и долгоживущий токен из Meta for Developers. Для офисной
            страницы можно оставить её текущую привязку и добавить вторую запись отдельно.
          </div>
          <div style={{ marginTop: 10, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 10 }}>
            <div>
              <label style={labelStyle}>Название источника</label>
              <input aria-label="Название источника" style={inputStyle} value={newAccount.label} onChange={(event) => setNewAccount((prev) => ({ ...prev, label: event.target.value }))} />
            </div>
            <div>
              <label style={labelStyle}>Аккаунт Instagram (без @)</label>
              <input aria-label="Аккаунт Instagram" style={inputStyle} value={newAccount.username} onChange={(event) => setNewAccount((prev) => ({ ...prev, username: event.target.value }))} />
            </div>
            <div>
              <label style={labelStyle}>Instagram user id</label>
              <input aria-label="Instagram user id" style={inputStyle} value={newAccount.igUserId} onChange={(event) => setNewAccount((prev) => ({ ...prev, igUserId: event.target.value }))} />
            </div>
            <div>
              <label style={labelStyle}>Способ доступа</label>
              <select aria-label="Способ доступа" style={inputStyle} value={newAccount.apiMode} onChange={(event) => setNewAccount((prev) => ({ ...prev, apiMode: event.target.value }))}>
                <option value="instagram">Instagram Login (graph.instagram.com)</option>
                <option value="facebook">Facebook Login (graph.facebook.com)</option>
              </select>
            </div>
            <div>
              <label style={labelStyle}>Токен доступа</label>
              <input
                aria-label="Токен доступа Instagram"
                type="password"
                autoComplete="new-password"
                style={inputStyle}
                value={newAccount.accessToken}
                onChange={(event) => setNewAccount((prev) => ({ ...prev, accessToken: event.target.value }))}
                placeholder="Долгоживущий токен"
              />
            </div>
            <div>
              <label style={labelStyle}>Канал (необязательно)</label>
              <input
                aria-label="Канал для аккаунта"
                style={inputStyle}
                value={newAccount.destinationChatId}
                onChange={(event) => setNewAccount((prev) => ({ ...prev, destinationChatId: event.target.value }))}
                placeholder="Пусто — общий канал"
              />
            </div>
          </div>
          <div style={{ marginTop: 10, display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, color: '#25241f', cursor: 'pointer' }}>
              <input type="checkbox" checked={newAccount.enabled} onChange={(event) => setNewAccount((prev) => ({ ...prev, enabled: event.target.checked }))} />
              Выгружать публикации
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, color: '#25241f', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={newAccount.publishExistingOnFirstRun}
                onChange={(event) => setNewAccount((prev) => ({ ...prev, publishExistingOnFirstRun: event.target.checked }))}
              />
              При первом запуске выгрузить последние
            </label>
          </div>
          <div style={{ marginTop: 10 }}>
            <button style={btnGold} onClick={() => void saveAccount()} disabled={!!busy}>
              {busy === 'saveAccount:new' ? 'Добавляем…' : 'Добавить аккаунт'}
            </button>
          </div>
        </div>
      </div>

      {/* --- Последние отправки --- */}
      <div style={{ marginTop: 20 }}>
        <div style={{ fontSize: 13, color: '#25241f', fontWeight: 600 }}>Последние публикации</div>
        {(board?.recent || []).length === 0 ? (
          <div style={{ marginTop: 6, fontSize: 11, color: '#6f6a61' }}>Записей пока нет — журнал заполнится после первого прохода.</div>
        ) : (
          <div style={{ marginTop: 8, display: 'grid', gap: 6 }}>
            {(board?.recent || []).map((row) => {
              const pill = STATUS_STYLE[row.status] || STATUS_STYLE.pending
              return (
                <div
                  key={row.id}
                  style={{
                    border: '1px solid #f2ece1',
                    borderRadius: 8,
                    padding: '8px 10px',
                    display: 'grid',
                    gridTemplateColumns: '110px 1fr 130px',
                    gap: 10,
                    alignItems: 'center',
                    fontSize: 11,
                  }}
                >
                  <span style={{ padding: '3px 8px', borderRadius: 999, textAlign: 'center', background: pill.bg, color: pill.color, fontSize: 9, textTransform: 'uppercase', letterSpacing: '.05em' }}>
                    {pill.label}
                  </span>
                  <span style={{ color: '#25241f', lineHeight: 1.45 }}>
                    <b style={{ fontWeight: 600 }}>{row.accountUsername || '—'}</b> · {mediaLabel(row)}
                    {row.caption ? ` — ${row.caption}` : ''}
                    {row.error ? <span style={{ color: '#9b4e43' }}> · {row.error}</span> : ''}
                  </span>
                  <span style={{ color: '#6f6a61', textAlign: 'right' }}>
                    {row.status === 'sent' ? fmtMoment(row.sentAt) : fmtMoment(row.publishedAt)}
                  </span>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {board?.lastReport ? (
        <div style={{ marginTop: 16 }}>
          <div style={{ fontSize: 12, color: '#25241f', fontWeight: 600 }}>Отчёт последнего прохода</div>
          <pre
            style={{
              margin: '6px 0 0',
              padding: '10px 12px',
              background: '#f7f4ed',
              borderRadius: 8,
              fontSize: 10,
              lineHeight: 1.6,
              color: '#5f5a51',
              whiteSpace: 'pre-wrap',
              overflowX: 'auto',
            }}
          >
            {board.lastReport}
          </pre>
        </div>
      ) : null}
    </div>
  )
}
