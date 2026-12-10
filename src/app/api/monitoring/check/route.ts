import { NextResponse } from 'next/server'
import { getPayload } from 'payload'
import config from '@payload-config'
import { getCrmUser } from '@/app/crm/auth'
import { runAvailabilityCheck } from '@/lib/availability-service'

/**
 * Ручной проход мониторинга доступности (кнопка/запрос администратора).
 *
 * Тот же код, что запускается таймером каждые 5 минут (см.
 * src/instrumentation.ts): главная, каталог, карточка объекта, API и SSL.
 * Нужен, чтобы проверить работу задачи сразу, не дожидаясь таймера, и чтобы
 * прогнать проверку в разработке, где фон не запускается.
 *
 * Доступ: только администратор. force — проверить даже при выключенном
 * мониторинге (например, после ручной правки настроек).
 */
export async function POST() {
  try {
    const user = await getCrmUser()
    if (!user || user.role !== 'admin') {
      return NextResponse.json({ error: 'Доступ только для администратора' }, { status: 403 })
    }

    const payload = await getPayload({ config })
    const result = await runAvailabilityCheck(payload, { force: true })
    return NextResponse.json({ ok: true, ...result })
  } catch (error) {
    console.error('Availability check error:', error)
    return NextResponse.json({ error: 'Не удалось выполнить проверку доступности' }, { status: 500 })
  }
}
