/**
 * Серверная часть «Мониторинга доступности N15».
 *
 * Раз в 5 минут (таймер — src/instrumentation.ts) проверяем то, что видит
 * посетитель: главную, каталог, карточку опубликованного объекта, публичный
 * API и SSL-сертификат домена. По каждой проверке:
 *
 *   — первая ошибка открывает запись в журнале monitoring-incidents;
 *   — вторая ошибка подряд отправляет уведомление администратору в Telegram
 *     (дальше не спамим — отметка notifiedAt в записи сбоя);
 *   — успешная проверка закрывает сбой и записывает время восстановления
 *     (durationSeconds), при желании сообщает об этом в Telegram.
 *
 * Telegram-токен берём из уже настроенных интеграций (сначала бот площадок,
 * затем бот Instagram — у него есть права в канале и админ начал с ним чат),
 * либо из TELEGRAM_BOT_TOKEN. Получателя можно задать вручную (chat_id в
 * настройках мониторинга), иначе находим создателя канала telegramChannel.
 * Токены никогда не попадают в тексты ошибок: их чистит telegram-api.ts.
 */
import tls from 'node:tls'
import type { Payload } from 'payload'
import {
  AVAILABILITY_SSL_WARN_DAYS,
  AVAILABILITY_TARGETS,
  AVAILABILITY_TIMEOUT_MS,
  availabilitySummary,
  availabilityTargetLabel,
  formatDuration,
  type AvailabilityCheck,
  type AvailabilityTarget,
} from './availability'
import { telegramCall } from './telegram-api'

type Json = Record<string, unknown>

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
// Postgres numeric-поля (в том числе sslWarnDays и failures) драйвер может
// отдать строкой, поэтому принимаем и число, и числовую строку.
const num = (v: unknown): number => {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim()) {
    const parsed = Number(v)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return 0
}
const asRecord = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {})

const DAY_MS = 86_400_000
const DEFAULT_BASE_URL = 'https://n15-realty.ru'
const DEFAULT_TELEGRAM_CHANNEL = '@nedvizhimost15'
const TELEGRAM_TIMEOUT_MS = 15_000
const MAX_ERROR_LENGTH = 1_000
const MAX_NOTIFICATION_ERROR_LENGTH = 500

/** Одновременные проходы в одном процессе не нужны: журнал получил бы гонку */
let running: Promise<AvailabilityRunResult> | null = null
/** Найденный автоматически получатель — чтобы не дёргать Telegram каждый сбой */
let discoveredChat: { id: string; title: string } | null = null
let rememberedChatTitle = ''
/** Токен, которым уже удалось достучаться: его пробуем первым */
let preferredToken = ''

export interface AvailabilityRunResult {
  disabled: boolean
  checked: number
  skipped: number
  failures: number
  opened: number
  resolved: number
  notified: number
  lines: string[]
  errors: string[]
}

interface MonitoringConfig {
  enabled: boolean
  telegramChatId: string
  telegramChatTitle: string
  telegramChannel: string
  notifyOnRecovery: boolean
  sslWarnDays: number
}

/** Уведомление, которое отправим одним сообщением после прохода */
interface PendingAlert {
  incidentId: number
  kind: 'failure' | 'recovery'
  check: AvailabilityCheck
  startedAt: string
  failures: number
  durationSeconds?: number
}

interface CheckHandling {
  opened?: boolean
  resolved?: boolean
  alert?: PendingAlert
}

interface TelegramChatMember {
  status?: string
  user?: {
    id?: number
    is_bot?: boolean
    first_name?: string
    username?: string
  }
}

const truncate = (text: string, limit: number): string =>
  text.length > limit ? `${text.slice(0, limit - 1)}…` : text

const isoNow = (): string => new Date().toISOString()

