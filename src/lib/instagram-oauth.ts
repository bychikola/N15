/**
 * Instagram Login OAuth 2.0 — официальный вход Instagram (Business Login).
 *
 * Задача: подключить профессиональный аккаунт Instagram к выгрузке
 * «Instagram → Telegram» без ручного копирования Instagram User ID и токена.
 * Схема:
 * 1. Браузер администратора уходит на www.instagram.com/oauth/authorize;
 * 2. Instagram возвращает code на /api/platforms/instagram/oauth/callback;
 * 3. сервер меняет code на короткоживущий токен (api.instagram.com);
 * 4. сервер меняет его на долгоживущий, 60 дней (graph.instagram.com);
 * 5. сервер читает профиль: Instagram User ID и username.
 *
 * Пароль Instagram вводится только на сайте Instagram и в CRM не попадает.
 * Приложение (Instagram App ID/Secret) задаётся в CRM или переменных
 * окружения. Сторонних API и платных сервисов здесь нет.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { normalizeInstagramUsername } from './instagram'

/** Путь callback-маршрута: его же регистрируют в Meta как Valid OAuth Redirect URI */
export const INSTAGRAM_OAUTH_CALLBACK_PATH = '/api/platforms/instagram/oauth/callback'
/** Минимальное право для чтения публикаций профессионального аккаунта */
export const INSTAGRAM_OAUTH_DEFAULT_SCOPES = ['instagram_business_basic']
/** Ссылка авторизации живёт 10 минут: дольше пользователь всё равно не вводит пароль */
export const INSTAGRAM_OAUTH_STATE_TTL_MS = 10 * 60_000
/** Долгоживущий токен Instagram Login по умолчанию живёт 60 дней */
export const INSTAGRAM_LONG_LIVED_TOKEN_SECONDS = 60 * 24 * 60 * 60

const GRAPH_VERSION = String(process.env.INSTAGRAM_GRAPH_VERSION || 'v23.0').trim()
const HTTP_TIMEOUT_MS = 20_000

type Json = Record<string, unknown>

export type InstagramOAuthSource = 'settings' | 'env' | 'request' | 'default'

/** Настройки OAuth в объёме, котором их отдаёт глобал instagram-settings */
export type InstagramOAuthSettings = Record<string, unknown>

export interface InstagramOAuthConfig {
  appId: string
  appSecret: string
  redirectUri: string
  scopes: string[]
  appIdSource: InstagramOAuthSource | null
  appSecretSource: InstagramOAuthSource | null
  redirectUriSource: InstagramOAuthSource | null
  scopesSource: InstagramOAuthSource
  /** Можно ли начинать вход: заданы App ID, App Secret и корректный Redirect URI */
  configured: boolean
}

const text = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : ''

const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

const asRecord = (value: unknown): Json =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {}

/** Права из строки «a,b c» — в массив без пустых значений и повторов */
export function parseInstagramOAuthScopes(value: unknown): string[] {
  const raw = Array.isArray(value) ? value.map((item) => text(item)).join(',') : text(value)
  const scopes: string[] = []
  for (const part of raw.split(/[\s,]+/)) {
    if (!part || scopes.includes(part)) continue
    scopes.push(part)
  }
  return scopes
}

/**
 * Собрать настройки OAuth из глобала и окружения.
 *
 * Приоритет: значения из CRM → переменные окружения → текущий адрес CRM
 * (для Redirect URI) → значение по умолчанию (для прав). Redirect URI по
 * умолчанию считается по адресу, на котором открыт CRM: cookie сессии
 * Payload живёт на этом же домене, поэтому возврат из Instagram должен
 * приходить туда же.
 */
export function resolveInstagramOAuthConfig(
  settings: InstagramOAuthSettings,
  requestOrigin: string,
): InstagramOAuthConfig {
  const settingAppId = text(settings.oauthAppId)
  const envAppId = text(process.env.INSTAGRAM_APP_ID)
  const appId = settingAppId || envAppId

  const settingSecret = text(settings.oauthAppSecret)
  const envSecret = text(process.env.INSTAGRAM_APP_SECRET)
  const appSecret = settingSecret || envSecret

  const settingRedirect = text(settings.oauthRedirectUri)
  const envRedirect = text(process.env.INSTAGRAM_OAUTH_REDIRECT_URI)
  const origin = requestOrigin.replace(/\/+$/, '')
  const requestRedirect = origin ? `${origin}${INSTAGRAM_OAUTH_CALLBACK_PATH}` : ''
  const redirectUri = settingRedirect || envRedirect || requestRedirect

  const settingScopes = text(settings.oauthScopes)
  const envScopes = text(process.env.INSTAGRAM_OAUTH_SCOPES)
  const parsedScopes = parseInstagramOAuthScopes(settingScopes || envScopes)
  const scopes = parsedScopes.length ? parsedScopes : [...INSTAGRAM_OAUTH_DEFAULT_SCOPES]

  return {
    appId,
    appSecret,
    redirectUri,
    scopes,
    appIdSource: settingAppId ? 'settings' : envAppId ? 'env' : null,
    appSecretSource: settingSecret ? 'settings' : envSecret ? 'env' : null,
    redirectUriSource: settingRedirect ? 'settings' : envRedirect ? 'env' : requestRedirect ? 'request' : null,
    scopesSource: settingScopes ? 'settings' : envScopes ? 'env' : 'default',
    configured: !!appId && !!appSecret && /^https?:\/\//i.test(redirectUri),
  }
}

