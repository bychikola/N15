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

const GRAPH_VERSION = String(process.env.INSTAGRAM_GRAPH_VERSION || 'v23.0').trim()
const GRAPH_TIMEOUT_MS = 20_000
const TELEGRAM_MEDIA_TIMEOUT_MS = 120_000
const TOKEN_REFRESH_DAYS = 30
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
  return str(account.apiMode) === 'facebook' ? 'https://graph.facebook.com' : 'https://graph.instagram.com'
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
async function fetchAccountMedia(account: Json): Promise<InstagramMedia[]> {
  const token = str(account.accessToken).trim()
  const igUserId = str(account.igUserId).trim()
  if (!token) throw new Error('не задан токен доступа Instagram')
  if (!igUserId) throw new Error('не задан Instagram user id')

  const params = new URLSearchParams({
    fields: 'id,caption,media_type,media_product_type,media_url,thumbnail_url,permalink,timestamp,children{id,media_type,media_url,thumbnail_url}',
    limit: String(INSTAGRAM_MEDIA_PER_RUN),
    access_token: token,
  })
  const url = `${graphBase(account)}/${GRAPH_VERSION}/${encodeURIComponent(igUserId)}/media?${params.toString()}`
  const answer = await graphGet(url, token)
  if (!answer.ok || asRecord(answer.json?.error).message) throw new Error(graphError(answer))
  const data = answer.json?.data
  if (!Array.isArray(data)) return []
  return (data as InstagramMedia[]).filter((item) => !!str(item.id))
}

/** Обновление долгоживущего токена Instagram Login раз в 30 дней */
async function refreshAccountToken(payload: Payload, account: Json): Promise<Json> {
  if (str(account.apiMode) === 'facebook') return account
  const token = str(account.accessToken).trim()
  if (!token) return account
  const refreshedAt = timestampMs(account.tokenRefreshedAt)
  if (refreshedAt && Date.now() - refreshedAt < TOKEN_REFRESH_DAYS * DAY_MS) return account

  const url = `https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(token)}`
  try {
    const answer = await graphGet(url, token)
    const nextToken = str(asRecord(answer.json).access_token).trim()
    if (!answer.ok || !nextToken) return account
    const updated = await payload.update({
      collection: 'instagram-accounts',
      id: account.id as number,
      data: { accessToken: nextToken, tokenRefreshedAt: new Date().toISOString() },
      overrideAccess: true,
    })
    return updated as unknown as Json
  } catch {
    // Обновление вспомогательное: работающий токен не затираем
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

    const accounts = (await loadAccounts(payload)).filter((account) => account.enabled === true)
    if (!accounts.length) report.push('Нет включённых аккаунтов Instagram')

    for (const loadedAccount of accounts) {
      let account = loadedAccount
      const label =
        str(account.label) || normalizeInstagramUsername(account.username) || `Аккаунт ${String(account.id)}`
      try {
        const token = str(account.accessToken).trim()
        if (!token) throw new Error('не задан токен доступа Instagram')
        if (!str(account.igUserId).trim()) throw new Error('не задан Instagram user id')

        account = await refreshAccountToken(payload, account)
        const media = await fetchAccountMedia(account)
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
export async function instagramBoard(payload: Payload): Promise<InstagramBoard> {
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
    lastRunAt: isoDate(settings.lastRunAt),
    nextRunAt: isoDate(settings.nextRunAt),
    lastReport: str(settings.lastReport),
    accounts: accounts.map((account) => ({
      id: Number(account.id) || 0,
      label: str(account.label),
      username: normalizeInstagramUsername(account.username),
      igUserId: str(account.igUserId),
      apiMode: str(account.apiMode) === 'facebook' ? 'facebook' : 'instagram',
      enabled: account.enabled === true,
      destinationChatId: str(account.destinationChatId),
      tokenFilled: !!str(account.accessToken).trim(),
      publishExistingOnFirstRun: account.publishExistingOnFirstRun === true,
      initialPostLimit: num(account.initialPostLimit) || 1,
      lastSyncAt: isoDate(account.lastSyncAt),
      lastError: str(account.lastError),
      tokenRefreshedAt: isoDate(account.tokenRefreshedAt),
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
}

export async function saveInstagramSettings(payload: Payload, input: InstagramSettingsInput): Promise<void> {
  const data: Json = {}
  if (typeof input.enabled === 'boolean') data.enabled = input.enabled
  if (input.botMode === 'platform' || input.botMode === 'own') data.botMode = input.botMode
  if (typeof input.destinationChatId === 'string') data.destinationChatId = input.destinationChatId.trim()
  // Пустой токен не отправляем: незаполненное поле не должно стирать секрет
  if (typeof input.botToken === 'string' && input.botToken.trim()) data.botToken = input.botToken.trim()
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
    if (input.apiMode === 'instagram' || input.apiMode === 'facebook') data.apiMode = input.apiMode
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
      apiMode: input.apiMode === 'facebook' ? 'facebook' : 'instagram',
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
    const params = new URLSearchParams({ fields: 'id,username', access_token: token })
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
