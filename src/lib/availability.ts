/**
 * «Мониторинг доступности N15» — общие правила без Payload и сети.
 *
 * Проверяем то, что видит посетитель: главную, каталог, карточку объекта,
 * публичный API и SSL-сертификат домена. Задачи и запись журнала — в
 * availability-service.ts, таймер — в src/instrumentation.ts.
 *
 * Файл без импортов (как listing-check.ts и news.ts): его правила можно
 * проверить обычным node, не поднимая приложение.
 */

/** Как часто проверяем доступность (требование проекта — каждые 5 минут) */
export const AVAILABILITY_INTERVAL_MINUTES = 5

/** Сколько ждём ответа одной проверки, мс */
export const AVAILABILITY_TIMEOUT_MS = 15_000

/** За сколько дней до конца срока SSL начинаем считать это ошибкой */
export const AVAILABILITY_SSL_WARN_DAYS = 14

/** Что проверяем. Значения хранятся в журнале — не переименовывать без миграции. */
export type AvailabilityTarget = 'home' | 'catalog' | 'object' | 'api' | 'ssl'

export const AVAILABILITY_TARGETS: { value: AvailabilityTarget; label: string; hint: string }[] = [
  { value: 'home', label: 'Главная', hint: 'GET / — публичная главная страница' },
  { value: 'catalog', label: 'Каталог', hint: 'GET /catalog — список объектов' },
  { value: 'object', label: 'Карточка объекта', hint: 'GET /catalog/<slug> последнего опубликованного объекта' },
  { value: 'api', label: 'API', hint: 'GET /api/search?q=… — публичный поиск (ходит в базу)' },
  { value: 'ssl', label: 'SSL-сертификат', hint: 'TLS-соединение с доменом: срок действия и цепочка' },
]

export const availabilityTargetLabel = (target: string): string =>
  AVAILABILITY_TARGETS.find((t) => t.value === target)?.label || target

/** Итог одной проверки. skipped — проверять нечего (например, нет объектов). */
export interface AvailabilityCheck {
  target: AvailabilityTarget
  url: string
  outcome: 'ok' | 'error' | 'skipped'
  /** HTTP-код ответа (для страниц и API) */
  statusCode?: number
  /** Текст ошибки для журнала и Telegram (без токенов и персональных данных) */
  error?: string
  /** Сколько заняла проверка, мс */
  latencyMs: number
  /** ISO-время проверки */
  checkedAt: string
  /** Для SSL: сколько дней осталось до конца срока действия */
  sslDaysLeft?: number
}

/** «21 мин 5 с» — для уведомлений и отчёта; в журнале храним секунды */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(Number(seconds) || 0))
  if (total < 60) return `${total} с`
  const minutes = Math.floor(total / 60)
  const rest = total % 60
  if (minutes < 60) return rest ? `${minutes} мин ${rest} с` : `${minutes} мин`
  const hours = Math.floor(minutes / 60)
  const restMinutes = minutes % 60
  return restMinutes ? `${hours} ч ${restMinutes} мин` : `${hours} ч`
}

/** Короткая строка результата для отчёта в настройках: «главная: OK (200, 120 мс)» */
export function availabilitySummary(check: AvailabilityCheck): string {
  const label = availabilityTargetLabel(check.target)
  if (check.outcome === 'skipped') return `${label}: пропущено${check.error ? ` — ${check.error}` : ''}`
  if (check.outcome === 'error') return `${label}: ОШИБКА — ${check.error || 'неизвестная ошибка'}`
  const status = check.statusCode ? `HTTP ${check.statusCode}, ` : ''
  const ssl = check.sslDaysLeft !== undefined ? `, сертификат ${Math.floor(check.sslDaysLeft)} дн.` : ''
  return `${label}: OK (${status}${check.latencyMs} мс${ssl})`
}
