import { getPayload } from 'payload'
import config from '@payload-config'
import { NextRequest, NextResponse } from 'next/server'
import { canAccessCrm, getCrmUser } from '@/app/crm/auth'
import { instagramOAuthRuntimeConfig } from '@/lib/instagram-service'
import {
  createInstagramOAuthState,
  instagramAuthorizeUrl,
  publicRequestOrigin,
} from '@/lib/instagram-oauth'

/**
 * Начало официального входа Instagram (OAuth 2.0).
 *
 * Маршрут открывается переходом из CRM, поэтому проверяем сессию
 * администратора и сразу уводим браузер на www.instagram.com. Пароль
 * Instagram вводится только там; CRM его не видит и не запрашивает.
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

  try {
    const payload = await getPayload({ config })
    const oauth = await instagramOAuthRuntimeConfig(payload, origin || req.nextUrl.origin)
    if (!oauth.configured) {
      return NextResponse.redirect(crmUrl(origin, req.nextUrl, { instagram: 'not_configured' }))
    }
    const state = createInstagramOAuthState(user.id, oauth.redirectUri)
    return NextResponse.redirect(instagramAuthorizeUrl(oauth, state))
  } catch (error) {
    // В запросе участвуют секреты приложения — наружу отдаём только код ошибки
    console.error('Instagram OAuth start error:', error instanceof Error ? error.message : error)
    return NextResponse.redirect(crmUrl(origin, req.nextUrl, { instagram: 'server' }))
  }
}
