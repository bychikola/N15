import { getPayload } from 'payload'
import config from '@payload-config'
import { NextRequest, NextResponse } from 'next/server'
import { canAccessCrm, getCrmUser } from '@/app/crm/auth'
import {
  deleteInstagramAccount,
  instagramBoard,
  runInstagramSweep,
  saveInstagramAccount,
  saveInstagramSettings,
  testInstagramAccount,
  testTelegramDestination,
  type InstagramAccountInput,
  type InstagramSettingsInput,
} from '@/lib/instagram-service'
import { checkMetaApiReachability, publicRequestOrigin } from '@/lib/instagram-oauth'

/**
 * «Instagram → Telegram» — раздел администратора.
 *
 * GET  — настройки выгрузки, аккаунты-источники и последние отправки.
 * POST — действия:
 *   saveSettings  — включить/выключить выгрузку, выбрать бота и канал;
 *   saveAccount   — добавить или изменить аккаунт Instagram;
 *   deleteAccount — убрать аккаунт из списка;
 *   testAccount   — реальный запрос к Instagram Graph API токеном аккаунта;
 *   testTelegram  — getMe/getChat: проверить бота и права в канале;
 *   syncNow       — выполнить проход выгрузки прямо сейчас.
 *
 * Доступ только у администратора: здесь токены Instagram и Telegram.
 */
async function requireAdmin(): Promise<{ ok: true } | { ok: false; response: NextResponse }> {
  const user = await getCrmUser()
  if (!user || !canAccessCrm(user)) {
    return { ok: false, response: NextResponse.json({ error: 'Доступ только для команды N15' }, { status: 403 }) }
  }
  if (user.role !== 'admin') {
    return { ok: false, response: NextResponse.json({ error: 'Настройка выгрузки доступна администратору' }, { status: 403 }) }
  }
  return { ok: true }
}

export async function GET(req: NextRequest) {
  try {
    const gate = await requireAdmin()
    if (!gate.ok) return gate.response
    const payload = await getPayload({ config })
    const origin = publicRequestOrigin(req.headers, req.nextUrl)
    return NextResponse.json({ ok: true, board: await instagramBoard(payload, origin) })
  } catch (error) {
    console.error('Instagram board error:', error)
    // Текст ошибки наружу не отдаём: в запросах участвуют токены
    return NextResponse.json({ error: 'Не удалось загрузить настройки выгрузки' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const gate = await requireAdmin()
    if (!gate.ok) return gate.response

    const body = (await req.json().catch(() => null)) as {
      action?: string
      settings?: InstagramSettingsInput
      account?: InstagramAccountInput
      id?: number
    } | null
    const action = String(body?.action || '')
    const payload = await getPayload({ config })
    const origin = publicRequestOrigin(req.headers, req.nextUrl)
    const board = () => instagramBoard(payload, origin)

    if (action === 'saveSettings') {
      await saveInstagramSettings(payload, body?.settings || {})
      return NextResponse.json({ ok: true, board: await board() })
    }

    if (action === 'saveAccount') {
      const result = await saveInstagramAccount(payload, body?.account || {})
      if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 })
      return NextResponse.json({ ok: true, id: result.id, board: await board() })
    }

    if (action === 'deleteAccount') {
      const id = Number(body?.id)
      if (!Number.isFinite(id) || id <= 0) return NextResponse.json({ error: 'Не выбран аккаунт' }, { status: 400 })
      await deleteInstagramAccount(payload, id)
      return NextResponse.json({ ok: true, board: await board() })
    }

    if (action === 'testAccount') {
      const id = Number(body?.id)
      if (!Number.isFinite(id) || id <= 0) return NextResponse.json({ error: 'Не выбран аккаунт' }, { status: 400 })
      const test = await testInstagramAccount(payload, id)
      return NextResponse.json({ ok: true, test })
    }

    if (action === 'testTelegram') {
      const test = await testTelegramDestination(payload)
      return NextResponse.json({ ok: true, test, board: await board() })
    }

    if (action === 'syncNow') {
      const result = await runInstagramSweep(payload)
      return NextResponse.json({ ok: true, result, board: await board() })
    }

    if (action === 'testMetaApi') {
      // Проверка сети сервера: без токенов и секретов, только доступность хостов
      const checks = await checkMetaApiReachability()
      return NextResponse.json({ ok: true, checks })
    }

    return NextResponse.json({ error: 'Неизвестное действие' }, { status: 400 })
  } catch (error) {
    console.error('Instagram action error:', error)
    // Текст ошибки наружу не отдаём: в запросах участвуют токены
    return NextResponse.json({ error: 'Не удалось выполнить действие' }, { status: 500 })
  }
}
