import { getPayload } from 'payload'
import config from '@payload-config'
import { NextRequest, NextResponse } from 'next/server'
import { canAccessCrm, getCrmUser } from '@/app/crm/auth'
import { instagramOAuthRuntimeConfig, instagramUnifiedRuntimeConfig } from '@/lib/instagram-service'
import {
  createInstagramOAuthState,
  instagramAuthorizeUrl,
  instagramUnifiedAuthorizeUrl,
  publicRequestOrigin,
  type InstagramOAuthMethod,
} from '@/lib/instagram-oauth'

/**
 * Начало официального входа Instagram (OAuth 2.0).
 *
 * ?method=instagram (по умолчанию) — Business Login for Instagram;
 * ?method=unified — Instagram API with Unified Login (Facebook Login for
 * Business, config_id). Маршрут открывается переходом из CRM, поэтому
 * проверяем сессию администратора и сразу уводим браузер на страницу входа
 * Meta. Пароль вводится только там; CRM его не видит и не запрашивает.
 */
export const dynamic = 'force-dynamic'

/** Абсолютный адрес возврата в CRM: относительный Location за прокси ненадёжен */
function crmUrl(origin: string, fallback: URL, params: Record<string, string>): URL {
  const url = new URL('/crm/integrations', origin || fallback.origin)
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
  return url
}

export async function GET(req: NextRequest) {
  const origin = publicRequestOrigin(req.headers, req.nextUrl)
  const user = await getCrmUser()
  if (!user || !canAccessCrm(user)) {
    return NextResponse.redirect(new URL('/crm/login', origin || req.nextUrl.origin))
  }
  if (user.role !== 'admin') {
    return NextResponse.redirect(crmUrl(origin, req.nextUrl, { instagram: 'forbidden' }))
  }

  const rawMethod = String(req.nextUrl.searchParams.get('method') || '').trim()
  if (rawMethod && rawMethod !== 'instagram' && rawMethod !== 'unified') {
    return NextResponse.redirect(crmUrl(origin, req.nextUrl, { instagram: 'method' }))
  }
  const method: InstagramOAuthMethod = rawMethod === 'unified' ? 'unified' : 'instagram'

  try {
    const payload = await getPayload({ config })

    if (method === 'unified') {
      const unified = await instagramUnifiedRuntimeConfig(payload)
      if (!unified.configured) {
        return NextResponse.redirect(crmUrl(origin, req.nextUrl, { instagram: 'unified_not_configured' }))
      }
      const state = createInstagramOAuthState(user.id, unified.redirectUri, 'unified')
      return NextResponse.redirect(instagramUnifiedAuthorizeUrl(unified, state))
    }

    const oauth = await instagramOAuthRuntimeConfig(payload, origin || req.nextUrl.origin)
    if (!oauth.configured) {
      return NextResponse.redirect(crmUrl(origin, req.nextUrl, { instagram: 'not_configured' }))
    }
    const state = createInstagramOAuthState(user.id, oauth.redirectUri, 'instagram')
    return NextResponse.redirect(instagramAuthorizeUrl(oauth, state))
  } catch (error) {
    // В запросе участвуют секреты приложения — наружу отдаём только код ошибки
    console.error('Instagram OAuth start error:', error instanceof Error ? error.message : error)
    return NextResponse.redirect(crmUrl(origin, req.nextUrl, { instagram: 'server' }))
  }
}
