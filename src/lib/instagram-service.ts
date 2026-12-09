/**
 * Серверная обвязка «Instagram → Telegram» (правила — src/lib/instagram.ts).
 *
 * Что делает сервис:
 * 1. Читает настройки: включена ли выгрузка, какой канал Telegram и какой бот.
 *    Токен бота берётся из настроек выгрузки, иначе — из существующих
 *    «Интеграций площадок» (platform-settings.telegram.token), иначе из env
 *    TELEGRAM_BOT_TOKEN. Существующую привязку офисной страницы это не меняет.
 * 2. По каждому включённому аккаунту Instagram читает новые публикации через
 *    официальный Graph API (фото, карусели, Reels, описания).
 * 3. Отправляет каждую новую публикацию в Telegram: снимок — фото, карусель —
 *    media group, Reels/видео — видео; если медиа недоступно — текстом со
 *    ссылкой на оригинал.
 * 4. Ведёт журнал instagram-mirrors: mediaId уникален, поэтому повторный
 *    проход не отправит запись дважды; неудачные отправки повторяются.
 *
 * Платных сервисов нет: только официальные API Instagram и Telegram Bot API.
 * Первый проход по аккаунту не заливает в канал всю историю — текущие
 * публикации запоминаются как исходные (или выгружаются последние, если
 * администратор включил это в карточке аккаунта).
 */
import { createHmac } from 'node:crypto'
import type { Payload } from 'payload'
import {
  INSTAGRAM_MAX_ATTEMPTS,
  INSTAGRAM_MEDIA_PER_RUN,
  INSTAGRAM_SYNC_INTERVAL_MINUTES,
  instagramMediaFromRecord,
  normalizeInstagramUsername,
  planInstagramMedia,
  splitTelegramAlbum,
  type InstagramMedia,
  type TelegramPlan,
} from './instagram'
import {
  telegramCall,
  telegramChatLabel,
  type TelegramBotInfo,
  type TelegramChatInfo,
  type TelegramMemberInfo,
} from './telegram-api'
import {
  INSTAGRAM_LONG_LIVED_TOKEN_SECONDS,
  refreshInstagramLongLivedToken,
  resolveInstagramOAuthConfig,
  resolveInstagramUnifiedOAuthConfig,
  type InstagramOAuthConfig,
  type InstagramOAuthMethod,
  type InstagramOAuthSource,
  type InstagramUnifiedOAuthConfig,
} from './instagram-oauth'

const GRAPH_VERSION = String(process.env.INSTAGRAM_GRAPH_VERSION || 'v23.0').trim()
const GRAPH_TIMEOUT_MS = 20_000
const TELEGRAM_MEDIA_TIMEOUT_MS = 120_000
const TOKEN_REFRESH_DAYS = 30
/** Не чаще раза в сутки: иначе каждый проход снова дёргал бы Instagram */
const TOKEN_REFRESH_RETRY_HOURS = 24
const DAY_MS = 86_400_000
const DEFAULT_DESTINATION = '@nedvizhimost15'

type Json = Record<string, unknown>

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const asRecord = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {})
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const isoDate = (v: unknown): string | null => {
  const raw = str(v)
  if (!raw) return null
  const date = new Date(raw)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

const timestampMs = (v: unknown): number => {
  const raw = str(v)
  if (!raw) return 0
  const value = Date.parse(raw)
  return Number.isNaN(value) ? 0 : value
}

/** Токены не должны попадать в тексты ошибок — ни в CRM, ни в логи */
function safeError(error: unknown, token: string): string {
  const message = error instanceof Error ? error.message : String(error)
  return token ? message.split(token).join('[токен скрыт]') : message
}

/** Адрес Graph API для выбранного способа доступа */
function graphBase(account: Json): string {
  const mode = str(account.apiMode)
  return mode === 'facebook' || mode === 'unified'
    ? 'https://graph.facebook.com'
    : 'https://graph.instagram.com'
}

/** appsecret_proof для graph.facebook.com: нужен, если в приложении включена защита */
function addAppSecretProof(params: URLSearchParams, token: string, appSecret: string): void {
  if (!appSecret || !token) return
  params.set('appsecret_proof', createHmac('sha256', appSecret).update(token).digest('hex'))
}

interface GraphAnswer {
  ok: boolean
  status: number
  json: Json | null
  text: string
}

/** GET к Graph API с таймаутом; токен в текст ошибки не попадает */
async function graphGet(url: string, token: string): Promise<GraphAnswer> {
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(GRAPH_TIMEOUT_MS),
      cache: 'no-store',
    })
    const text = await res.text()
    let json: Json | null = null
    try {
      json = JSON.parse(text) as Json
    } catch {
      json = null
    }
    return { ok: res.ok, status: res.status, json, text }
  } catch (error) {
    throw new Error(`Instagram API: ${safeError(error, token)}`)
  }
}

/** Человеческий текст ошибки Meta: {error:{message,code,...}} */
function graphError(answer: GraphAnswer): string {
  const error = asRecord(answer.json?.error)
  const message = str(error.message) || answer.text.slice(0, 300) || 'без описания'
  return `Instagram API ${answer.status}: ${message}`
}

// --- Настройки и аккаунты ------------------------------------------------------

async function loadSettings(payload: Payload): Promise<Json> {
  try {
    return (await payload.findGlobal({
      slug: 'instagram-settings',
      depth: 0,
      overrideAccess: true,
    })) as unknown as Json
  } catch (error) {
    // Схема ещё не создана (первый запуск) — работаем как с выключенной выгрузкой
    console.error('Instagram settings: не удалось прочитать настройки:', error)
    return {}
  }
}

/**
 * Настройки OAuth для кнопки «Подключить Instagram».
 * App Secret читается только на сервере и в CRM не возвращается.
 */
export async function instagramOAuthRuntimeConfig(
  payload: Payload,
  requestOrigin: string,
): Promise<InstagramOAuthConfig> {
  return resolveInstagramOAuthConfig(await loadSettings(payload), requestOrigin)
}