/** Публичный адрес запроса: Caddy присылает X-Forwarded-*, локально — Host */
export function publicRequestOrigin(headers: Headers, fallback?: URL | string): string {
  const forwardedHost = headers.get('x-forwarded-host')?.split(',')[0]?.trim()
  const headerHost = headers.get('host')?.trim()
  const forwardedProto = headers.get('x-forwarded-proto')?.split(',')[0]?.trim()

  let fallbackHost = ''
  let fallbackProto = ''
  if (fallback) {
    try {
      const url = fallback instanceof URL ? fallback : new URL(fallback)
      fallbackHost = url.host
      fallbackProto = url.protocol.replace(':', '')
    } catch {
      // Некорректный fallback не мешает: ниже используем заголовки
    }
  }

  const host = forwardedHost || headerHost || fallbackHost
  if (!host) return ''
  return `${forwardedProto || fallbackProto || 'https'}://${host}`
}

// --- Состояние OAuth (защита от подмены callback) -----------------------------

export interface InstagramOAuthState {
  v: 1
  /** id администратора, который начал вход */
  uid: number
  /** время создания, мс */
  ts: number
  /** одноразовый шум */
  n: string
  /** redirect_uri, с которым начиналась авторизация */
  r: string
}

function stateSecret(): string {
  return String(
    process.env.INSTAGRAM_OAUTH_STATE_SECRET ||
      process.env.PAYLOAD_SECRET ||
      'n15-dev-secret-change-in-production',
  )
}

function signState(body: string): string {
  return createHmac('sha256', stateSecret()).update(body).digest('base64url')
}

/**
 * Подписанное состояние без серверного хранилища: работает и когда CRM
 * открыт на основном домене, и когда на поддомене админки. Подпись не даёт
 * подменить uid или redirect_uri, время жизни ограничено.
 */
export function createInstagramOAuthState(userId: number, redirectUri: string): string {
  const payload: InstagramOAuthState = {
    v: 1,
    uid: userId,
    ts: Date.now(),
    n: randomBytes(16).toString('base64url'),
    r: redirectUri,
  }
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  return `${body}.${signState(body)}`
}

export function readInstagramOAuthState(state: string, userId: number): InstagramOAuthState | null {
  const [body, signature] = String(state || '').split('.')
  if (!body || !signature) return null

  const expected = signState(body)
  const actualBuffer = Buffer.from(signature)
  const expectedBuffer = Buffer.from(expected)
  if (actualBuffer.length !== expectedBuffer.length || !timingSafeEqual(actualBuffer, expectedBuffer)) {
    return null
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null

  const payload = parsed as Partial<InstagramOAuthState>
  if (payload.v !== 1 || payload.uid !== userId) return null
  if (typeof payload.ts !== 'number') return null
  const age = Date.now() - payload.ts
  if (age < 0 || age > INSTAGRAM_OAUTH_STATE_TTL_MS) return null
  if (typeof payload.r !== 'string' || !/^https?:\/\//i.test(payload.r)) return null
  if (typeof payload.n !== 'string' || !payload.n) return null

  return payload as InstagramOAuthState
}

// --- HTTP и ошибки Meta -------------------------------------------------------

/** Секреты не должны попасть в логи и тексты ошибок */
export function redactSecrets(value: unknown, secrets: string[]): string {
  let message = value instanceof Error ? value.message : String(value)
  for (const secret of secrets) {
    if (secret) message = message.split(secret).join('[секрет скрыт]')
  }
  return message
}

export type InstagramOAuthErrorCode = 'network' | 'exchange' | 'profile' | 'refresh'

export class InstagramOAuthError extends Error {
  readonly code: InstagramOAuthErrorCode

  constructor(code: InstagramOAuthErrorCode, message: string) {
    super(message)
    this.name = 'InstagramOAuthError'
    this.code = code
  }
}

interface JsonAnswer {
  ok: boolean
  status: number
  json: Json | null
  text: string
}

async function requestJson(url: string, init: RequestInit, secrets: string[]): Promise<JsonAnswer> {
  try {
    const res = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      cache: 'no-store',
    })
    const responseText = await res.text()
    let json: Json | null = null
    try {
      json = JSON.parse(responseText) as Json
    } catch {
      json = null
    }
    return { ok: res.ok, status: res.status, json, text: responseText }
  } catch (error) {
    throw new InstagramOAuthError('network', redactSecrets(error, secrets))
  }
}

