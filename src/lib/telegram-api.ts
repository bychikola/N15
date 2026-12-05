/**
 * Транспорт Telegram Bot API для автоматической выгрузки Instagram.
 *
 * Зачем отдельный транспорт, а не обычный fetch: на этом сервере DNS отдаёт
 * для api.telegram.org адрес 149.154.166.110, который не отвечает по TCP
 * (проверки площадок в CRM это уже показывали как «Площадка не отвечает»).
 * Поэтому сначала пробуем обычный адрес, а затем — известные адреса Bot API
 * с TLS-именем api.telegram.org. Список можно переопределить переменной
 * окружения TELEGRAM_API_HOSTS (через запятую), не меняя код.
 *
 * Токен бота передаётся в пути запроса (так устроен Bot API), поэтому он
 * никогда не попадает в сообщения об ошибках и логи: все тексты ошибок
 * очищаются перед возвратом.
 */
import https from 'node:https'

/** Адрес из Bot API, который отвечает с этого сервера (проверено запросом getMe) */
const DEFAULT_FALLBACK_HOSTS = ['149.154.167.220']
/** Быстрая попытка обычного DNS-адреса: не ждём минуту, если он заблокирован */
const DIRECT_TIMEOUT_MS = 8_000
const DEFAULT_TIMEOUT_MS = 120_000
const MAX_RETRY_AFTER_SECONDS = 30

export class TelegramCallError extends Error {
  status: number
  retryAfter?: number

  constructor(message: string, status = 0, retryAfter?: number) {
    super(message)
    this.name = 'TelegramCallError'
    this.status = status
    this.retryAfter = retryAfter
  }
}

interface TelegramAnswer {
  ok?: boolean
  result?: unknown
  description?: string
  parameters?: { retry_after?: number }
}

interface RawAnswer {
  status: number
  body: string
}

let preferredHost: string | null = null

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Адреса для повторных попыток: свои из окружения, затем проверенный резерв */
function fallbackHosts(): string[] {
  const fromEnv = String(process.env.TELEGRAM_API_HOSTS || '')
    .split(',')
    .map((h) => h.trim())
    .filter(Boolean)
  return [...fromEnv, ...DEFAULT_FALLBACK_HOSTS]
}

/** Запрос к Bot API по конкретному адресу; TLS-имя всегда api.telegram.org */
function requestOnce(host: string, path: string, body: string, timeoutMs: number): Promise<RawAnswer> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host,
        port: 443,
        path,
        method: 'POST',
        // Сертификат проверяем по официальному имени, даже когда идём на IP
        servername: 'api.telegram.org',
        headers: {
          Host: 'api.telegram.org',
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(body),
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8') }))
      },
    )
    req.on('timeout', () => req.destroy(new Error('Telegram API: таймаут')))
    req.on('error', reject)
    req.end(body)
  })
}

/** Убрать токен из любого текста, который может попасть в лог или CRM */
function safeMessage(text: string, token: string): string {
  return token ? text.split(token).join('[токен скрыт]') : text
}

/**
 * Вызов метода Bot API. Возвращает result из ответа Telegram.
 *
 * Порядок адресов: ранее сработавший хост → обычный api.telegram.org →
 * резервные адреса. Ошибку авторизации (ok:false) не повторяем на других
 * адресах: это ответ самого Telegram, а не сетевая проблема.
 */
export async function telegramCall<T = unknown>(
  token: string,
  method: string,
  payload: Record<string, unknown> = {},
  opts?: { timeoutMs?: number },
): Promise<T> {
  const trimmed = String(token || '').trim()
  if (!trimmed) throw new TelegramCallError('Telegram: не задан токен бота')
  const path = `/bot${trimmed}/${method}`
  const body = JSON.stringify(payload)
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS

  const candidates: { host: string; timeoutMs: number }[] = []
  if (preferredHost) candidates.push({ host: preferredHost, timeoutMs })
  candidates.push({ host: 'api.telegram.org', timeoutMs: DIRECT_TIMEOUT_MS })
  for (const host of fallbackHosts()) {
    if (!candidates.some((c) => c.host === host)) candidates.push({ host, timeoutMs })
  }

  let lastError: Error | null = null
  for (const candidate of candidates) {
    let raw: RawAnswer
    try {
      raw = await requestOnce(candidate.host, path, body, candidate.timeoutMs)
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error))
      continue
    }

    let answer: TelegramAnswer | null = null
    try {
      answer = JSON.parse(raw.body) as TelegramAnswer
    } catch {
      lastError = new TelegramCallError(`Telegram API: неразборчивый ответ (HTTP ${raw.status})`, raw.status)
      continue
    }

    if (!answer || answer.ok !== true) {
      const retryAfter = Number(answer?.parameters?.retry_after) || 0
      const message = safeMessage(answer?.description || `Telegram API: ошибка (HTTP ${raw.status})`, trimmed)
      // 429 — единственная ошибка, которую имеет смысл повторить сразу
      if (raw.status === 429 && retryAfter > 0 && retryAfter <= MAX_RETRY_AFTER_SECONDS) {
        await sleep(retryAfter * 1000)
        try {
          const retry = await requestOnce(candidate.host, path, body, candidate.timeoutMs)
          const retryAnswer = JSON.parse(retry.body) as TelegramAnswer
          if (retryAnswer?.ok === true) {
            preferredHost = candidate.host
            return (retryAnswer.result ?? null) as T
          }
          throw new TelegramCallError(
            safeMessage(retryAnswer?.description || message, trimmed),
            retry.status,
            Number(retryAnswer?.parameters?.retry_after) || undefined,
          )
        } catch (error) {
          lastError = error instanceof Error ? error : new Error(String(error))
          continue
        }
      }
      throw new TelegramCallError(message, raw.status, retryAfter || undefined)
    }

    preferredHost = candidate.host
    return (answer.result ?? null) as T
  }

  const message = lastError ? safeMessage(lastError.message, trimmed) : 'Telegram API недоступен'
  throw new TelegramCallError(message)
}

/** Ответ getMe: кто именно получил токен (имя бота и @username) */
export interface TelegramBotInfo {
  id?: number
  username?: string
  first_name?: string
}

/** Ответ getChat: куда бот собирается публиковать */
export interface TelegramChatInfo {
  id?: number | string
  title?: string
  username?: string
  type?: string
}

/** Ответ getChatMember: права бота в канале */
export interface TelegramMemberInfo {
  status?: string
}

/** Полное имя канала для отчёта: «N15 — @nedvizhimost15» */
export function telegramChatLabel(chat: TelegramChatInfo | null): string {
  if (!chat) return ''
  const title = String(chat.title || '').trim()
  const username = String(chat.username || '').trim()
  if (title && username) return `${title} — @${username}`
  if (title) return title
  if (username) return `@${username}`
  return ''
}
