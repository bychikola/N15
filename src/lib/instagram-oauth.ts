/**
 * Два официальных способа входа Instagram.
 *
 * 1. Business Login for Instagram (Instagram Login) — «классический» вход:
 *    браузер уходит на www.instagram.com/oauth/authorize, код меняется на
 *    короткоживущий токен (api.instagram.com), затем на долгоживущий
 *    (graph.instagram.com), профиль читается с graph.instagram.com.
 *
 * 2. Instagram API with Unified Login — рекомендуемый Meta способ для новых
 *    приложений. Вход идёт через Facebook Login for Business с config_id,
 *    код меняется на токен системного пользователя бизнес-портфолио
 *    (Business Integration System User Access Token) на graph.facebook.com,
 *    доступные Instagram-аккаунты читаются с /me/assigned_instagram_accounts,
 *    публикации — с graph.facebook.com/{ig-user-id}/media.
 *
 * Пароль Instagram/Facebook вводится только на сайте Meta и в CRM не
 * попадает. Приложение задаётся в CRM или переменных окружения. Сторонних
 * API и платных сервисов здесь нет.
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

/**
 * Unified Login: несекретные реквизиты приложения N15 Realty Connect.
 * Их можно переопределить в CRM или переменными окружения; App Secret
 * в код не зашит и должен быть вставлен только в CRM.
 */
export const INSTAGRAM_UNIFIED_DEFAULT_APP_ID = '1535659078624578'
export const INSTAGRAM_UNIFIED_DEFAULT_CONFIG_ID = '1837428764247741'
export const INSTAGRAM_UNIFIED_DEFAULT_REDIRECT_URI =
  'https://n15-realty.ru/api/platforms/instagram/oauth/callback'
/** Целевой аккаунт N15; если доступно несколько — подключаем именно его */
export const INSTAGRAM_UNIFIED_DEFAULT_TARGET_USERNAME = 'nedvizhimost_15'

const GRAPH_VERSION = String(process.env.INSTAGRAM_GRAPH_VERSION || 'v23.0').trim()
const HTTP_TIMEOUT_MS = 20_000
/** Проверка доступности хостов Meta не должна держать кнопку дольше этого времени */
const REACHABILITY_TIMEOUT_MS = 8_000

type Json = Record<string, unknown>

export type InstagramOAuthSource = 'settings' | 'env' | 'request' | 'default'
/** Способ входа: от него зависят authorize URL и обмен кода */
export type InstagramOAuthMethod = 'instagram' | 'unified'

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

/**
 * Настройки Unified Login. Здесь нет scopes: права задаются в конфигурации
 * Facebook Login for Business в панели Meta (config_id), а не в URL.
 */
