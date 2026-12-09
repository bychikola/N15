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
  tokenExpiresAt: string | null
  tokenNonExpiring: boolean
  oauthConfigId: string
  tokenRefreshError: string
}

interface MetaCheckUi {
  key: string
  label: string
  url: string
  reachable: boolean
  status: number
  ms: number
  error?: string
}

type OAuthSource = 'settings' | 'env' | 'request' | 'default'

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
  oauthConfigured: boolean
  oauthAppId: string
  oauthAppSecretFilled: boolean
  oauthAppIdSource: OAuthSource | null
  oauthAppSecretSource: OAuthSource | null
  oauthRedirectUri: string
  oauthRedirectUriSource: OAuthSource | null
  oauthScopes: string
  oauthScopesSource: OAuthSource
  unifiedConfigured: boolean
  unifiedAppId: string
  unifiedAppSecretFilled: boolean
  unifiedConfigId: string
  unifiedRedirectUri: string
  unifiedTargetUsername: string
  unifiedAppIdSource: OAuthSource | null
  unifiedAppSecretSource: OAuthSource | null
  unifiedConfigIdSource: OAuthSource | null
  unifiedRedirectUriSource: OAuthSource | null
  unifiedTargetUsernameSource: OAuthSource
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

/** Откуда взято значение настройки: из CRM, окружения или по умолчанию */
const sourceLabel = (source: OAuthSource | null | undefined): string => {
  if (source === 'settings') return 'из CRM'
  if (source === 'env') return 'из переменных окружения'
  if (source === 'request') return 'по адресу открытого CRM'
  if (source === 'default') return 'по умолчанию'
  return 'не задано'
}

/**
 * Сообщение после возврата из Instagram. В URL приходят только короткие
 * коды результата — ни токена, ни кода авторизации там нет.
 */