/** Причина сетевой ошибки: fetch отдаёт «fetch failed», а код — в cause */
const causeDetail = (error: unknown): string => {
  const cause = (error as { cause?: unknown }).cause
  if (!cause) return ''
  if (cause instanceof Error) {
    const code = (cause as { code?: string }).code
    return code || cause.message
  }
  if (typeof cause === 'object') {
    const value = cause as { code?: string; message?: string; errors?: unknown[] }
    if (value.code) return value.code
    if (Array.isArray(value.errors)) {
      const codes = value.errors
        .map((item) => (item && typeof item === 'object' ? (item as { code?: string }).code : ''))
        .filter((code): code is string => Boolean(code))
      if (codes.length) return [...new Set(codes)].join(', ')
    }
    if (value.message) return value.message
  }
  return ''
}

const errorText = (error: unknown): string => {
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') {
      return `таймаут ${AVAILABILITY_TIMEOUT_MS / 1000} с`
    }
    const detail = causeDetail(error)
    return truncate(detail ? `${error.message} (${detail})` : error.message, MAX_ERROR_LENGTH)
  }
  return truncate(String(error), MAX_ERROR_LENGTH)
}

const MOSCOW_TIME = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow',
  dateStyle: 'short',
  timeStyle: 'medium',
})

const formatMoscow = (value: string | Date): string => {
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? String(value) : MOSCOW_TIME.format(date)
}

const chatTitle = (chat: { title?: string; first_name?: string; username?: string } | null | undefined): string => {
  if (!chat) return ''
  if (chat.title) return chat.title
  return [chat.first_name, chat.username ? `@${chat.username}` : ''].filter(Boolean).join(' ')
}

/** Публичный адрес сайта: его и видят посетители. Можно подменить для проверки. */
function baseUrl(): string {
  const raw =
    str(process.env.MONITORING_BASE_URL).trim() ||
    str(process.env.NEXT_PUBLIC_SERVER_URL).trim() ||
    DEFAULT_BASE_URL
  try {
    return new URL(raw).toString().replace(/\/+$/, '')
  } catch {
    return DEFAULT_BASE_URL
  }
}

/** Домен для проверки SSL; локальные адреса не проверяем (в dev сертификата нет) */
function sslHostname(base: string): string | null {
  const explicit = str(process.env.MONITORING_SSL_HOST).trim()
  if (explicit) return explicit
  try {
    const host = new URL(base).hostname
    if (!host || host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') {
      return null
    }
    return host
  } catch {
    return null
  }
}

async function loadConfig(payload: Payload): Promise<MonitoringConfig> {
  let settings: Json = {}
  try {
    settings = asRecord(
      await payload.findGlobal({ slug: 'monitoring-settings', depth: 0, overrideAccess: true }),
    )
  } catch {
    // До первого запуска push-схемы настройки могут быть недоступны —
    // работаем с безопасными значениями по умолчанию.
  }
  const sslWarnDays = num(settings.sslWarnDays)
  return {
    enabled: settings.enabled === undefined ? true : Boolean(settings.enabled),
    telegramChatId:
      str(settings.telegramChatId).trim() || str(process.env.MONITORING_TELEGRAM_CHAT_ID).trim(),
    telegramChatTitle: str(settings.telegramChatTitle).trim(),
    telegramChannel:
      str(settings.telegramChannel).trim() ||
      str(process.env.MONITORING_TELEGRAM_CHANNEL).trim() ||
      DEFAULT_TELEGRAM_CHANNEL,
    notifyOnRecovery: settings.notifyOnRecovery === undefined ? true : Boolean(settings.notifyOnRecovery),
    sslWarnDays: sslWarnDays > 0 ? sslWarnDays : AVAILABILITY_SSL_WARN_DAYS,
  }
}