/**
 * Настройки Unified Login. App Secret читается только на сервере и в CRM не
 * возвращается; несекретные App ID, config_id и Redirect URI имеют значения
 * приложения N15 по умолчанию.
 */
export async function instagramUnifiedRuntimeConfig(
  payload: Payload,
): Promise<InstagramUnifiedOAuthConfig> {
  return resolveInstagramUnifiedOAuthConfig(await loadSettings(payload))
}

async function loadAccounts(payload: Payload): Promise<Json[]> {
  try {
    const res = await payload.find({
      collection: 'instagram-accounts',
      sort: 'createdAt',
      limit: 100,
      depth: 0,
      overrideAccess: true,
    })
    return res.docs as unknown as Json[]
  } catch (error) {
    console.error('Instagram settings: не удалось прочитать аккаунты:', error)
    return []
  }
}

async function platformTelegramToken(payload: Payload): Promise<string> {
  try {
    const settings = (await payload.findGlobal({
      slug: 'platform-settings',
      depth: 0,
      overrideAccess: true,
    })) as unknown as Json
    return str(asRecord(settings.telegram).token).trim()
  } catch {
    return ''
  }
}

/** Откуда берём канал назначения и токен бота (без раскрытия значения) */
export interface TelegramConfig {
  token: string
  tokenSource: 'instagram' | 'platform' | 'env' | null
  chatId: string
  chatSource: 'instagram' | 'env' | 'default'
}

export async function resolveTelegramConfig(payload: Payload, settings?: Json): Promise<TelegramConfig> {
  const data = settings || (await loadSettings(payload))
  const own = str(data.botToken).trim()
  const mode = str(data.botMode) || 'platform'
  let token = ''
  let tokenSource: TelegramConfig['tokenSource'] = null

  // «Свой бот» — токен из карточки Instagram → Telegram; иначе сначала
  // используем уже подключённого бота площадок, не меняя его привязку.
  if (mode === 'own' && own) {
    token = own
    tokenSource = 'instagram'
  }
  if (!token) {
    const platform = await platformTelegramToken(payload)
    if (platform) {
      token = platform
      tokenSource = 'platform'
    }
  }
  if (!token) {
    const env = String(process.env.TELEGRAM_BOT_TOKEN || '').trim()
    if (env) {
      token = env
      tokenSource = 'env'
    }
  }
  // Если режим «платформенный», но у площадок токена нет, свой токен всё же
  // лучше пустого места — иначе выгрузка молча не работает.
  if (!token && own) {
    token = own
    tokenSource = 'instagram'
  }

  const configuredChat = str(data.destinationChatId).trim()
  const envChat = String(process.env.INSTAGRAM_TELEGRAM_CHANNEL_ID || '').trim()
  const chatId = configuredChat || envChat || DEFAULT_DESTINATION
  return {
    token,
    tokenSource,
    chatId,
    chatSource: configuredChat ? 'instagram' : envChat ? 'env' : 'default',
  }
}

// --- Instagram Graph API -------------------------------------------------------

/**
 * Новые публикации аккаунта. Официальные поля Graph API:
 * media_type (IMAGE/VIDEO/CAROUSEL_ALBUM), media_product_type (REELS),
 * caption, permalink, timestamp, children карусели.
 */
async function fetchAccountMedia(account: Json, appSecret = ''): Promise<InstagramMedia[]> {
  const token = str(account.accessToken).trim()
  const igUserId = str(account.igUserId).trim()
  if (!token) throw new Error('не задан токен доступа Instagram')
  if (!igUserId) throw new Error('не задан Instagram user id')

  const params = new URLSearchParams({
    fields: 'id,caption,media_type,media_product_type,media_url,thumbnail_url,permalink,timestamp,children{id,media_type,media_url,thumbnail_url}',
    limit: String(INSTAGRAM_MEDIA_PER_RUN),
    access_token: token,
  })
  if (str(account.apiMode) === 'unified') addAppSecretProof(params, token, appSecret)
  const url = `${graphBase(account)}/${GRAPH_VERSION}/${encodeURIComponent(igUserId)}/media?${params.toString()}`
  const answer = await graphGet(url, token)
  if (!answer.ok || asRecord(answer.json?.error).message) throw new Error(graphError(answer))
  const data = answer.json?.data
  if (!Array.isArray(data)) return []
  return (data as InstagramMedia[]).filter((item) => !!str(item.id))
}

/**
 * Пора ли продлевать долгоживущий токен Instagram Login.
 * Токен живёт 60 дней, продлеваем за 30 дней до истечения. Если срок
 * неизвестен (токен вставлен вручную), пробуем при первом проходе.
 */
function tokenRefreshDue(account: Json): boolean {
  const expiresAt = timestampMs(account.tokenExpiresAt)
  if (expiresAt) return expiresAt - Date.now() <= TOKEN_REFRESH_DAYS * DAY_MS
  const refreshedAt = timestampMs(account.tokenRefreshedAt)
  if (refreshedAt) return Date.now() - refreshedAt >= TOKEN_REFRESH_DAYS * DAY_MS
  return true
}

/**
 * Обновление долгоживущего токена Instagram Login.
 * Ошибку записываем в tokenRefreshError и повторяем не чаще раза в сутки.
 * Работающий токен при ошибке не затираем.
 */