const oauthNotice = (params: URLSearchParams): { kind: 'ok' | 'warn'; text: string } | null => {
  const code = params.get('instagram')
  if (!code) return null
  const username = params.get('username') || ''
  const who = username ? `@${username}` : 'аккаунт Instagram'

  if (code === 'connected') {
    const result = params.get('result') || ''
    if (result === 'unchanged') {
      return { kind: 'ok', text: `${who} уже подключён через Facebook Login. Настройки не изменены.` }
    }
    if (result === 'updated') {
      return {
        kind: 'ok',
        text: `Токен Instagram обновлён для ${who}. Галочки, канал и название аккаунта не менялись.`,
      }
    }
    return {
      kind: 'ok',
      text: `Instagram подключён: ${who}. User ID и долгоживущий токен получены автоматически. Аккаунт добавлен выключенным — включите «Выгружать публикации» и сохраните, когда будете готовы.`,
    }
  }
  if (code === 'unified_connected') {
    const result = params.get('result') || ''
    if (result === 'unchanged') {
      return { kind: 'ok', text: `${who} уже подключён через Facebook Login. Настройки не изменены.` }
    }
    if (result === 'updated') {
      return {
        kind: 'ok',
        text: `Токен Unified Login обновлён для ${who}. Галочки, канал и название аккаунта не менялись. Публикации читаются через graph.facebook.com.`,
      }
    }
    return {
      kind: 'ok',
      text: `Instagram подключён через Unified Login: ${who}. Получен токен системного пользователя, чтение публикаций проверено. Аккаунт добавлен выключенным — включите «Выгружать публикации» и сохраните, когда будете готовы.`,
    }
  }
  if (code === 'unified_not_configured') {
    return {
      kind: 'warn',
      text: 'Сначала заполните Meta App ID, Meta App Secret и Configuration ID в блоке «Приложение Meta (Unified Login)» и сохраните настройки.',
    }
  }
  if (code === 'unified_network') {
    return {
      kind: 'warn',
      text: 'Сервер не смог связаться с graph.facebook.com: обмен кода не выполнен. Это сетевое ограничение хостинга — нужен исходящий HTTPS к facebook.com. Проверьте доступность кнопкой «Проверить доступ к API Meta с сервера».',
    }
  }
  if (code === 'unified_exchange') {
    return {
      kind: 'warn',
      text: 'Meta не приняла код авторизации Unified Login. Проверьте Meta App ID, App Secret, Configuration ID и точное совпадение Redirect URI с настройкой в Meta.',
    }
  }
  if (code === 'unified_no_account') {
    return {
      kind: 'warn',
      text: 'Токен получен, но бизнес-портфолио не выделило приложению ни одного Instagram-аккаунта. Проверьте в Meta, что в конфигурации Unified Login выбран аккаунт @nedvizhimost_15, и повторите вход.',
    }
  }
  if (code === 'unified_choose') {
    return {
      kind: 'warn',
      text: 'Системному пользователю доступно несколько Instagram-аккаунтов, и целевой не найден. Укажите нужный аккаунт в поле «Целевой аккаунт Instagram» и повторите подключение.',
    }
  }
  if (code === 'unified_media') {
    return {
      kind: 'warn',
      text: 'Токен получен, но публикации не читаются: в конфигурации Meta не хватает права instagram_basic или аккаунт не выделен системному пользователю.',
    }
  }
  if (code === 'exists') {
    return {
      kind: 'warn',
      text: `Аккаунт ${who} уже есть в списке с другим Instagram User ID. Настройки не изменены — удалите старую запись или исправьте её вручную.`,
    }
  }
  if (code === 'not_configured') {
    return {
      kind: 'warn',
      text: 'Сначала заполните Instagram App ID и App Secret в блоке «Приложение Meta (Instagram Login)» и сохраните настройки.',
    }
  }
  if (code === 'state') {
    return {
      kind: 'warn',
      text: 'Ссылка авторизации устарела, уже использована или открыта не тем администратором. Запустите подключение заново из CRM.',
    }
  }
  if (code === 'denied') {
    return {
      kind: 'warn',
      text: 'Вход отменён или разрешение не выдано. Попробуйте подключить аккаунт ещё раз.',
    }
  }
  if (code === 'exchange') {
    return {
      kind: 'warn',
      text: 'Instagram не принял код авторизации. Проверьте, что Redirect URI в Meta буквально совпадает с указанным здесь, и повторите подключение.',
    }
  }
  if (code === 'profile') {
    return {
      kind: 'warn',
      text: 'Токен получен, но не удалось прочитать профиль Instagram. Убедитесь, что аккаунт профессиональный (Business/Creator), и повторите подключение.',
    }
  }
  if (code === 'method') {
    return { kind: 'warn', text: 'Неизвестный способ подключения Instagram. Запустите вход заново из CRM.' }
  }
  if (code === 'save') {
    return {
      kind: 'warn',
      text: 'Не удалось сохранить аккаунт. Попробуйте ещё раз; если повторится — проверьте журнал сервера.',
    }
  }
  if (code === 'forbidden') {
    return { kind: 'warn', text: 'Подключение Instagram доступно только администратору.' }
  }
  return { kind: 'warn', text: 'Не удалось завершить подключение Instagram. Попробуйте ещё раз.' }
}