/** Человеческий текст ошибки Meta: {error:{message,...}} или {error_message} */
function metaError(answer: JsonAnswer): string {
  const error = answer.json?.error
  if (typeof error === 'string') return error
  const record = asRecord(error)
  return (
    text(record.message) ||
    text(record.error_message) ||
    text(answer.json?.error_message) ||
    text(answer.json?.error_description) ||
    answer.text.slice(0, 300) ||
    'без описания'
  )
}

/** URL страницы входа Instagram. redirect_uri должен точно совпадать с настройкой Meta */
export function instagramAuthorizeUrl(config: InstagramOAuthConfig, state: string): string {
  const params = new URLSearchParams({
    client_id: config.appId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: config.scopes.join(','),
    state,
  })
  return `https://www.instagram.com/oauth/authorize?${params.toString()}`
}

export interface InstagramShortToken {
  accessToken: string
  /** Instagram User ID из ответа обмена кода */
  userId: string
  permissions: string
}

/**
 * Обмен authorization code на короткоживущий токен (1 час).
 * POST application/x-www-form-urlencoded, как в Business Login for Instagram.
 */
export async function exchangeInstagramCode(
  config: InstagramOAuthConfig,
  code: string,
): Promise<InstagramShortToken> {
  const body = new URLSearchParams({
    client_id: config.appId,
    client_secret: config.appSecret,
    grant_type: 'authorization_code',
    redirect_uri: config.redirectUri,
    code,
  })
  const answer = await requestJson(
    'https://api.instagram.com/oauth/access_token',
    {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    },
    [config.appSecret, code],
  )
  const accessToken = text(answer.json?.access_token)
  if (!answer.ok || !accessToken) {
    throw new InstagramOAuthError('exchange', redactSecrets(metaError(answer), [config.appSecret, code]))
  }
  return {
    accessToken,
    userId: text(answer.json?.user_id),
    permissions: text(answer.json?.permissions),
  }
}

export interface InstagramLongToken {
  accessToken: string
  /** Срок жизни в секундах (обычно 60 дней) */
  expiresIn: number
}

function longTokenFromAnswer(answer: JsonAnswer, secrets: string[]): InstagramLongToken {
  const accessToken = text(answer.json?.access_token)
  if (!answer.ok || !accessToken) {
    throw new InstagramOAuthError('exchange', redactSecrets(metaError(answer), secrets))
  }
  return {
    accessToken,
    expiresIn: num(answer.json?.expires_in) || INSTAGRAM_LONG_LIVED_TOKEN_SECONDS,
  }
}

/** Обмен короткоживущего токена на долгоживущий (60 дней) */
export async function exchangeInstagramLongLivedToken(
  config: InstagramOAuthConfig,
  shortToken: string,
): Promise<InstagramLongToken> {
  const params = new URLSearchParams({
    grant_type: 'ig_exchange_token',
    client_secret: config.appSecret,
    access_token: shortToken,
  })
  const answer = await requestJson(
    `https://graph.instagram.com/access_token?${params.toString()}`,
    { headers: { Accept: 'application/json' } },
    [config.appSecret, shortToken],
  )
  return longTokenFromAnswer(answer, [config.appSecret, shortToken])
}

/** Продление долгоживущего токена: вызывается заранее, до истечения 60 дней */
export async function refreshInstagramLongLivedToken(token: string): Promise<InstagramLongToken> {
  const params = new URLSearchParams({
    grant_type: 'ig_refresh_token',
    access_token: token,
  })
  const answer = await requestJson(
    `https://graph.instagram.com/refresh_access_token?${params.toString()}`,
    { headers: { Accept: 'application/json' } },
    [token],
  )
  return longTokenFromAnswer(answer, [token])
}

export interface InstagramProfile {
  igUserId: string
  username: string
  accountType: string
}

/**
 * Профиль по долгоживущему токену. Для Instagram API with Instagram Login
 * профессиональный аккаунт отдаёт user_id, username и account_type.
 * Именно user_id нужен как {ig-user-id} в запросах публикаций.
 */
export async function fetchInstagramProfile(token: string): Promise<InstagramProfile> {
  const params = new URLSearchParams({
    fields: 'user_id,username,account_type',
    access_token: token,
  })
  const answer = await requestJson(
    `https://graph.instagram.com/${GRAPH_VERSION}/me?${params.toString()}`,
    { headers: { Accept: 'application/json' } },
    [token],
  )
  const json = asRecord(answer.json)
  const igUserId = text(json.user_id) || text(json.id)
  const username = normalizeInstagramUsername(json.username)
  const accountType = text(json.account_type).toUpperCase()
  if (!answer.ok || !igUserId || !username) {
    throw new InstagramOAuthError('profile', redactSecrets(metaError(answer), [token]))
  }
  if (accountType === 'PERSONAL') {
    throw new InstagramOAuthError(
      'profile',
      'Аккаунт Instagram должен быть профессиональным (Business/Creator)',
    )
  }
  return { igUserId, username, accountType }
}