async function refreshAccountToken(payload: Payload, account: Json): Promise<Json> {
  // Продлевается только долгоживущий токен Instagram Login. Токен Facebook
  // Login продлевает Meta, а токен Unified Login (системного пользователя)
  // не принимает ig_refresh_token — его перевыпускают в бизнес-портфолио.
  if (str(account.apiMode) !== 'instagram') return account
  const token = str(account.accessToken).trim()
  if (!token) return account

  const attemptedAt = timestampMs(account.tokenRefreshAttemptAt)
  if (attemptedAt && Date.now() - attemptedAt < TOKEN_REFRESH_RETRY_HOURS * 3_600_000) return account
  if (!tokenRefreshDue(account)) return account

  const now = new Date()
  try {
    const next = await refreshInstagramLongLivedToken(token)
    const updated = await payload.update({
      collection: 'instagram-accounts',
      id: account.id as number,
      data: {
        accessToken: next.accessToken,
        tokenRefreshedAt: now.toISOString(),
        tokenExpiresAt: new Date(now.getTime() + next.expiresIn * 1000).toISOString(),
        tokenRefreshAttemptAt: now.toISOString(),
        tokenRefreshError: '',
      },
      overrideAccess: true,
    })
    return updated as unknown as Json
  } catch (error) {
    const message = safeError(error, token)
    await payload
      .update({
        collection: 'instagram-accounts',
        id: account.id as number,
        data: { tokenRefreshAttemptAt: now.toISOString(), tokenRefreshError: message },
        overrideAccess: true,
      })
      .catch(() => undefined)
    console.error('Instagram token refresh:', message)
    return account
  }
}

// --- Журнал и отправка ---------------------------------------------------------