const INSTAGRAM_OAUTH_CALLBACK_PATH = '/api/platforms/instagram/oauth/callback'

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
    oauthAppId: '',
    oauthAppSecret: '',
    oauthRedirectUri: '',
    oauthScopes: '',
    unifiedAppId: '',
    unifiedAppSecret: '',
    unifiedConfigId: '',
    unifiedRedirectUri: '',
    unifiedTargetUsername: '',
  })
  // Адрес, на котором сейчас открыт CRM: по нему считается Redirect URI
  const [currentOrigin, setCurrentOrigin] = useState('')
  const [metaChecks, setMetaChecks] = useState<MetaCheckUi[] | null>(null)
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
      // Секреты из API не приходят: показываем только факт «задан».
      // Значения из env/по умолчанию не подставляем в поля, чтобы не
      // переносить их в настройки CRM при сохранении соседних полей.
      oauthAppId: next.oauthAppIdSource === 'settings' ? next.oauthAppId : '',
      oauthAppSecret: '',
      oauthRedirectUri: next.oauthRedirectUriSource === 'settings' ? next.oauthRedirectUri : '',
      oauthScopes: next.oauthScopesSource === 'settings' ? next.oauthScopes : '',
      unifiedAppId: next.unifiedAppIdSource === 'settings' ? next.unifiedAppId : '',
      unifiedAppSecret: '',
      unifiedConfigId: next.unifiedConfigIdSource === 'settings' ? next.unifiedConfigId : '',
      unifiedRedirectUri:
        next.unifiedRedirectUriSource === 'settings' ? next.unifiedRedirectUri : '',
      unifiedTargetUsername:
        next.unifiedTargetUsernameSource === 'settings' ? next.unifiedTargetUsername : '',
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
        checks?: MetaCheckUi[]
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

  // Возврат из Instagram: показываем итог подключения и убираем служебные
  // параметры из адресной строки, чтобы обновление страницы не повторяло
  // сообщение.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const next = oauthNotice(params)
    // setState — асинхронно, как и загрузка настроек: синхронный вызов в
    // эффекте React не одобряет
    void Promise.resolve().then(() => {
      setCurrentOrigin(window.location.origin)
      if (next) setNotice(next)
    })
    if (params.has('instagram')) {
      params.delete('instagram')
      params.delete('username')
      params.delete('result')
      const query = params.toString()
      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`,
      )
    }
  }, [])

  const saveSettings = useCallback(async () => {
    const data = await action(
      {
        action: 'saveSettings',
        settings: {
          enabled: settings.enabled,
          botMode: settings.botMode,
          destinationChatId: settings.destinationChatId,
          ...(settings.botToken.trim() ? { botToken: settings.botToken.trim() } : {}),
          oauthAppId: settings.oauthAppId.trim(),
          ...(settings.oauthAppSecret.trim() ? { oauthAppSecret: settings.oauthAppSecret.trim() } : {}),
          oauthRedirectUri: settings.oauthRedirectUri.trim(),
          oauthScopes: settings.oauthScopes.trim(),
          unifiedAppId: settings.unifiedAppId.trim(),
          ...(settings.unifiedAppSecret.trim()
            ? { unifiedAppSecret: settings.unifiedAppSecret.trim() }
            : {}),
          unifiedConfigId: settings.unifiedConfigId.trim(),
          unifiedRedirectUri: settings.unifiedRedirectUri.trim(),
          unifiedTargetUsername: settings.unifiedTargetUsername.trim(),
        },
      },
      'saveSettings',
    )
    if (!data?.board) return
    applyBoard(data.board)
    setNotice({ kind: 'ok', text: 'Настройки сохранены' })
  }, [action, applyBoard, settings])

  /**
   * Официальный вход: браузер уходит на страницу Meta.
   * instagram — www.instagram.com (Business Login for Instagram);
   * unified — www.facebook.com (Facebook Login for Business, config_id).
   */
  const connectInstagram = useCallback((method: 'instagram' | 'unified') => {
    setNotice(null)
    window.location.href =
      method === 'unified'
        ? '/api/platforms/instagram/oauth/start?method=unified'
        : '/api/platforms/instagram/oauth/start'
  }, [])

  /** Проверка доступности официальных хостов Meta с сервера (без токенов) */
  const testMetaApi = useCallback(async () => {
    const data = await action({ action: 'testMetaApi' }, 'testMetaApi')
    if (data?.checks) setMetaChecks(data.checks)
  }, [action])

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

  const effectiveRedirectUri =
    board?.oauthRedirectUri || (currentOrigin ? `${currentOrigin}${INSTAGRAM_OAUTH_CALLBACK_PATH}` : '')

  // Если Redirect URI задан явно на другом домене, сессия администратора
  // там может отсутствовать: предупреждаем до перехода в Instagram.
  const redirectOrigin = (() => {
    try {
      return new URL(effectiveRedirectUri).origin
    } catch {
      return ''
    }
  })()
  const redirectMismatch = !!redirectOrigin && !!currentOrigin && redirectOrigin !== currentOrigin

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

      {/* --- Официальное подключение Instagram --- */}
      <div style={{ marginTop: 16, border: '1px solid #d9cfbf', borderRadius: 9, padding: '12px 14px', background: '#f7f4ed' }}>
        <div style={{ fontSize: 13, color: '#25241f', fontWeight: 600 }}>Подключить Instagram</div>
        <p style={{ margin: '6px 0 0', fontSize: 11, color: '#5f5a51', lineHeight: 1.6, maxWidth: 820 }}>
          Официальный вход Instagram (OAuth 2.0, Instagram Login). Вы сами входите на www.instagram.com — CRM не
          запрашивает и не видит пароль Instagram. После разрешения сервер автоматически получает Instagram User ID,
          имя аккаунта и долгоживущий токен на 60 дней и затем продлевает его сам, не дожидаясь истечения.
          Действующая офисная страница и её настройки не затрагиваются.
        </p>
        <div style={{ marginTop: 8, fontSize: 10, color: '#6f6a61', lineHeight: 1.6 }}>
          Redirect URI, который должен быть указан в Meta → Instagram → API setup with Instagram login:
          <div style={{ marginTop: 4 }}>
            <code
              style={{
                display: 'inline-block',
                padding: '4px 8px',
                borderRadius: 6,
                background: '#fff',
                border: '1px solid #e8dfd0',
                fontSize: 10,
                color: '#25241f',
                wordBreak: 'break-all',
              }}
            >
              {effectiveRedirectUri || '—'}
            </code>
          </div>
          <span style={{ display: 'block', marginTop: 3 }}>
            Источник адреса: {sourceLabel(board?.oauthRedirectUriSource)}.
          </span>
        </div>
        {redirectMismatch && (
          <div style={{ marginTop: 8, fontSize: 10, color: '#8b5a2b', lineHeight: 1.5, maxWidth: 820 }}>
            Redirect URI указывает на {redirectOrigin}, а CRM сейчас открыт на {currentOrigin}. Сессия администратора
            привязана к домену: завершите вход на том же домене, что в Redirect URI, либо очистите поле Redirect URI —
            тогда адрес посчитается от текущего домена.
          </div>
        )}
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginTop: 12 }}>
          <button
            style={btnGold}
            onClick={() => connectInstagram('instagram')}
            disabled={!!busy || !board?.oauthConfigured}
          >
            Подключить Instagram
          </button>
          {!board?.oauthConfigured ? (
            <span style={{ fontSize: 10, color: '#8b5a2b' }}>
              Сначала заполните Instagram App ID и App Secret в блоке ниже.
            </span>
          ) : (
            <span style={{ fontSize: 10, color: '#777267' }}>
              Откроется страница Instagram; пароль вводится только там.
            </span>
          )}
        </div>
      </div>

      {/* --- Реквизиты приложения Meta для Instagram Login --- */}
      <div style={{ marginTop: 12, border: '1px solid #f2ece1', borderRadius: 9, padding: '12px 14px', background: '#fdfbf7' }}>
        <div style={{ fontSize: 13, color: '#25241f', fontWeight: 600 }}>Приложение Meta (Instagram Login)</div>
        <div style={{ marginTop: 3, fontSize: 11, color: '#6f6a61', lineHeight: 1.6, maxWidth: 820 }}>
          Реквизиты существующего приложения Meta for Developers: новое приложение не требуется. App Secret хранится
          только на сервере и не возвращается через API; пустое поле не стирает сохранённый секрет.
        </div>
        <div style={{ marginTop: 10, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 10 }}>
          <div>
            <label style={labelStyle}>Instagram App ID</label>
            <input
              aria-label="Instagram App ID"
              style={inputStyle}
              value={settings.oauthAppId}
              onChange={(event) => setSettings((prev) => ({ ...prev, oauthAppId: event.target.value }))}
              placeholder={board?.oauthAppIdSource === 'env' ? board.oauthAppId : 'Например, 1234567890'}
            />
            <div style={{ marginTop: 4, fontSize: 10, color: '#777267' }}>
              Сейчас: {sourceLabel(board?.oauthAppIdSource)}.
            </div>
          </div>
          <div>
            <label style={labelStyle}>
              Instagram App Secret {board?.oauthAppSecretFilled ? '(сохранён — оставьте пустым, чтобы не менять)' : ''}
            </label>
            <input
              aria-label="Instagram App Secret"
              type="password"
              autoComplete="new-password"
              style={inputStyle}
              value={settings.oauthAppSecret}
              onChange={(event) => setSettings((prev) => ({ ...prev, oauthAppSecret: event.target.value }))}
              placeholder={board?.oauthAppSecretFilled ? '••••••••' : 'Секрет приложения из Meta'}
            />
            <div style={{ marginTop: 4, fontSize: 10, color: '#777267' }}>
              Сейчас: {sourceLabel(board?.oauthAppSecretSource)}. Значение не показывается.
            </div>
          </div>
          <div>
            <label style={labelStyle}>Redirect URI</label>
            <input
              aria-label="Redirect URI"
              style={inputStyle}
              value={settings.oauthRedirectUri}
              onChange={(event) => setSettings((prev) => ({ ...prev, oauthRedirectUri: event.target.value }))}
              placeholder={effectiveRedirectUri || 'https://…/api/platforms/instagram/oauth/callback'}
            />
            <div style={{ marginTop: 4, fontSize: 10, color: '#777267', lineHeight: 1.5 }}>
              Пусто — {effectiveRedirectUri || 'адрес текущего домена CRM'}. Должен буквально совпадать с Valid OAuth
              Redirect URI в Meta.
            </div>
          </div>
          <div>
            <label style={labelStyle}>Права (scopes)</label>
            <input
              aria-label="Права Instagram"
              style={inputStyle}
              value={settings.oauthScopes}
              onChange={(event) => setSettings((prev) => ({ ...prev, oauthScopes: event.target.value }))}
              placeholder={board?.oauthScopes || 'instagram_business_basic'}
            />
            <div style={{ marginTop: 4, fontSize: 10, color: '#777267', lineHeight: 1.5 }}>
              Через запятую. Сейчас: {sourceLabel(board?.oauthScopesSource)} — {board?.oauthScopes || 'instagram_business_basic'}.
            </div>
          </div>
        </div>
        <div style={{ marginTop: 12 }}>
          <button style={btnGold} onClick={() => void saveSettings()} disabled={!!busy}>
            {busy === 'saveSettings' ? 'Сохраняем…' : 'Сохранить настройки приложения'}
          </button>
        </div>
      </div>

      {/* --- Unified Login: отдельный способ подключения --- */}
      <div style={{ marginTop: 16, border: '1px solid #d9cfbf', borderRadius: 9, padding: '12px 14px', background: '#f7f4ed' }}>
        <div style={{ fontSize: 13, color: '#25241f', fontWeight: 600 }}>Подключить через Unified Login</div>
        <p style={{ margin: '6px 0 0', fontSize: 11, color: '#5f5a51', lineHeight: 1.6, maxWidth: 820 }}>
          Официальный способ Meta для новых приложений: Facebook Login for Business с Configuration ID. Вход идёт на
          facebook.com; сервер получает токен системного пользователя бизнес-портфолио, находит Instagram-аккаунт и
          проверяет чтение публикаций через graph.facebook.com. Существующий Instagram Login, офисная страница и
          настройки Telegram не меняются.
        </p>
        <p style={{ margin: '6px 0 0', fontSize: 11, color: '#5f5a51', lineHeight: 1.6, maxWidth: 820 }}>
          Права задаются не в CRM, а в конфигурации Meta: для чтения публикаций достаточно instagram_basic. Сообщения,
          комментарии, публикация и реклама не запрашиваются. Срок жизни токена системного пользователя тоже определяет
          конфигурация Meta.
        </p>
        <div style={{ marginTop: 8, fontSize: 10, color: '#6f6a61', lineHeight: 1.6 }}>
          Redirect URI, который должен быть указан в конфигурации Unified Login:
          <div style={{ marginTop: 4 }}>
            <code
              style={{
                display: 'inline-block',
                padding: '4px 8px',
                borderRadius: 6,
                background: '#fff',
                border: '1px solid #e8dfd0',
                fontSize: 10,
                color: '#25241f',
                wordBreak: 'break-all',
              }}
            >
              {board?.unifiedRedirectUri || '—'}
            </code>
          </div>
          <span style={{ display: 'block', marginTop: 3 }}>
            Источник адреса: {sourceLabel(board?.unifiedRedirectUriSource)}.
          </span>
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginTop: 12 }}>
          <button
            style={btnGold}
            onClick={() => connectInstagram('unified')}
            disabled={!!busy || !board?.unifiedConfigured}
          >
            Подключить через Unified Login
          </button>
          {!board?.unifiedConfigured ? (
            <span style={{ fontSize: 10, color: '#8b5a2b' }}>
              Сначала вставьте Meta App Secret в блоке «Приложение Meta (Unified Login)» и сохраните.
            </span>
          ) : (
            <span style={{ fontSize: 10, color: '#777267' }}>
              Откроется страница Facebook/Instagram; пароль вводится только там.
            </span>
          )}
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap', alignItems: 'center' }}>
          <button style={btnQuiet} onClick={() => void testMetaApi()} disabled={!!busy}>
            {busy === 'testMetaApi' ? 'Проверяем…' : 'Проверить доступ к API Meta с сервера'}
          </button>
          <span style={{ fontSize: 10, color: '#777267' }}>Без токенов и публикаций: только доступность хостов.</span>
        </div>
        {metaChecks && (
          <div style={{ marginTop: 8, display: 'grid', gap: 4 }}>
            {metaChecks.map((check) => (
              <div
                key={check.key}
                style={{ fontSize: 10, lineHeight: 1.5, color: check.reachable ? '#3f6b34' : '#9b4e43' }}
              >
                {check.reachable ? '✓' : '✕'} {check.label} —{' '}
                {check.reachable ? `HTTP ${check.status}, ${check.ms} мс` : 'нет связи с сервера'}
              </div>
            ))}
            {metaChecks.some((check) => check.key.startsWith('unified') && !check.reachable) && (
              <div style={{ marginTop: 2, fontSize: 10, color: '#8b5a2b', lineHeight: 1.5 }}>
                Unified Login не сможет завершиться на этом сервере: обмен кода и чтение публикаций идут через
                graph.facebook.com. Нужен исходящий HTTPS к facebook.com. Instagram Login при этом продолжает
                работать.
              </div>
            )}
          </div>
        )}
      </div>

      {/* --- Реквизиты приложения Meta для Unified Login --- */}
      <div style={{ marginTop: 12, border: '1px solid #f2ece1', borderRadius: 9, padding: '12px 14px', background: '#fdfbf7' }}>
        <div style={{ fontSize: 13, color: '#25241f', fontWeight: 600 }}>Приложение Meta (Unified Login)</div>
        <div style={{ marginTop: 3, fontSize: 11, color: '#6f6a61', lineHeight: 1.6, maxWidth: 820 }}>
          Приложение N15 Realty Connect. Meta App ID и Configuration ID не секретны; Meta App Secret хранится только на
          сервере и не возвращается через API. Пустое поле не стирает сохранённый секрет.
        </div>
        <div style={{ marginTop: 10, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 10 }}>
          <div>
            <label style={labelStyle}>Meta App ID</label>
            <input
              aria-label="Meta App ID"
              style={inputStyle}
              value={settings.unifiedAppId}
              onChange={(event) => setSettings((prev) => ({ ...prev, unifiedAppId: event.target.value }))}
              placeholder={board?.unifiedAppId || '1535659078624578'}
            />
            <div style={{ marginTop: 4, fontSize: 10, color: '#777267' }}>
              Сейчас: {sourceLabel(board?.unifiedAppIdSource)} — {board?.unifiedAppId || '—'}.
            </div>
          </div>
          <div>
            <label style={labelStyle}>
              Meta App Secret{' '}
              {board?.unifiedAppSecretFilled ? '(сохранён — оставьте пустым, чтобы не менять)' : ''}
            </label>
            <input
              aria-label="Meta App Secret"
              type="password"
              autoComplete="new-password"
              style={inputStyle}
              value={settings.unifiedAppSecret}
              onChange={(event) => setSettings((prev) => ({ ...prev, unifiedAppSecret: event.target.value }))}
              placeholder={board?.unifiedAppSecretFilled ? '••••••••' : 'Секрет приложения из Meta'}
            />
            <div style={{ marginTop: 4, fontSize: 10, color: '#777267' }}>
              Сейчас: {sourceLabel(board?.unifiedAppSecretSource)}. Значение не показывается.
            </div>
          </div>
          <div>
            <label style={labelStyle}>Configuration ID (config_id)</label>
            <input
              aria-label="Configuration ID"
              style={inputStyle}
              value={settings.unifiedConfigId}
              onChange={(event) => setSettings((prev) => ({ ...prev, unifiedConfigId: event.target.value }))}
              placeholder={board?.unifiedConfigId || '1837428764247741'}
            />
            <div style={{ marginTop: 4, fontSize: 10, color: '#777267' }}>
              Сейчас: {sourceLabel(board?.unifiedConfigIdSource)} — {board?.unifiedConfigId || '—'}.
            </div>
          </div>
          <div>
            <label style={labelStyle}>Redirect URI</label>
            <input
              aria-label="Redirect URI Unified Login"
              style={inputStyle}
              value={settings.unifiedRedirectUri}
              onChange={(event) => setSettings((prev) => ({ ...prev, unifiedRedirectUri: event.target.value }))}
              placeholder={board?.unifiedRedirectUri || 'https://n15-realty.ru/api/platforms/instagram/oauth/callback'}
            />
            <div style={{ marginTop: 4, fontSize: 10, color: '#777267', lineHeight: 1.5 }}>
              Пусто — {board?.unifiedRedirectUri || 'адрес приложения N15'}. Должен буквально совпадать с Redirect URI
              в конфигурации Meta.
            </div>
          </div>
          <div>
            <label style={labelStyle}>Целевой аккаунт Instagram</label>
            <input
              aria-label="Целевой аккаунт Instagram"
              style={inputStyle}
              value={settings.unifiedTargetUsername}
              onChange={(event) => setSettings((prev) => ({ ...prev, unifiedTargetUsername: event.target.value }))}
              placeholder={board?.unifiedTargetUsername || 'nedvizhimost_15'}
            />
            <div style={{ marginTop: 4, fontSize: 10, color: '#777267', lineHeight: 1.5 }}>
              Без @. Если доступно несколько аккаунтов, подключается этот. Сейчас:{' '}
              {sourceLabel(board?.unifiedTargetUsernameSource)} — {board?.unifiedTargetUsername || '—'}.
            </div>
          </div>
        </div>
        <div style={{ marginTop: 12 }}>
          <button style={btnGold} onClick={() => void saveSettings()} disabled={!!busy}>
            {busy === 'saveSettings' ? 'Сохраняем…' : 'Сохранить настройки Unified Login'}
          </button>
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
                      <option value="unified">Unified Login — системный пользователь (graph.facebook.com)</option>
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
                {account.apiMode === 'instagram' && (
                  <div style={{ marginTop: 3, fontSize: 10, color: '#777267', lineHeight: 1.5 }}>
                    {account.tokenExpiresAt
                      ? `Токен действует до: ${fmtMoment(account.tokenExpiresAt)}`
                      : 'Срок действия токена неизвестен — сервер продлит его при ближайшем проходе.'}
                    {account.tokenRefreshedAt ? ` · Обновлён: ${fmtMoment(account.tokenRefreshedAt)}` : ''}
                    {account.tokenRefreshError ? (
                      <span style={{ color: '#9b4e43' }}> · Не удалось продлить токен: {account.tokenRefreshError}</span>
                    ) : ''}
                  </div>
                )}
                {account.apiMode === 'unified' && (
                  <div style={{ marginTop: 3, fontSize: 10, color: '#777267', lineHeight: 1.5 }}>
                    {account.tokenNonExpiring
                      ? 'Токен системного пользователя: бессрочный (так задано в конфигурации Meta).'
                      : account.tokenExpiresAt
                        ? `Токен системного пользователя действует до: ${fmtMoment(account.tokenExpiresAt)}. Продление — перевыпуск в бизнес-портфолио Meta.`
                        : 'Meta не указала срок действия токена системного пользователя — проверьте конфигурацию Unified Login.'}
                    {account.oauthConfigId ? ` · config_id: ${account.oauthConfigId}` : ''}
                  </div>
                )}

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
          <div style={{ fontSize: 13, color: '#25241f', fontWeight: 600 }}>Добавить аккаунт вручную</div>
          <div style={{ marginTop: 3, fontSize: 11, color: '#6f6a61' }}>
            Обычно достаточно кнопок «Подключить Instagram» или «Подключить через Unified Login» выше: они сами
            получают User ID и токен. Ручной способ — запасной, если токен уже есть, аккаунт подключён через Facebook
            Login или выдан готовый токен системного пользователя.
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
                <option value="unified">Unified Login — системный пользователь (graph.facebook.com)</option>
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
