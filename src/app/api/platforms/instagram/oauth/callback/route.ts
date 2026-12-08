import { getPayload } from 'payload'
import config from '@payload-config'
import { NextRequest, NextResponse } from 'next/server'
import { canAccessCrm, getCrmUser } from '@/app/crm/auth'
import { instagramOAuthRuntimeConfig, saveInstagramOAuthAccount } from '@/lib/instagram-service'
import {
  exchangeInstagramCode,
  exchangeInstagramLongLivedToken,
  fetchInstagramProfile,
  publicRequestOrigin,
  readInstagramOAuthState,
} from '@/lib/instagram-oauth'

/**
 * Возврат из Instagram после официального входа.
 *
 * Проверяем сессию администратора и подписанный state, меняем code на
 * короткоживущий и долгоживущий токены, читаем Instagram User ID и username
 * и сохраняем аккаунт. Наружу уходят только короткие коды результата —
 * ни токен, ни код, ни App Secret в URL не попадают.
 */
export const dynamic = 'force-dynamic'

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

  const params = req.nextUrl.searchParams
  const denied = params.get('error')
  if (denied) {
    console.error(
      'Instagram OAuth denied:',
      denied,
      params.get('error_reason') || '',
      params.get('error_description') || '',
    )
    return NextResponse.redirect(crmUrl(origin, req.nextUrl, { instagram: 'denied' }))
  }

  const state = readInstagramOAuthState(params.get('state') || '', user.id)
  if (!state) {
    return NextResponse.redirect(crmUrl(origin, req.nextUrl, { instagram: 'state' }))
  }

  const code = String(params.get('code') || '').trim()
  if (!code) {
    return NextResponse.redirect(crmUrl(origin, req.nextUrl, { instagram: 'exchange' }))
  }

  try {
    const payload = await getPayload({ config })
    const oauth = await instagramOAuthRuntimeConfig(payload, origin || req.nextUrl.origin)
    if (!oauth.configured) {
      return NextResponse.redirect(crmUrl(origin, req.nextUrl, { instagram: 'not_configured' }))
    }

    // Meta требует при обмене кода ровно тот redirect_uri, с которым
    // начиналась авторизация. Он лежит в подписанном state, поэтому смена
    // настроек между началом и возвратом обмен не ломает.
    const exchangeConfig = { ...oauth, redirectUri: state.r }
    const shortToken = await exchangeInstagramCode(exchangeConfig, code)
    const longToken = await exchangeInstagramLongLivedToken(exchangeConfig, shortToken.accessToken)
    const profile = await fetchInstagramProfile(longToken.accessToken)

    const saved = await saveInstagramOAuthAccount(payload, {
      igUserId: profile.igUserId || shortToken.userId,
      username: profile.username,
      accessToken: longToken.accessToken,
      expiresIn: longToken.expiresIn,
    })

    if (!saved.ok) {
      console.error('Instagram OAuth save error:', saved.error)
      const exists = saved.error.startsWith('Аккаунт @')
      return NextResponse.redirect(
        crmUrl(origin, req.nextUrl, {
          instagram: exists ? 'exists' : 'save',
          ...(exists ? { username: profile.username } : {}),
        }),
      )
    }

    return NextResponse.redirect(
      crmUrl(origin, req.nextUrl, {
        instagram: 'connected',
        username: saved.username,
        result: saved.created ? 'created' : saved.unchanged ? 'unchanged' : 'updated',
      }),
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const errorCode =
      error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code)
        : ''
    // Тексты ошибок Instagram уже очищены от токенов в instagram-oauth.ts
    console.error('Instagram OAuth callback error:', message)
    const status =
      errorCode === 'profile'
        ? 'profile'
        : errorCode === 'exchange' || errorCode === 'network'
          ? 'exchange'
          : 'server'
    return NextResponse.redirect(crmUrl(origin, req.nextUrl, { instagram: status }))
  }
}