async function findMirror(payload: Payload, mediaId: string): Promise<Json | null> {
  const res = await payload.find({
    collection: 'instagram-mirrors',
    where: { mediaId: { equals: mediaId } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  return (res.docs[0] as unknown as Json) || null
}

async function createMirror(payload: Payload, account: Json, media: InstagramMedia, status: string): Promise<Json> {
  const data = {
    account: account.id,
    accountUsername: normalizeInstagramUsername(account.username),
    mediaId: str(media.id),
    mediaType: str(media.media_type),
    productType: str(media.media_product_type),
    permalink: str(media.permalink),
    caption: str(media.caption),
    publishedAt: isoDate(media.timestamp),
    mediaUrl: str(media.media_url),
    thumbnailUrl: str(media.thumbnail_url),
    children: Array.isArray(media.children?.data) ? media.children?.data : [],
    status,
    attempts: 0,
    telegramChatId: '',
    error: '',
  }
  try {
    const created = await payload.create({ collection: 'instagram-mirrors', data, overrideAccess: true })
    return created as unknown as Json
  } catch (error) {
    // Гонка двух проходов: запись уже создана — используем её
    const existing = await findMirror(payload, str(media.id))
    if (existing) return existing
    throw error
  }
}

/**
 * Отправка одной публикации в Telegram. Возвращает true при успехе; при ошибке
 * запись получает статус error и будет повторена следующим проходом.
 */
async function sendMirror(
  payload: Payload,
  mirror: Json,
  token: string,
  chatId: string,
): Promise<boolean> {
  const media = instagramMediaFromRecord(mirror)
  const plan = planInstagramMedia(media)
  const attempts = num(mirror.attempts) + 1
  try {
    const messageIds = await sendPlan(plan, token, chatId)
    await payload.update({
      collection: 'instagram-mirrors',
      id: mirror.id as number,
      data: {
        status: 'sent',
        attempts,
        telegramChatId: chatId,
        telegramMessageIds: messageIds,
        sentAt: new Date().toISOString(),
        error: '',
      },
      overrideAccess: true,
    })
    return true
  } catch (error) {
    const message = safeError(error, token)
    await payload
      .update({
        collection: 'instagram-mirrors',
        id: mirror.id as number,
        data: { status: 'error', attempts, telegramChatId: chatId, error: message },
        overrideAccess: true,
      })
      .catch(() => undefined)
    return false
  }
}

/** Отправка готового плана: фото, видео, альбом или текст */
async function sendPlan(plan: TelegramPlan, token: string, chatId: string): Promise<number[]> {
  const messageId = (result: unknown): number[] => {
    const id = num(asRecord(result).message_id)
    return id > 0 ? [id] : []
  }

  if (plan.kind === 'text') {
    const result = await telegramCall(token, 'sendMessage', {
      chat_id: chatId,
      text: plan.text,
      disable_web_page_preview: false,
    })
    return messageId(result)
  }

  if (plan.kind === 'photo') {
    try {
      const result = await telegramCall(
        token,
        'sendPhoto',
        { chat_id: chatId, photo: plan.url, caption: plan.caption },
        { timeoutMs: TELEGRAM_MEDIA_TIMEOUT_MS },
      )
      return messageId(result)
    } catch {
      // Telegram не смог забрать фото по ссылке — отправляем подпись со ссылкой
      const result = await telegramCall(token, 'sendMessage', {
        chat_id: chatId,
        text: plan.caption,
        disable_web_page_preview: false,
      })
      return messageId(result)
    }
  }

  if (plan.kind === 'video') {
    try {
      const result = await telegramCall(
        token,
        'sendVideo',
        { chat_id: chatId, video: plan.url, caption: plan.caption, supports_streaming: true },
        { timeoutMs: TELEGRAM_MEDIA_TIMEOUT_MS },
      )
      return messageId(result)
    } catch {
      const result = await telegramCall(token, 'sendMessage', {
        chat_id: chatId,
        text: plan.caption,
        disable_web_page_preview: false,
      })
      return messageId(result)
    }
  }

  // Карусель: media group по 10 медиа. Подпись несёт только первый кадр.
  const chunks = splitTelegramAlbum(plan.items)
  const ids: number[] = []
  try {
    for (let i = 0; i < chunks.length; i += 1) {
      const media = chunks[i].map((item, index) => ({
        type: item.type,
        media: item.url,
        ...(i === 0 && index === 0 ? { caption: plan.caption } : {}),
      }))
      const result = await telegramCall(
        token,
        'sendMediaGroup',
        { chat_id: chatId, media },
        { timeoutMs: TELEGRAM_MEDIA_TIMEOUT_MS },
      )
      if (Array.isArray(result)) {
        for (const item of result) ids.push(...messageId(item))
      }
    }
    return ids
  } catch {
    // Часть кадров уже ушла — не дублируем их текстом, считаем публикацию
    // отправленной. Если не ушло ничего, публикуем подпись со ссылкой.
    if (ids.length > 0) return ids
    const result = await telegramCall(token, 'sendMessage', {
      chat_id: chatId,
      text: plan.caption,
      disable_web_page_preview: false,
    })
    return messageId(result)
  }
}

// --- Проход синхронизации ------------------------------------------------------

export interface InstagramSweepResult {
  ok: boolean
  busy?: boolean
  disabled?: boolean
  sent: number
  skipped: number
  errors: number
  report: string[]
  error?: string
}

let sweeping = false

async function writeRunReport(payload: Payload, report: string[], ok: boolean): Promise<void> {
  const now = new Date()
  const next = new Date(now.getTime() + INSTAGRAM_SYNC_INTERVAL_MINUTES * 60_000)
  const stamp = now.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
  const lines = [`${stamp}: ${ok ? 'проход завершён' : 'проход с ошибками'}`, ...report]
  try {
    await payload.updateGlobal({
      slug: 'instagram-settings',
      data: { lastRunAt: now.toISOString(), nextRunAt: next.toISOString(), lastReport: lines.join('\n') },
      overrideAccess: true,
    })
  } catch (error) {
    console.error('Instagram sync: не удалось сохранить отчёт:', error)
  }
}

/**
 * Полный проход: новые публикации всех включённых аккаунтов → Telegram.
 * Идемпотентен по mediaId; повторный запуск не создаёт дублей. Ошибка одного
 * аккаунта не останавливает остальные.
 */
export async function runInstagramSweep(payload: Payload): Promise<InstagramSweepResult> {
  if (sweeping) {
    return { ok: false, busy: true, sent: 0, skipped: 0, errors: 0, report: [] }
  }
  sweeping = true
  try {
    const settings = await loadSettings(payload)
    const loadedAccounts = await loadAccounts(payload)
    // App Secret нужен только для appsecret_proof в запросах Unified Login
    const unified = resolveInstagramUnifiedOAuthConfig(settings)

    // Долгоживущий токен Instagram Login живёт 60 дней. Продлеваем его
    // заранее, даже если автоматическая выгрузка сейчас выключена: иначе к
    // моменту включения токен истечёт и потребуется повторный вход.
    const refreshedAccounts = new Map<number, Json>()
    for (const loaded of loadedAccounts) {
      if (str(loaded.apiMode) !== 'instagram') continue
      if (!str(loaded.accessToken).trim()) continue
      try {
        refreshedAccounts.set(Number(loaded.id), await refreshAccountToken(payload, loaded))
      } catch (error) {
        console.error('Instagram token refresh:', safeError(error, str(loaded.accessToken)))
      }
    }

    if (settings.enabled !== true) {
      return { ok: true, disabled: true, sent: 0, skipped: 0, errors: 0, report: ['Автоматическая выгрузка выключена'] }
    }

    const config = await resolveTelegramConfig(payload, settings)
    if (!config.token) {
      const report = ['Токен бота не задан: укажите токен в настройках «Instagram → Telegram» или подключите Telegram в «Интеграциях площадок»']
      await writeRunReport(payload, report, false)
      return { ok: false, sent: 0, skipped: 0, errors: 1, report, error: 'Не задан токен бота' }
    }

    const report: string[] = []
    let sent = 0
    let skipped = 0
    let errors = 0

    const accounts = loadedAccounts
      .filter((account) => account.enabled === true)
      .map((account) => refreshedAccounts.get(Number(account.id)) || account)
    if (!accounts.length) report.push('Нет включённых аккаунтов Instagram')

    for (const account of accounts) {
      const label =
        str(account.label) || normalizeInstagramUsername(account.username) || `Аккаунт ${String(account.id)}`
      try {
        const token = str(account.accessToken).trim()
        if (!token) throw new Error('не задан токен доступа Instagram')
        if (!str(account.igUserId).trim()) throw new Error('не задан Instagram user id')

        const media = await fetchAccountMedia(account, unified.appSecret)
        const chatId = str(account.destinationChatId).trim() || config.chatId
        const firstRun = !str(account.lastSyncAt)
        let lastStamp = timestampMs(account.lastSyncAt)
        let processed = 0
        let accountSent = 0

        // 1. Повторяем неудачные отправки прошлых проходов (не бесконечно)
        const failed = await payload.find({
          collection: 'instagram-mirrors',
          where: {
            and: [
              { account: { equals: account.id } },
              { status: { equals: 'error' } },
              { attempts: { less_than: INSTAGRAM_MAX_ATTEMPTS } },
            ],
          },
          limit: 5,
          depth: 0,
          overrideAccess: true,
        })
        for (const doc of failed.docs as unknown as Json[]) {
          if (await sendMirror(payload, doc, config.token, chatId)) {
            sent += 1
            accountSent += 1
          } else {
            errors += 1
          }
          await sleep(800)
        }

        // 2. Первый проход: историю в канал не заливаем
        if (firstRun && account.publishExistingOnFirstRun !== true) {
          let marked = 0
          for (const item of media) {
            if (!str(item.id)) continue
            if (await findMirror(payload, str(item.id))) continue
            await createMirror(payload, account, item, 'skipped')
            marked += 1
          }
          skipped += marked
          report.push(
            `${label}: первый запуск — ${marked} текущих публикаций отмечены как исходные, в Telegram пойдут следующие новые`,
          )
        } else {
          let candidates: InstagramMedia[] = []
          if (firstRun && account.publishExistingOnFirstRun === true) {
            const limit = Math.min(5, Math.max(1, num(account.initialPostLimit) || 1))
            const byDate = [...media].sort((a, b) => timestampMs(a.timestamp) - timestampMs(b.timestamp))
            candidates = byDate.slice(-limit)
            const chosen = new Set(candidates.map((item) => str(item.id)))
            let marked = 0
            for (const item of media) {
              if (!str(item.id) || chosen.has(str(item.id))) continue
              if (await findMirror(payload, str(item.id))) continue
              await createMirror(payload, account, item, 'skipped')
              marked += 1
            }
            skipped += marked
            report.push(`${label}: первый запуск — выгружаем ${candidates.length} последних публикаций`)
          } else {
            candidates = media.filter((item) => str(item.id) && timestampMs(item.timestamp) > lastStamp)
          }

          candidates.sort((a, b) => timestampMs(a.timestamp) - timestampMs(b.timestamp))
          for (const item of candidates) {
            if (!str(item.id)) continue
            const existing = await findMirror(payload, str(item.id))
            if (existing && existing.status !== 'error' && existing.status !== 'pending') {
              skipped += 1
              continue
            }
            const mirror = existing || (await createMirror(payload, account, item, 'pending'))
            if (await sendMirror(payload, mirror, config.token, chatId)) {
              sent += 1
              accountSent += 1
            } else {
              errors += 1
            }
            processed += 1
            const stamp = timestampMs(item.timestamp)
            if (stamp > lastStamp) lastStamp = stamp
            if (processed >= INSTAGRAM_MEDIA_PER_RUN) break
            await sleep(800)
          }

          if (processed === 0 && !firstRun) report.push(`${label}: новых публикаций нет`)
          else if (accountSent > 0 && processed > 0) report.push(`${label}: отправлено ${accountSent}`)
        }

        // 3. Отметка прохода. Не уходим в будущее: берём самую свежую дату
        // публикации из полученного списка, чтобы не пропустить запись,
        // появившуюся между запросом к Instagram и записью отметки. Если
        // публикаций нет вовсе — текущее время.
        const newestMedia = media.reduce((max, item) => Math.max(max, timestampMs(item.timestamp)), 0)
        const syncAt = new Date(lastStamp || newestMedia || Date.now())
        await payload.update({
          collection: 'instagram-accounts',
          id: account.id as number,
          data: { lastSyncAt: syncAt.toISOString(), lastError: '' },
          overrideAccess: true,
        })
      } catch (error) {
        errors += 1
        const message = safeError(error, str(account.accessToken))
        report.push(`${label}: ошибка — ${message}`)
        await payload
          .update({
            collection: 'instagram-accounts',
            id: account.id as number,
            data: { lastError: message },
            overrideAccess: true,
          })
          .catch(() => undefined)
      }
    }

    await writeRunReport(payload, report, errors === 0)
    return { ok: errors === 0, sent, skipped, errors, report }
  } catch (error) {
    console.error('Instagram sync error:', error)
    return {
      ok: false,
      sent: 0,
      skipped: 0,
      errors: 1,
      report: [],
      error: safeError(error, ''),
    }
  } finally {
    sweeping = false
  }
}

// --- Данные для интерфейса CRM -------------------------------------------------

export interface InstagramAccountState {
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
  /** Unified Login: токен системного пользователя без срока действия */
  tokenNonExpiring: boolean
  /** config_id, с которым получен токен Unified Login */
  oauthConfigId: string
  tokenRefreshError: string
}

export interface InstagramMirrorRow {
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

export interface InstagramBoard {
  enabled: boolean
  botMode: 'platform' | 'own'
  destinationChatId: string
  destinationTitle: string
  botUsername: string
  botTokenFilled: boolean
  botTokenSource: TelegramConfig['tokenSource']
  /** Настройки официального входа Instagram (App Secret наружу не отдаётся) */
  oauthConfigured: boolean
  oauthAppId: string
  oauthAppSecretFilled: boolean
  oauthAppIdSource: InstagramOAuthSource | null
  oauthAppSecretSource: InstagramOAuthSource | null
  oauthRedirectUri: string
  oauthRedirectUriSource: InstagramOAuthSource | null
  oauthScopes: string
  oauthScopesSource: InstagramOAuthSource
  /** Настройки Instagram API with Unified Login (App Secret наружу не отдаётся) */
  unifiedConfigured: boolean
  unifiedAppId: string
  unifiedAppSecretFilled: boolean
  unifiedConfigId: string
  unifiedRedirectUri: string
  unifiedTargetUsername: string
  unifiedAppIdSource: InstagramOAuthSource | null
  unifiedAppSecretSource: InstagramOAuthSource | null
  unifiedConfigIdSource: InstagramOAuthSource | null
  unifiedRedirectUriSource: InstagramOAuthSource | null
  unifiedTargetUsernameSource: InstagramOAuthSource
  lastRunAt: string | null
  nextRunAt: string | null
  lastReport: string
  accounts: InstagramAccountState[]
  recent: InstagramMirrorRow[]
}

const shortText = (value: unknown, limit = 240): string => {
  const text = str(value).replace(/\s+/g, ' ').trim()
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text
}

/** Состояние раздела для CRM: настройки, аккаунты и последние отправки */
export async function instagramBoard(payload: Payload, requestOrigin = ''): Promise<InstagramBoard> {
  const [settings, accounts, mirrors] = await Promise.all([
    loadSettings(payload),
    loadAccounts(payload),
    payload
      .find({
        collection: 'instagram-mirrors',
        sort: '-createdAt',
        limit: 30,
        depth: 0,
        overrideAccess: true,
      })
      .then((res) => res.docs as unknown as Json[])
      .catch(() => [] as Json[]),
  ])
  const config = await resolveTelegramConfig(payload, settings)
  const oauth = resolveInstagramOAuthConfig(settings, requestOrigin)
  const unified = resolveInstagramUnifiedOAuthConfig(settings)

  return {
    enabled: settings.enabled === true,
    botMode: str(settings.botMode) === 'own' ? 'own' : 'platform',
    destinationChatId: str(settings.destinationChatId) || config.chatId,
    destinationTitle: str(settings.destinationTitle),
    botUsername: str(settings.botUsername),
    // Заполненность именно «своего» токена: сервис может работать и на боте
    // из «Интеграций площадок», тогда отдельное поле остаётся пустым.
    botTokenFilled: !!str(settings.botToken).trim(),
    botTokenSource: config.tokenSource,
    oauthConfigured: oauth.configured,
    oauthAppId: oauth.appId,
    // Наружу отдаём только факт «секрет задан», не значение
    oauthAppSecretFilled: !!oauth.appSecret,
    oauthAppIdSource: oauth.appIdSource,
    oauthAppSecretSource: oauth.appSecretSource,
    oauthRedirectUri: oauth.redirectUri,
    oauthRedirectUriSource: oauth.redirectUriSource,
    oauthScopes: oauth.scopes.join(','),
    oauthScopesSource: oauth.scopesSource,
    unifiedConfigured: unified.configured,
    unifiedAppId: unified.appId,
    // Наружу — только факт «секрет задан», не значение
    unifiedAppSecretFilled: !!unified.appSecret,
    unifiedConfigId: unified.configId,
    unifiedRedirectUri: unified.redirectUri,
    unifiedTargetUsername: unified.targetUsername,
    unifiedAppIdSource: unified.appIdSource,
    unifiedAppSecretSource: unified.appSecretSource,
    unifiedConfigIdSource: unified.configIdSource,
    unifiedRedirectUriSource: unified.redirectUriSource,
    unifiedTargetUsernameSource: unified.targetUsernameSource,
    lastRunAt: isoDate(settings.lastRunAt),
    nextRunAt: isoDate(settings.nextRunAt),
    lastReport: str(settings.lastReport),
    accounts: accounts.map((account) => ({
      id: Number(account.id) || 0,
      label: str(account.label),
      username: normalizeInstagramUsername(account.username),
      igUserId: str(account.igUserId),
      apiMode:
        str(account.apiMode) === 'facebook'
          ? 'facebook'
          : str(account.apiMode) === 'unified'
            ? 'unified'
            : 'instagram',
      enabled: account.enabled === true,
      destinationChatId: str(account.destinationChatId),
      tokenFilled: !!str(account.accessToken).trim(),
      publishExistingOnFirstRun: account.publishExistingOnFirstRun === true,
      initialPostLimit: num(account.initialPostLimit) || 1,
      lastSyncAt: isoDate(account.lastSyncAt),
      lastError: str(account.lastError),
      tokenRefreshedAt: isoDate(account.tokenRefreshedAt),
      tokenExpiresAt: isoDate(account.tokenExpiresAt),
      tokenNonExpiring: account.tokenNonExpiring === true,
      oauthConfigId: str(account.oauthConfigId),
      tokenRefreshError: shortText(account.tokenRefreshError),
    })),
    recent: mirrors.map((mirror) => ({
      id: Number(mirror.id) || 0,
      accountUsername: str(mirror.accountUsername),
      mediaId: str(mirror.mediaId),
      mediaType: str(mirror.mediaType),
      productType: str(mirror.productType),
      status: str(mirror.status) || 'pending',
      permalink: str(mirror.permalink),
      caption: shortText(mirror.caption),
      publishedAt: isoDate(mirror.publishedAt),
      sentAt: isoDate(mirror.sentAt),
      attempts: num(mirror.attempts),
      error: shortText(mirror.error),
      telegramMessageIds: mirror.telegramMessageIds ?? [],
    })),
  }
}

// --- Действия администратора ---------------------------------------------------

export interface InstagramSettingsInput {
  enabled?: boolean
  botMode?: string
  destinationChatId?: string
  botToken?: string
  /** Instagram App ID из Meta for Developers (не секрет) */
  oauthAppId?: string
  /** Instagram App Secret: пустая строка не стирает сохранённый секрет */
  oauthAppSecret?: string
  /** Пусто — использовать адрес текущего домена CRM */
  oauthRedirectUri?: string
  oauthScopes?: string
  /** Meta App ID приложения для Unified Login (не секрет) */
  unifiedAppId?: string
  /** Meta App Secret: пустая строка не стирает сохранённый секрет */
  unifiedAppSecret?: string
  /** config_id конфигурации Facebook Login for Business */
  unifiedConfigId?: string
  /** Пусто — адрес, зарегистрированный в Meta для N15 */
  unifiedRedirectUri?: string
  /** Какой Instagram-аккаунт подключать, если доступно несколько */
  unifiedTargetUsername?: string
}

export async function saveInstagramSettings(payload: Payload, input: InstagramSettingsInput): Promise<void> {
  const data: Json = {}
  if (typeof input.enabled === 'boolean') data.enabled = input.enabled
  if (input.botMode === 'platform' || input.botMode === 'own') data.botMode = input.botMode
  if (typeof input.destinationChatId === 'string') data.destinationChatId = input.destinationChatId.trim()
  // Пустой токен не отправляем: незаполненное поле не должно стирать секрет
  if (typeof input.botToken === 'string' && input.botToken.trim()) data.botToken = input.botToken.trim()
  if (typeof input.oauthAppId === 'string') data.oauthAppId = input.oauthAppId.trim()
  if (typeof input.oauthAppSecret === 'string' && input.oauthAppSecret.trim()) {
    data.oauthAppSecret = input.oauthAppSecret.trim()
  }
  if (typeof input.oauthRedirectUri === 'string') data.oauthRedirectUri = input.oauthRedirectUri.trim()
  if (typeof input.oauthScopes === 'string') data.oauthScopes = input.oauthScopes.trim()
  if (typeof input.unifiedAppId === 'string') data.unifiedAppId = input.unifiedAppId.trim()
  if (typeof input.unifiedAppSecret === 'string' && input.unifiedAppSecret.trim()) {
    data.unifiedAppSecret = input.unifiedAppSecret.trim()
  }
  if (typeof input.unifiedConfigId === 'string') data.unifiedConfigId = input.unifiedConfigId.trim()
  if (typeof input.unifiedRedirectUri === 'string') data.unifiedRedirectUri = input.unifiedRedirectUri.trim()
  if (typeof input.unifiedTargetUsername === 'string') {
    data.unifiedTargetUsername = normalizeInstagramUsername(input.unifiedTargetUsername)
  }
  if (Object.keys(data).length) {
    await payload.updateGlobal({ slug: 'instagram-settings', data, overrideAccess: true })
  }
}

export interface InstagramAccountInput {
  id?: number
  label?: string
  username?: string
  igUserId?: string
  apiMode?: string
  accessToken?: string
  enabled?: boolean
  destinationChatId?: string
  publishExistingOnFirstRun?: boolean
  initialPostLimit?: number
}

export async function saveInstagramAccount(
  payload: Payload,
  input: InstagramAccountInput,
): Promise<{ ok: true; id: number } | { ok: false; error: string }> {
  const username = normalizeInstagramUsername(input.username)
  const igUserId = typeof input.igUserId === 'string' ? input.igUserId.trim() : ''
  const label = typeof input.label === 'string' ? input.label.trim() : ''

  if (input.id) {
    const data: Json = {}
    if (label) data.label = label
    if (username) data.username = username
    if (igUserId) data.igUserId = igUserId
    if (input.apiMode === 'instagram' || input.apiMode === 'facebook' || input.apiMode === 'unified') {
      data.apiMode = input.apiMode
    }
    if (typeof input.enabled === 'boolean') data.enabled = input.enabled
    if (typeof input.destinationChatId === 'string') data.destinationChatId = input.destinationChatId.trim()
    if (typeof input.publishExistingOnFirstRun === 'boolean') data.publishExistingOnFirstRun = input.publishExistingOnFirstRun
    if (typeof input.initialPostLimit === 'number') {
      data.initialPostLimit = Math.min(5, Math.max(1, Math.round(input.initialPostLimit)))
    }
    if (typeof input.accessToken === 'string' && input.accessToken.trim()) data.accessToken = input.accessToken.trim()
    const updated = await payload.update({
      collection: 'instagram-accounts',
      id: input.id,
      data,
      overrideAccess: true,
    })
    return { ok: true, id: Number(updated.id) }
  }

  if (!label) return { ok: false, error: 'Укажите название источника' }
  if (!username) return { ok: false, error: 'Укажите имя аккаунта Instagram' }
  if (!igUserId) return { ok: false, error: 'Укажите Instagram user id аккаунта' }

  const created = await payload.create({
    collection: 'instagram-accounts',
    data: {
      label,
      username,
      igUserId,
      apiMode:
        input.apiMode === 'facebook'
          ? 'facebook'
          : input.apiMode === 'unified'
            ? 'unified'
            : 'instagram',
      enabled: input.enabled === true,
      destinationChatId: (input.destinationChatId || '').trim(),
      publishExistingOnFirstRun: input.publishExistingOnFirstRun === true,
      initialPostLimit: Math.min(5, Math.max(1, Math.round(input.initialPostLimit || 1))),
      ...(typeof input.accessToken === 'string' && input.accessToken.trim()
        ? { accessToken: input.accessToken.trim() }
        : {}),
    },
    overrideAccess: true,
  })
  return { ok: true, id: Number(created.id) }
}

export interface InstagramOAuthAccountInput {
  igUserId: string
  username: string
  accessToken: string
  /** Способ, которым получен токен: Instagram Login или Unified Login */
  method?: InstagramOAuthMethod
  /**
   * Срок жизни токена в секундах. Для unified: 0 — бессрочный, null —
   * Meta не указала срок. Для instagram: пусто — стандартные 60 дней.
   */
  expiresIn?: number | null
  /** config_id, с которым получен токен Unified Login */
  oauthConfigId?: string
}

export type InstagramOAuthAccountResult =
  | { ok: true; id: number; created: boolean; updated: boolean; unchanged: boolean; username: string }
  | { ok: false; error: string }

/**
 * Сохранение аккаунта после официального входа Instagram.
 *
 * Новый аккаунт создаётся выключенным: администратор сам решит, когда начать
 * выгрузку. Если аккаунт с таким Instagram User ID уже есть, обновляется
 * только токен, способ доступа и срок его действия — галочки, канал,
 * название и режим первого запуска не меняются. Аккаунт в режиме Facebook
 * Login не трогаем вовсе: его привязка живёт отдельно (это защищает офисную
 * страницу).
 */
export async function saveInstagramOAuthAccount(
  payload: Payload,
  input: InstagramOAuthAccountInput,
): Promise<InstagramOAuthAccountResult> {
  const igUserId = String(input.igUserId || '').trim()
  const username = normalizeInstagramUsername(input.username)
  const accessToken = String(input.accessToken || '').trim()
  const method: InstagramOAuthMethod = input.method === 'unified' ? 'unified' : 'instagram'

  if (!/^\d+$/.test(igUserId)) return { ok: false, error: 'Instagram не вернул числовой User ID' }
  if (!username) return { ok: false, error: 'Instagram не вернул имя аккаунта' }
  if (!accessToken) return { ok: false, error: 'Instagram не вернул токен доступа' }

  // Unified Login: 0 от Meta — бессрочный токен; отсутствие значения —
  // срок неизвестен. Instagram Login всегда долгоживущий, по умолчанию 60 дней.
  const rawExpires =
    typeof input.expiresIn === 'number' && Number.isFinite(input.expiresIn)
      ? Math.max(0, Math.round(input.expiresIn))
      : null
  const expiresIn =
    method === 'unified'
      ? rawExpires
      : rawExpires && rawExpires > 0
        ? rawExpires
        : INSTAGRAM_LONG_LIVED_TOKEN_SECONDS
  const nonExpiring = method === 'unified' && expiresIn === 0

  const now = new Date()
  const expiresAt =
    typeof expiresIn === 'number' && expiresIn > 0
      ? new Date(now.getTime() + expiresIn * 1000).toISOString()
      : null
  const oauthConfigId = method === 'unified' ? String(input.oauthConfigId || '').trim() : ''

  const accounts = await loadAccounts(payload)
  const existing = accounts.find((account) => str(account.igUserId).trim() === igUserId)

  const tokenFields = {
    apiMode: method,
    accessToken,
    tokenRefreshedAt: now.toISOString(),
    tokenExpiresAt: expiresAt,
    tokenNonExpiring: nonExpiring,
    oauthConfigId,
    tokenRefreshError: '',
    lastError: '',
  }

  if (existing) {
    if (str(existing.apiMode) === 'facebook') {
      return { ok: true, id: Number(existing.id), created: false, updated: false, unchanged: true, username }
    }
    await payload.update({
      collection: 'instagram-accounts',
      id: existing.id as number,
      data: tokenFields,
      overrideAccess: true,
    })
    return { ok: true, id: Number(existing.id), created: false, updated: true, unchanged: false, username }
  }

  // Имя занято другой записью с иным User ID: не угадываем, какую из них
  // чинить, и не меняем чужие настройки — администратор разберётся вручную.
  const sameName = accounts.find(
    (account) => normalizeInstagramUsername(account.username).toLowerCase() === username.toLowerCase(),
  )
  if (sameName) {
    return {
      ok: false,
      error: `Аккаунт @${username} уже есть в списке с другим Instagram User ID. Настройки не изменены: удалите старую запись или исправьте её вручную.`,
    }
  }

  const created = await payload.create({
    collection: 'instagram-accounts',
    data: {
      label: `@${username}`,
      username,
      igUserId,
      enabled: false,
      destinationChatId: '',
      publishExistingOnFirstRun: false,
      initialPostLimit: 1,
      ...tokenFields,
    },
    overrideAccess: true,
  })
  return { ok: true, id: Number(created.id), created: true, updated: false, unchanged: false, username }
}

export async function deleteInstagramAccount(payload: Payload, id: number): Promise<void> {
  await payload.delete({ collection: 'instagram-accounts', id, overrideAccess: true })
}

export interface InstagramTestResult {
  ok: boolean
  username?: string
  mediaCount?: number
  error?: string
}

/** «Проверить доступ»: реальный запрос к Graph API этим же токеном */
export async function testInstagramAccount(payload: Payload, id: number): Promise<InstagramTestResult> {
  const accounts = await loadAccounts(payload)
  const account = accounts.find((item) => Number(item.id) === id)
  if (!account) return { ok: false, error: 'Аккаунт не найден' }
  const token = str(account.accessToken).trim()
  const igUserId = str(account.igUserId).trim()
  if (!token) return { ok: false, error: 'Не задан токен доступа Instagram' }
  if (!igUserId) return { ok: false, error: 'Не задан Instagram user id' }

  try {
    const base = graphBase(account)
    const unified = resolveInstagramUnifiedOAuthConfig(await loadSettings(payload))
    const secret = str(account.apiMode) === 'unified' ? unified.appSecret : ''
    const params = new URLSearchParams({ fields: 'id,username', access_token: token })
    if (secret) addAppSecretProof(params, token, secret)
    const profile = await graphGet(`${base}/${GRAPH_VERSION}/${encodeURIComponent(igUserId)}?${params.toString()}`, token)
    if (!profile.ok || asRecord(profile.json?.error).message) {
      const error = graphError(profile)
      await payload.update({
        collection: 'instagram-accounts',
        id,
        data: { lastError: error },
        overrideAccess: true,
      })
      return { ok: false, error }
    }

    // Отдельно проверяем чтение публикаций: без права instagram_business_basic
    // профиль читается, а media — нет
    const mediaParams = new URLSearchParams({ fields: 'id,media_type', limit: '3', access_token: token })
    if (secret) addAppSecretProof(mediaParams, token, secret)
    const media = await graphGet(`${base}/${GRAPH_VERSION}/${encodeURIComponent(igUserId)}/media?${mediaParams.toString()}`, token)
    if (!media.ok || asRecord(media.json?.error).message) {
      const error = graphError(media)
      await payload.update({
        collection: 'instagram-accounts',
        id,
        data: { lastError: error },
        overrideAccess: true,
      })
      return { ok: false, error }
    }
    const data = Array.isArray(media.json?.data) ? media.json?.data : []
    await payload.update({
      collection: 'instagram-accounts',
      id,
      data: { lastError: '' },
      overrideAccess: true,
    })
    return {
      ok: true,
      username: normalizeInstagramUsername(asRecord(profile.json).username),
      mediaCount: data.length,
    }
  } catch (error) {
    return { ok: false, error: safeError(error, token) }
  }
}

export interface TelegramTestResult {
  ok: boolean
  botUsername?: string
  chatTitle?: string
  isAdmin?: boolean
  warning?: string
  error?: string
}

/** «Проверить бота и канал»: getMe, getChat и права администратора канала */
export async function testTelegramDestination(payload: Payload): Promise<TelegramTestResult> {
  const settings = await loadSettings(payload)
  const config = await resolveTelegramConfig(payload, settings)
  if (!config.token) {
    return { ok: false, error: 'Не задан токен бота: укажите его в настройках выгрузки или подключите Telegram в «Интеграциях площадок»' }
  }
  try {
    const me = await telegramCall<TelegramBotInfo>(config.token, 'getMe', {})
    const chat = await telegramCall<TelegramChatInfo>(config.token, 'getChat', { chat_id: config.chatId })
    let isAdmin = false
    if (Number(me.id) > 0) {
      try {
        const member = await telegramCall<TelegramMemberInfo>(config.token, 'getChatMember', {
          chat_id: config.chatId,
          user_id: me.id,
        })
        isAdmin = member.status === 'administrator' || member.status === 'creator'
      } catch {
        isAdmin = false
      }
    }
    const botUsername = str(me.username) ? `@${str(me.username)}` : ''
    const chatTitle = telegramChatLabel(chat)
    await payload.updateGlobal({
      slug: 'instagram-settings',
      data: { botUsername, destinationTitle: chatTitle, botCheckedAt: new Date().toISOString() },
      overrideAccess: true,
    })
    return {
      ok: true,
      botUsername,
      chatTitle,
      isAdmin,
      warning: isAdmin ? undefined : 'Бот не администратор канала — публикация не пройдёт. Добавьте бота администратором канала.',
    }
  } catch (error) {
    return { ok: false, error: safeError(error, config.token) }
  }
}