export interface InstagramUnifiedOAuthConfig {
  appId: string
  appSecret: string
  configId: string
  redirectUri: string
  /** Какой аккаунт выбирать, если системному пользователю доступно несколько */
  targetUsername: string
  appIdSource: InstagramOAuthSource | null
  appSecretSource: InstagramOAuthSource | null
  configIdSource: InstagramOAuthSource | null
  redirectUriSource: InstagramOAuthSource | null
  targetUsernameSource: InstagramOAuthSource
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

/** Числовой идентификатор Meta без пробелов: App ID и config_id — цифры */
export function isMetaNumericId(value: unknown): boolean {
  return /^\d{6,25}$/.test(text(value))
}

/**
 * Собрать настройки Unified Login.
 *
 * Приоритет: CRM → переменные окружения → реквизиты приложения N15 по
 * умолчанию. App Secret по умолчанию пуст: его нельзя хранить в коде, его
 * вставляет руководитель в CRM. Redirect URI по умолчанию — адрес, который
 * зарегистрирован в Meta для приложения N15; если CRM открыт на другом
 * домене, администратор может переопределить его в настройках.
 */
export function resolveInstagramUnifiedOAuthConfig(
  settings: InstagramOAuthSettings,
): InstagramUnifiedOAuthConfig {
  const settingAppId = text(settings.unifiedAppId)
  const envAppId = text(process.env.INSTAGRAM_UNIFIED_APP_ID)
  const appId = settingAppId || envAppId || INSTAGRAM_UNIFIED_DEFAULT_APP_ID

  const settingSecret = text(settings.unifiedAppSecret)
  const envSecret = text(process.env.INSTAGRAM_UNIFIED_APP_SECRET)
  const appSecret = settingSecret || envSecret

  const settingConfigId = text(settings.unifiedConfigId)
  const envConfigId = text(process.env.INSTAGRAM_UNIFIED_CONFIG_ID)
  const configId = settingConfigId || envConfigId || INSTAGRAM_UNIFIED_DEFAULT_CONFIG_ID

  const settingRedirect = text(settings.unifiedRedirectUri)
  const envRedirect = text(process.env.INSTAGRAM_UNIFIED_REDIRECT_URI)
  const redirectUri = settingRedirect || envRedirect || INSTAGRAM_UNIFIED_DEFAULT_REDIRECT_URI

  const settingTarget = text(settings.unifiedTargetUsername)
  const envTarget = text(process.env.INSTAGRAM_UNIFIED_TARGET_USERNAME)
  const targetUsername = normalizeInstagramUsername(
    settingTarget || envTarget || INSTAGRAM_UNIFIED_DEFAULT_TARGET_USERNAME,
  )

  return {
    appId,
    appSecret,
    configId,
    redirectUri,
    targetUsername,
    appIdSource: settingAppId ? 'settings' : envAppId ? 'env' : 'default',
    appSecretSource: settingSecret ? 'settings' : envSecret ? 'env' : null,
    configIdSource: settingConfigId ? 'settings' : envConfigId ? 'env' : 'default',
    redirectUriSource: settingRedirect ? 'settings' : envRedirect ? 'env' : 'default',
    targetUsernameSource: settingTarget ? 'settings' : envTarget ? 'env' : 'default',
    configured:
      isMetaNumericId(appId) &&
      !!appSecret &&
      isMetaNumericId(configId) &&
      /^https:\/\//i.test(redirectUri),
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
  /** v2 добавил способ входа; v1 (без m) считается Instagram Login */
  v: 1 | 2
  /** id администратора, который начал вход */
  uid: number
  /** время создания, мс */
  ts: number
  /** одноразовый шум */
  n: string
  /** redirect_uri, с которым начиналась авторизация */
  r: string
  /** способ входа: Instagram Login или Unified Login */
  m: InstagramOAuthMethod
}

/**
 * Одноразовость state в пределах процесса: после успешной проверки state
 * помечается использованным. Код авторизации Meta и так одноразовый, но это
 * дополнительно защищает от повторного проигрывания ссылки. В кластере из
 * нескольких процессов память у каждого своя — там роль второй линии играет
 * одноразовый code.
 */
const usedOAuthStates = new Map<string, number>()

function pruneUsedOAuthStates(now: number): void {
  for (const [key, expiresAt] of usedOAuthStates) {
    if (expiresAt <= now) usedOAuthStates.delete(key)
  }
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
 * подменить uid, способ входа или redirect_uri, время жизни ограничено.
 */
export function createInstagramOAuthState(
  userId: number,
  redirectUri: string,
  method: InstagramOAuthMethod = 'instagram',
): string {
  const payload: InstagramOAuthState = {
    v: 2,
    uid: userId,
    ts: Date.now(),
    n: randomBytes(16).toString('base64url'),
    r: redirectUri,
    m: method === 'unified' ? 'unified' : 'instagram',
  }
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  return `${body}.${signState(body)}`
}

export function readInstagramOAuthState(
  state: string,
  userId: number,
  expectedMethod?: InstagramOAuthMethod,
): InstagramOAuthState | null {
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
  if (payload.v !== 1 && payload.v !== 2) return null
  if (payload.uid !== userId) return null
  if (typeof payload.ts !== 'number') return null
  const age = Date.now() - payload.ts
  if (age < 0 || age > INSTAGRAM_OAUTH_STATE_TTL_MS) return null
  if (typeof payload.r !== 'string' || !/^https?:\/\//i.test(payload.r)) return null
  if (typeof payload.n !== 'string' || !payload.n) return null

  // Старые state (v1) выпускались только для Instagram Login
  const method: InstagramOAuthMethod = payload.v === 1 ? 'instagram' : payload.m === 'unified' ? 'unified' : 'instagram'
  if (expectedMethod && method !== expectedMethod) return null

  return { ...(payload as InstagramOAuthState), m: method }
}

/**
 * Проверить state и пометить его использованным. Возвращает данные state
 * только один раз; повторный callback с той же ссылкой отклоняется.
 */
export function consumeInstagramOAuthState(
  state: string,
  userId: number,
  expectedMethod?: InstagramOAuthMethod,
): InstagramOAuthState | null {
  const payload = readInstagramOAuthState(state, userId, expectedMethod)
  if (!payload) return null

  const now = Date.now()
  pruneUsedOAuthStates(now)
  const key = String(state)
  if (usedOAuthStates.has(key)) return null
  usedOAuthStates.set(key, now + INSTAGRAM_OAUTH_STATE_TTL_MS)
  return payload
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

export type InstagramOAuthErrorCode = 'network' | 'exchange' | 'profile' | 'accounts' | 'media' | 'refresh'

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

/**
 * URL входа Unified Login. Это Facebook Login for Business: права и тип
 * токена задаёт config_id, поэтому scope здесь не передаётся.
 * override_default_response_type=true нужен, чтобы Meta вернула code, а не
 * токен во фрагменте; prompt=login показывает выбор аккаунта.
 */
export function instagramUnifiedAuthorizeUrl(config: InstagramUnifiedOAuthConfig, state: string): string {
  const params = new URLSearchParams({
    client_id: config.appId,
    config_id: config.configId,
    display: 'popup',
    override_default_response_type: 'true',
    redirect_uri: config.redirectUri,
    response_type: 'code',
    state,
    prompt: 'login',
  })
  return `https://www.facebook.com/dialog/oauth?${params.toString()}`
}

/** appsecret_proof: Meta требует его, если в приложении включена защита секретом */
function addAppSecretProof(params: URLSearchParams, token: string, appSecret: string): void {
  if (!appSecret) return
  params.set('appsecret_proof', createHmac('sha256', appSecret).update(token).digest('hex'))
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

// --- Instagram API with Unified Login -----------------------------------------

export interface InstagramUnifiedToken {
  accessToken: string
  /** Тип токена из ответа Meta, обычно bearer */
  tokenType: string
  /**
   * Срок жизни в секундах: 0 — бессрочный, null — Meta не указала срок.
   * Это токен системного пользователя бизнес-портфолио, а не 60-дневный
   * пользовательский токен Instagram Login.
   */
  expiresIn: number | null
}

function optionalSeconds(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, Math.round(value))
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Math.max(0, Math.round(Number(value)))
  return null
}

/**
 * Обмен кода Unified Login на Business Integration System User Access Token.
 * Это обычный OAuth-обмен Facebook Login for Business: GET к
 * graph.facebook.com/{version}/oauth/access_token с Meta App ID и App Secret
 * (не Instagram App ID/Secret). redirect_uri должен совпадать с тем, что был
 * в ссылке авторизации.
 */
export async function exchangeInstagramUnifiedCode(
  config: InstagramUnifiedOAuthConfig,
  code: string,
): Promise<InstagramUnifiedToken> {
  const params = new URLSearchParams({
    client_id: config.appId,
    client_secret: config.appSecret,
    redirect_uri: config.redirectUri,
    code,
  })
  const answer = await requestJson(
    `https://graph.facebook.com/${GRAPH_VERSION}/oauth/access_token?${params.toString()}`,
    { headers: { Accept: 'application/json' } },
    [config.appSecret, code],
  )
  const accessToken = text(answer.json?.access_token)
  if (!answer.ok || !accessToken) {
    throw new InstagramOAuthError('exchange', redactSecrets(metaError(answer), [config.appSecret, code]))
  }
  return {
    accessToken,
    tokenType: text(answer.json?.token_type),
    expiresIn: optionalSeconds(answer.json?.expires_in),
  }
}

export interface InstagramUnifiedAccount {
  igUserId: string
  username: string
}

/**
 * Instagram-аккаунты, которые бизнес-портфолио выделило системному
 * пользователю. С токеном Unified Login /me — это системный пользователь,
 * а не Instagram-аккаунт, поэтому профиль ищем здесь.
 */
export async function fetchInstagramUnifiedAccounts(
  token: string,
  appSecret = '',
): Promise<InstagramUnifiedAccount[]> {
  const params = new URLSearchParams({
    fields: 'id,username',
    limit: '100',
    access_token: token,
  })
  addAppSecretProof(params, token, appSecret)
  const answer = await requestJson(
    `https://graph.facebook.com/${GRAPH_VERSION}/me/assigned_instagram_accounts?${params.toString()}`,
    { headers: { Accept: 'application/json' } },
    [token],
  )
  if (!answer.ok || asRecord(answer.json?.error).message) {
    throw new InstagramOAuthError('accounts', redactSecrets(metaError(answer), [token]))
  }

  const data = Array.isArray(answer.json?.data) ? answer.json?.data : []
  const accounts: InstagramUnifiedAccount[] = []
  for (const item of data as Json[]) {
    const igUserId = text(item.id)
    const username = normalizeInstagramUsername(item.username)
    if (!igUserId || !username) continue
    accounts.push({ igUserId, username })
  }
  return accounts
}

/**
 * Выбрать аккаунт для подключения. Приоритет: целевое имя из настроек,
 * затем единственный доступный аккаунт. Если доступно несколько и целевого
 * среди них нет — null: молча подключать чужой аккаунт нельзя.
 */
export function chooseInstagramUnifiedAccount(
  accounts: InstagramUnifiedAccount[],
  targetUsername: string,
): InstagramUnifiedAccount | null {
  const target = normalizeInstagramUsername(targetUsername).toLowerCase()
  if (target) {
    const match = accounts.find(
      (account) => normalizeInstagramUsername(account.username).toLowerCase() === target,
    )
    if (match) return match
  }
  return accounts.length === 1 ? accounts[0] : null
}

/**
 * Проверка чтения публикаций выбранного аккаунта. Профиль и media — разные
 * права: без instagram_basic аккаунт может находиться, а публикации — нет.
 * Возвращает число доступных публикаций (может быть 0).
 */
export async function checkInstagramUnifiedMedia(
  igUserId: string,
  token: string,
  appSecret = '',
): Promise<number> {
  const params = new URLSearchParams({
    fields: 'id,media_type',
    limit: '3',
    access_token: token,
  })
  addAppSecretProof(params, token, appSecret)
  const answer = await requestJson(
    `https://graph.facebook.com/${GRAPH_VERSION}/${encodeURIComponent(igUserId)}/media?${params.toString()}`,
    { headers: { Accept: 'application/json' } },
    [token],
  )
  if (!answer.ok || asRecord(answer.json?.error).message) {
    throw new InstagramOAuthError('media', redactSecrets(metaError(answer), [token]))
  }
  const data = Array.isArray(answer.json?.data) ? answer.json?.data : []
  return data.length
}

// --- Доступность API Meta с сервера ------------------------------------------

export interface MetaEndpointStatus {
  key: string
  label: string
  url: string
  /** Сервер получил любой HTTP-ответ; сетевой таймаут/блокировка — false */
  reachable: boolean
  status: number
  ms: number
  error?: string
}

const META_ENDPOINTS: { key: string; label: string; url: string }[] = [
  {
    key: 'unified-login',
    label: 'Вход Unified Login (www.facebook.com)',
    url: 'https://www.facebook.com/dialog/oauth',
  },
  {
    key: 'unified-graph',
    label: 'Токен и публикации Unified Login (graph.facebook.com)',
    url: `https://graph.facebook.com/${GRAPH_VERSION}/`,
  },
  {
    key: 'instagram-authorize',
    label: 'Вход Instagram Login (www.instagram.com)',
    url: 'https://www.instagram.com/oauth/authorize',
  },
  {
    key: 'instagram-exchange',
    label: 'Обмен кода Instagram Login (api.instagram.com)',
    url: 'https://api.instagram.com/oauth/access_token',
  },
  {
    key: 'instagram-graph',
    label: 'Публикации Instagram Login (graph.instagram.com)',
    url: `https://graph.instagram.com/${GRAPH_VERSION}/`,
  },
]

/**
 * Проверка сетевой доступности официальных хостов Meta с сервера.
 * Запросы идут без токенов и секретов: любой HTTP-ответ (даже 400/405)
 * означает, что хост доступен; таймаут или ошибка DNS — недоступен.
 */
export async function checkMetaApiReachability(): Promise<MetaEndpointStatus[]> {
  return Promise.all(
    META_ENDPOINTS.map(async (endpoint) => {
      const started = Date.now()
      try {
        const res = await fetch(endpoint.url, {
          method: 'GET',
          redirect: 'manual',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(REACHABILITY_TIMEOUT_MS),
        })
        await res.body?.cancel()
        return {
          ...endpoint,
          reachable: true,
          status: res.status,
          ms: Date.now() - started,
        }
      } catch (error) {
        return {
          ...endpoint,
          reachable: false,
          status: 0,
          ms: Date.now() - started,
          error: redactSecrets(error, []),
        }
      }
    }),
  )
}
