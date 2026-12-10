/**
 * Серверный таймер автоматической проверки площадок (модуль «Где размещён
 * объект»). Запускается один раз при старте Node-сервера (next start) и
 * каждый SWEEP_INTERVAL_MINUTES прогоняет объекты с наступившим сроком
 * проверки (runPlacementsSweep — идемпотентен и ограничен по числу объектов
 * за проход).
 *
 * Файл импортирует только серверные маршруты — в клиентский бандл не попадает.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  // В dev-режиме проверки запускает открытая страница CRM (см. CrmObjects);
  // фоновый таймер — только в production-сервере, чтобы не мешать разработке
  if (process.env.NODE_ENV !== 'production') return

  const { SWEEP_INTERVAL_MINUTES } = await import('@/lib/listing-check')
  const intervalMs = SWEEP_INTERVAL_MINUTES * 60_000

  const run = async () => {
    try {
      const { getPayload } = await import('payload')
      const config = (await import('@payload-config')).default
      const { runPlacementsSweep } = await import('@/lib/placements-service')
      const payload = await getPayload({ config })
      const { checked } = await runPlacementsSweep(payload, 10)
      if (checked > 0) {
        console.log(`[placements] фоновая проверка: обработано объектов — ${checked}`)
      }
    } catch (e) {
      console.error('[placements] фоновая проверка не удалась:', e)
    }
  }

  // Первый проход — вскоре после старта (сервер мог быть перезапущен давно)
  setTimeout(() => void run(), 60_000)
  setInterval(() => void run(), intervalMs)

  // --- «Новости на проверку» (см. src/lib/news.ts) ---------------------------
  // Тот же принцип: таймер читает открытые RSS-каналы официальных источников
  // и складывает новости в очередь CRM. Публикации здесь нет — в блог новость
  // попадает только после подтверждения сотрудника.
  const { NEWS_CHECK_INTERVAL_MINUTES } = await import('@/lib/news')
  const newsRun = async () => {
    try {
      const { getPayload } = await import('payload')
      const config = (await import('@payload-config')).default
      const { runNewsSweep } = await import('@/lib/news-service')
      const payload = await getPayload({ config })
      const result = await runNewsSweep(payload)
      if (result.ok && !result.disabled && !result.busy) {
        console.log(
          `[news] проверка источников: добавлено ${result.added}, пропущено ${result.skipped}, удалено ${result.removed + result.duplicates}`,
        )
      }
    } catch (e) {
      console.error('[news] проверка источников не удалась:', e)
    }
  }

  // Первый проход — через минуту после старта, дальше по расписанию
  setTimeout(() => void newsRun(), 90_000)
  setInterval(() => void newsRun(), NEWS_CHECK_INTERVAL_MINUTES * 60_000)

  // --- «Доска объявлений»: срок размещения (см. src/lib/board.ts) -------------
  // Напоминаем автору, что объявление скоро снимется (за три дня), и снимаем
  // просроченные: статус «Срок истёк» и письмо. Проход идемпотентен — отметка
  // о напоминании лежит в журнале объявления, поэтому повторный запуск
  // (в том числе вручную кнопкой в CRM) лишних писем не отправит.
  // В разработке таймер не работает — там проход запускают маршрутом
  // /api/board/expire-sweep из раздела CRM «Доска».
  const boardRun = async () => {
    try {
      const { getPayload } = await import('payload')
      const config = (await import('@payload-config')).default
      const { runBoardExpirySweep } = await import('@/lib/board-service')
      const payload = await getPayload({ config })
      const result = await runBoardExpirySweep(payload)
      if (result.expired > 0 || result.reminded > 0) {
        console.log(`[board] сроки: снято — ${result.expired}, напоминаний — ${result.reminded}`)
      }
    } catch (e) {
      console.error('[board] проверка сроков не удалась:', e)
    }
  }

  setTimeout(() => void boardRun(), 120_000)
  setInterval(() => void boardRun(), 60 * 60_000)

  // --- «Instagram → Telegram» (см. src/lib/instagram-service.ts) --------------
  // Новые публикации включённых аккаунтов Instagram уходят в Telegram-канал.
  // Проход идемпотентен по mediaId и пропускает историю при первом запуске
  // (если в карточке аккаунта не включена выгрузка последних N). Выключатель
  // и канал — в настройках «Instagram → Telegram»; аккаунты-источники —
  // в коллекции instagram-accounts. В разработке таймер не работает: там
  // проход запускают кнопкой «Синхронизировать сейчас» в CRM.
  const { INSTAGRAM_SYNC_INTERVAL_MINUTES } = await import('@/lib/instagram')
  const instagramRun = async () => {
    try {
      const { getPayload } = await import('payload')
      const config = (await import('@payload-config')).default
      const { runInstagramSweep } = await import('@/lib/instagram-service')
      const payload = await getPayload({ config })
      const result = await runInstagramSweep(payload)
      if (result.ok && !result.busy && !result.disabled) {
        console.log(
          `[instagram] выгрузка в Telegram: отправлено ${result.sent}, пропущено ${result.skipped}, ошибок ${result.errors}`,
        )
      } else if (!result.ok && !result.busy && !result.disabled) {
        console.error('[instagram] выгрузка завершилась с ошибками:', result.error || result.report.join('; '))
      }
    } catch (e) {
      console.error('[instagram] выгрузка не удалась:', e)
    }
  }

  // Первый проход — через 2,5 минуты после старта, чтобы не конкурировать с
  // проверками площадок и новостей; дальше — по расписанию.
  setTimeout(() => void instagramRun(), 150_000)
  setInterval(() => void instagramRun(), INSTAGRAM_SYNC_INTERVAL_MINUTES * 60_000)

  // --- «Мониторинг доступности» (см. src/lib/availability-service.ts) --------
  // Каждые 5 минут проверяем публичные главную, каталог, карточку объекта,
  // API и SSL-сертификат. Первая ошибка открывает сбой в журнале, вторая
  // подряд отправляет уведомление администратору в Telegram; успешная
  // проверка закрывает сбой и записывает время восстановления.
  const { AVAILABILITY_INTERVAL_MINUTES } = await import('@/lib/availability')
  const availabilityRun = async () => {
    try {
      const { getPayload } = await import('payload')
      const config = (await import('@payload-config')).default
      const { runAvailabilityCheck } = await import('@/lib/availability-service')
      const payload = await getPayload({ config })
      const result = await runAvailabilityCheck(payload)
      if (result.disabled) return
      if (result.failures > 0) {
        console.error(
          `[availability] сбоев — ${result.failures}, открыто — ${result.opened}, уведомлений — ${result.notified}: ${result.lines.join('; ')}`,
        )
      }
    } catch (e) {
      console.error('[availability] проверка не удалась:', e)
    }
  }

  // Первый проход — вскоре после старта; дальше строго каждые 5 минут
  setTimeout(() => void availabilityRun(), 45_000)
  setInterval(() => void availabilityRun(), AVAILABILITY_INTERVAL_MINUTES * 60_000)
}