/** HTTP-проверка страницы или API. Редирект на языковой префикс — норма. */
async function checkHttp(target: AvailabilityTarget, url: string): Promise<AvailabilityCheck> {
  const startedAt = Date.now()
  const checkedAt = isoNow()
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      cache: 'no-store',
      signal: AbortSignal.timeout(AVAILABILITY_TIMEOUT_MS),
      headers: {
        'user-agent': 'N15-Availability-Monitor/1.0',
        'cache-control': 'no-cache',
      },
    })
    const latencyMs = Date.now() - startedAt
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined)
      return {
        target,
        url,
        outcome: 'error',
        statusCode: res.status,
        error: `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`,
        latencyMs,
        checkedAt,
      }
    }

    const contentType = str(res.headers.get('content-type')).toLowerCase()
    const body = await res.text()

    if (target === 'api') {
      try {
        const json = JSON.parse(body) as { results?: unknown }
        if (!Array.isArray(json.results)) {
          return {
            target,
            url,
            outcome: 'error',
            statusCode: res.status,
            error: 'API вернул неожиданный ответ: нет списка results',
            latencyMs,
            checkedAt,
          }
        }
      } catch {
        return {
          target,
          url,
          outcome: 'error',
          statusCode: res.status,
          error: 'API вернул не JSON',
          latencyMs,
          checkedAt,
        }
      }
    } else {
      if (!contentType.includes('text/html')) {
        return {
          target,
          url,
          outcome: 'error',
          statusCode: res.status,
          error: `неожиданный Content-Type: ${contentType || 'не задан'}`,
          latencyMs,
          checkedAt,
        }
      }
      // Пустая или обрезанная страница — тоже недоступность, даже с кодом 200
      if (body.length < 200) {
        return {
          target,
          url,
          outcome: 'error',
          statusCode: res.status,
          error: `слишком короткий ответ (${body.length} байт)`,
          latencyMs,
          checkedAt,
        }
      }
    }

    return { target, url, outcome: 'ok', statusCode: res.status, latencyMs, checkedAt }
  } catch (error) {
    return {
      target,
      url,
      outcome: 'error',
      error: errorText(error),
      latencyMs: Date.now() - startedAt,
      checkedAt,
    }
  }
}

/** Карточка последнего опубликованного объекта: её и открывают посетители */
async function checkObjectCard(payload: Payload, base: string): Promise<AvailabilityCheck> {
  const checkedAt = isoNow()
  try {
    const { docs } = await payload.find({
      collection: 'objects',
      where: { status: { equals: 'published' } },
      sort: '-updatedAt',
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    const slug = str((docs[0] as Json | undefined)?.slug).trim()
    if (!slug) {
      return {
        target: 'object',
        url: `${base}/catalog`,
        outcome: 'skipped',
        error: 'нет опубликованных объектов',
        latencyMs: 0,
        checkedAt,
      }
    }
    return checkHttp('object', `${base}/catalog/${encodeURIComponent(slug)}`)
  } catch (error) {
    return {
      target: 'object',
      url: `${base}/catalog`,
      outcome: 'error',
      error: `не удалось выбрать опубликованный объект: ${errorText(error)}`,
      latencyMs: 0,
      checkedAt,
    }
  }
}

/** Проверка TLS: цепочка и срок действия сертификата (порог — sslWarnDays) */
function checkSsl(host: string | null, warnDays: number): Promise<AvailabilityCheck> {
  const checkedAt = isoNow()
  const startedAt = Date.now()
  if (!host) {
    return Promise.resolve({
      target: 'ssl',
      url: '—',
      outcome: 'skipped',
      error: 'локальный адрес — SSL не проверяется',
      latencyMs: 0,
      checkedAt,
    })
  }

  const url = `https://${host}`
  return new Promise((resolve) => {
    let settled = false
    const finish = (result: Omit<AvailabilityCheck, 'target' | 'url' | 'latencyMs' | 'checkedAt'>) => {
      if (settled) return
      settled = true
      resolve({
        target: 'ssl',
        url,
        latencyMs: Date.now() - startedAt,
        checkedAt,
        ...result,
      })
      socket.destroy()
    }

    const socket = tls.connect(
      {
        host,
        port: 443,
        servername: host,
        rejectUnauthorized: true,
        timeout: AVAILABILITY_TIMEOUT_MS,
      },
      () => {
        try {
          const certificate = socket.getPeerCertificate()
          const validTo = certificate?.valid_to ? new Date(certificate.valid_to) : null
          if (!certificate || !validTo || Number.isNaN(validTo.getTime())) {
            finish({ outcome: 'error', error: 'не удалось прочитать срок действия сертификата' })
            return
          }
          if (!socket.authorized) {
            finish({
              outcome: 'error',
              error: `TLS: ${truncate(String(socket.authorizationError || 'сертификат не принят'), 200)}`,
            })
            return
          }
          const daysLeft = (validTo.getTime() - Date.now()) / DAY_MS
          if (daysLeft <= 0) {
            finish({
              outcome: 'error',
              error: `сертификат истёк ${validTo.toISOString().slice(0, 10)}`,
              sslDaysLeft: daysLeft,
            })
            return
          }
          if (daysLeft <= warnDays) {
            finish({
              outcome: 'error',
              error: `сертификат истекает через ${Math.floor(daysLeft)} дн. (${validTo.toISOString().slice(0, 10)})`,
              sslDaysLeft: daysLeft,
            })
            return
          }
          finish({ outcome: 'ok', sslDaysLeft: daysLeft })
        } catch (error) {
          finish({ outcome: 'error', error: `TLS: ${errorText(error)}` })
        }
      },
    )

    socket.on('timeout', () => {
      finish({ outcome: 'error', error: `TLS: таймаут ${AVAILABILITY_TIMEOUT_MS / 1000} с` })
    })
    socket.on('error', (error) => {
      finish({ outcome: 'error', error: `TLS: ${errorText(error)}` })
    })
  })
}

async function findOpenIncident(payload: Payload, target: AvailabilityTarget): Promise<Json | null> {
  const { docs } = await payload.find({
    collection: 'monitoring-incidents',
    where: {
      and: [{ target: { equals: target } }, { status: { equals: 'open' } }],
    },
    sort: '-startedAt',
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  return (docs[0] as Json | undefined) || null
}

/** Кандидаты на отправку: бот площадок → бот Instagram → переменная окружения */
async function telegramTokens(payload: Payload): Promise<string[]> {
  const tokens: string[] = []
  const add = (value: unknown) => {
    const token = str(value).trim()
    if (token && !tokens.includes(token)) tokens.push(token)
  }
  try {
    const settings = asRecord(
      await payload.findGlobal({ slug: 'platform-settings', depth: 0, overrideAccess: true }),
    )
    add(asRecord(settings.telegram).token)
  } catch {
    // Интеграции площадок ещё не настроены — пробуем следующие источники
  }
  try {
    const settings = asRecord(
      await payload.findGlobal({ slug: 'instagram-settings', depth: 0, overrideAccess: true }),
    )
    add(settings.botToken)
  } catch {
    // Токена Instagram может не быть — это не ошибка мониторинга
  }
  add(process.env.TELEGRAM_BOT_TOKEN)

  // Рабочий токен — первым: иначе каждый раз ждём таймаут/отказ чужого бота
  if (preferredToken && tokens.includes(preferredToken)) {
    return [preferredToken, ...tokens.filter((token) => token !== preferredToken)]
  }
  return tokens
}

/**
 * Кому отправлять: chat_id из настроек/окружения, иначе создатель канала.
 * Найденный получатель запоминается в настройках, чтобы не искать каждый раз.
 */
async function resolveTelegramChat(
  payload: Payload,
  config: MonitoringConfig,
  tokens: string[],
): Promise<{ id: string; title: string }> {
  const configured = config.telegramChatId.trim()
  if (configured) return { id: configured, title: config.telegramChatTitle }
  if (discoveredChat) return discoveredChat

  for (const token of tokens) {
    try {
      const admins = await telegramCall<TelegramChatMember[]>(
        token,
        'getChatAdministrators',
        { chat_id: config.telegramChannel },
        { timeoutMs: TELEGRAM_TIMEOUT_MS },
      )
      if (!Array.isArray(admins)) continue
      const human =
        admins.find((member) => !member.user?.is_bot && member.status === 'creator') ||
        admins.find((member) => !member.user?.is_bot && member.status === 'administrator')
      const id = human?.user?.id
      if (!id) continue
      preferredToken = token

      discoveredChat = {
        id: String(id),
        title: chatTitle(human?.user) || `ID ${id}`,
      }
      try {
        await payload.updateGlobal({
          slug: 'monitoring-settings',
          data: {
            telegramChatId: discoveredChat.id,
            telegramChatTitle: discoveredChat.title,
          },
          overrideAccess: true,
        })
        rememberedChatTitle = discoveredChat.title
      } catch {
        // Не смогли сохранить — отправим и так, в следующий раз поищем снова
      }
      return discoveredChat
    } catch {
      // У этого бота нет прав на список администраторов — пробуем следующий
    }
  }
  return { id: '', title: '' }
}

async function rememberChat(
  payload: Payload,
  chat: { title?: string; first_name?: string; username?: string } | null | undefined,
): Promise<void> {
  const title = chatTitle(chat)
  if (!title || title === rememberedChatTitle) return
  rememberedChatTitle = title
  try {
    await payload.updateGlobal({
      slug: 'monitoring-settings',
      data: { telegramChatTitle: title },
      overrideAccess: true,
    })
  } catch {
    // Название чата — украшение отчёта, из-за него проверку не роняем
  }
}

/** Отправка администратору. Пробуем все известные токены: у них разные права. */
async function sendAdminMessage(
  payload: Payload,
  config: MonitoringConfig,
  text: string,
): Promise<{ ok: boolean; error?: string }> {
  const tokens = await telegramTokens(payload)
  if (!tokens.length) {
    return {
      ok: false,
      error: 'не найден токен Telegram-бота (задайте его в «Интеграциях площадок» или TELEGRAM_BOT_TOKEN)',
    }
  }

  const chat = await resolveTelegramChat(payload, config, tokens)
  if (!chat.id) {
    return {
      ok: false,
      error:
        'не удалось определить Telegram-чат администратора: укажите chat_id в настройках «Мониторинг доступности»',
    }
  }

  const errors: string[] = []
  for (const token of tokens) {
    try {
      const message = await telegramCall<{
        chat?: { title?: string; first_name?: string; username?: string }
      }>(
        token,
        'sendMessage',
        { chat_id: chat.id, text, disable_web_page_preview: true },
        { timeoutMs: TELEGRAM_TIMEOUT_MS },
      )
      preferredToken = token
      await rememberChat(payload, message?.chat)
      return { ok: true }
    } catch (error) {
      errors.push(errorText(error))
    }
  }
  return {
    ok: false,
    error: truncate(errors.join('; ') || 'Telegram не принял сообщение', MAX_NOTIFICATION_ERROR_LENGTH),
  }
}

function failureMessage(check: AvailabilityCheck, startedAt: string, failures: number): string {
  return [
    `🚨 N15: проверка не проходит — ${availabilityTargetLabel(check.target)}`,
    `Адрес: ${check.url}`,
    `Ошибка: ${check.error || 'неизвестная ошибка'}`,
    `Ошибок подряд: ${failures}`,
    `Сбой с: ${formatMoscow(startedAt)} (МСК)`,
  ].join('\n')
}

function recoveryMessage(
  check: AvailabilityCheck,
  startedAt: string,
  resolvedAt: string,
  durationSeconds: number,
): string {
  const response = check.statusCode ? `HTTP ${check.statusCode}` : 'OK'
  return [
    `✅ N15: доступность восстановлена — ${availabilityTargetLabel(check.target)}`,
    `Адрес: ${check.url}`,
    `Простой: ${formatDuration(durationSeconds)} (с ${formatMoscow(startedAt)} по ${formatMoscow(resolvedAt)})`,
    `Ответ: ${response}`,
  ].join('\n')
}

/**
 * Запись результата в журнал: открыть сбой, обновить или закрыть.
 * Уведомление — только на второй ошибке подряд и только один раз.
 */
async function handleCheck(
  payload: Payload,
  config: MonitoringConfig,
  check: AvailabilityCheck,
): Promise<CheckHandling> {
  if (check.outcome === 'skipped') return {}

  const open = await findOpenIncident(payload, check.target)

  if (check.outcome === 'error') {
    if (!open) {
      await payload.create({
        collection: 'monitoring-incidents',
        data: {
          target: check.target,
          url: check.url,
          status: 'open',
          startedAt: check.checkedAt,
          lastCheckedAt: check.checkedAt,
          failures: 1,
          lastError: check.error || '',
          lastStatusCode: check.statusCode,
          lastLatencyMs: check.latencyMs,
        },
        overrideAccess: true,
      })
      return { opened: true }
    }

    const failures = num(open.failures) + 1
    await payload.update({
      collection: 'monitoring-incidents',
      id: open.id as number,
      data: {
        failures,
        lastCheckedAt: check.checkedAt,
        lastError: check.error || '',
        lastStatusCode: check.statusCode,
        lastLatencyMs: check.latencyMs,
      },
      overrideAccess: true,
    })

    // Первая ошибка только открыла сбой; администратора будим на второй.
    // Отправку собираем в runInner: несколько упавших целей — одно сообщение.
    if (!open.notifiedAt && failures >= 2) {
      return {
        alert: {
          incidentId: open.id as number,
          kind: 'failure',
          check,
          startedAt: str(open.startedAt) || check.checkedAt,
          failures,
        },
      }
    }
    return {}
  }

  // Проверка прошла: закрываем открытый сбой и считаем время восстановления
  if (!open) return {}
  const resolvedMs = Date.parse(check.checkedAt) - Date.parse(str(open.startedAt))
  const durationSeconds = Number.isFinite(resolvedMs) && resolvedMs > 0 ? Math.round(resolvedMs / 1000) : 0

  await payload.update({
    collection: 'monitoring-incidents',
    id: open.id as number,
    data: {
      status: 'resolved',
      resolvedAt: check.checkedAt,
      durationSeconds,
      lastCheckedAt: check.checkedAt,
      lastStatusCode: check.statusCode,
      lastLatencyMs: check.latencyMs,
      notificationError: '',
    },
    overrideAccess: true,
  })

  // Сообщаем о восстановлении только если о сбое уже сообщали
  if (open.notifiedAt && config.notifyOnRecovery) {
    return {
      resolved: true,
      alert: {
        incidentId: open.id as number,
        kind: 'recovery',
        check,
        startedAt: str(open.startedAt) || check.checkedAt,
        failures: num(open.failures),
        durationSeconds,
      },
    }
  }

  return { resolved: true }
}

async function runInner(
  payload: Payload,
  opts: { force?: boolean },
): Promise<AvailabilityRunResult> {
  const startedAt = isoNow()
  const config = await loadConfig(payload)

  if (!config.enabled && !opts.force) {
    return {
      disabled: true,
      checked: 0,
      skipped: 0,
      failures: 0,
      opened: 0,
      resolved: 0,
      notified: 0,
      lines: ['Мониторинг выключен в настройках «Мониторинг доступности»'],
      errors: [],
    }
  }

  const base = baseUrl()
  const checks = await Promise.all([
    checkHttp('home', `${base}/`),
    checkHttp('catalog', `${base}/catalog`),
    checkHttp('api', `${base}/api/search?q=${encodeURIComponent('квартира')}&lang=ru`),
    checkSsl(sslHostname(base), config.sslWarnDays),
    checkObjectCard(payload, base),
  ])

  const lines = checks.map(availabilitySummary)
  const errors: string[] = []
  const alerts: PendingAlert[] = []
  let opened = 0
  let resolved = 0
  let notified = 0

  for (const check of checks) {
    try {
      const result = await handleCheck(payload, config, check)
      if (result.opened) opened += 1
      if (result.resolved) resolved += 1
      if (result.alert) alerts.push(result.alert)
    } catch (error) {
      // Сбой записи не должен обрывать остальные проверки
      const message = errorText(error)
      errors.push(`${availabilityTargetLabel(check.target)}: ${message}`)
      lines.push(`${availabilityTargetLabel(check.target)}: не удалось записать результат — ${message}`)
    }
  }

  // Несколько целей упали одновременно — одно сообщение, а не четыре подряд
  if (alerts.length > 0) {
    const text = alerts
      .map((alert) =>
        alert.kind === 'failure'
          ? failureMessage(alert.check, alert.startedAt, alert.failures)
          : recoveryMessage(alert.check, alert.startedAt, alert.check.checkedAt, alert.durationSeconds || 0),
      )
      .join('\n\n')
    const sent = await sendAdminMessage(payload, config, text)
    const sentAt = isoNow()

    for (const alert of alerts) {
      try {
        if (sent.ok) {
          if (alert.kind === 'failure') {
            await payload.update({
              collection: 'monitoring-incidents',
              id: alert.incidentId,
              data: { notifiedAt: sentAt, notificationError: '' },
              overrideAccess: true,
            })
            notified += 1
          }
        } else {
          await payload.update({
            collection: 'monitoring-incidents',
            id: alert.incidentId,
            data: { notificationError: sent.error || 'Telegram не принял сообщение' },
            overrideAccess: true,
          })
        }
      } catch (error) {
        const message = `не удалось сохранить отметку об уведомлении: ${errorText(error)}`
        errors.push(message)
        lines.push(message)
      }
    }

    if (!sent.ok) {
      const message = `Telegram: уведомление не отправлено — ${sent.error || 'неизвестная ошибка'}`
      errors.push(message)
      lines.push(message)
    }
  }

  const failures = checks.filter((check) => check.outcome === 'error').length
  const skipped = checks.filter((check) => check.outcome === 'skipped').length
  const finishedAt = isoNow()

  try {
    await payload.updateGlobal({
      slug: 'monitoring-settings',
      data: {
        lastCheckAt: finishedAt,
        lastReport: [`Проверка ${formatMoscow(startedAt)} (МСК)`, ...lines].join('\n'),
      },
      overrideAccess: true,
    })
  } catch (error) {
    errors.push(`настройки: ${errorText(error)}`)
  }

  // Успешные проходы каждые 5 минут лог не засоряют — пишем только события
  if (failures > 0 || resolved > 0 || notified > 0 || errors.length > 0) {
    console.log(
      `[availability] проверка: целей ${checks.length}, ошибок ${failures}, восстановлено ${resolved}, уведомлений ${notified}`,
    )
  }

  return {
    disabled: false,
    checked: checks.length - skipped,
    skipped,
    failures,
    opened,
    resolved,
    notified,
    lines,
    errors,
  }
}

/**
 * Один проход мониторинга. Вызывается таймером раз в 5 минут и вручную
 * маршрутом /api/monitoring/check (force — проверить даже при выключателе).
 * Повторный вызов во время идущей проверки получает её же результат.
 */
export function runAvailabilityCheck(
  payload: Payload,
  opts: { force?: boolean } = {},
): Promise<AvailabilityRunResult> {
  if (running) return running
  running = runInner(payload, opts).finally(() => {
    running = null
  })
  return running
}

/** Список целей — для отчёта в админке и документации */
export const availabilityTargets = AVAILABILITY_TARGETS
