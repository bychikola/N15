/**
 * «Instagram → Telegram» — чистые правила без Payload и сети.
 *
 * Задача: новые публикации профессионального аккаунта Instagram (снимки,
 * карусели, Reels и их описания) автоматически выгружать в Telegram-канал.
 * Работаем только с официальным API Instagram (Instagram Login или Facebook
 * Login) — никакого разбора закрытых страниц и сторонних платных сервисов.
 *
 * Здесь собрано то, что можно проверить без токенов: нормализация имени
 * аккаунта, подпись к посту, выбор способа отправки (одно фото, видео,
 * media group для карусели) и обрезка под лимиты Telegram. Сеть и запись
 * статусов — в instagram-service.ts.
 */

/**
 * Режим доступа к Instagram API:
 * - instagram — Business Login for Instagram (graph.instagram.com);
 * - facebook — Facebook Login, токен страницы (graph.facebook.com);
 * - unified — Instagram API with Unified Login, токен системного пользователя
 *   бизнес-портфолио (graph.facebook.com, /me/assigned_instagram_accounts).
 */
export type InstagramApiMode = 'instagram' | 'facebook' | 'unified'

export const INSTAGRAM_API_MODE_LABELS: Record<InstagramApiMode, string> = {
  instagram: 'Instagram Login (graph.instagram.com)',
  facebook: 'Facebook Login (graph.facebook.com)',
  unified: 'Unified Login — системный пользователь (graph.facebook.com)',
}

/** Ограничения Telegram Bot API, под которые режем подпись и альбом */
export const TELEGRAM_CAPTION_LIMIT = 1024
export const TELEGRAM_MESSAGE_LIMIT = 4096
export const TELEGRAM_ALBUM_MAX = 10
/** Сколько публикаций обрабатываем за один проход синхронизации */
export const INSTAGRAM_MEDIA_PER_RUN = 25
/** Как часто сервер проверяет новые публикации (минуты) */
export const INSTAGRAM_SYNC_INTERVAL_MINUTES = 10
/** После стольких неудачных попыток запись перестаёт повторяться автоматически */
export const INSTAGRAM_MAX_ATTEMPTS = 5

/** Публикация Instagram в объёме, который отдаёт Graph API */
export interface InstagramChildMedia {
  id?: string
  media_type?: string
  media_url?: string
  thumbnail_url?: string
}

export interface InstagramMedia {
  id?: string
  caption?: string
  media_type?: string
  media_product_type?: string
  media_url?: string
  thumbnail_url?: string
  permalink?: string
  timestamp?: string
  children?: { data?: InstagramChildMedia[] }
}

/** Что именно отправляем в Telegram */
export type TelegramMediaType = 'photo' | 'video'

export interface TelegramMediaItem {
  type: TelegramMediaType
  url: string
}

export type TelegramPlan =
  | { kind: 'album'; items: TelegramMediaItem[]; caption: string }
  | { kind: 'photo'; url: string; caption: string }
  | { kind: 'video'; url: string; caption: string }
  | { kind: 'text'; text: string }

/** «@N15.Realty», «https://instagram.com/n15.realty/» → «n15.realty» */
export function normalizeInstagramUsername(value: unknown): string {
  let name = typeof value === 'string' ? value.trim() : ''
  if (!name) return ''
  name = name.replace(/^https?:\/\/(?:www\.)?instagram\.com\//i, '')
  name = name.replace(/[?#].*$/, '').replace(/\/+$/, '')
  return name.replace(/^@+/, '').trim()
}

/** Человеческая подпись типа публикации — для отчёта и резервного текста */
export function instagramMediaLabel(media: InstagramMedia): string {
  const type = String(media.media_type || '').toUpperCase()
  const product = String(media.media_product_type || '').toUpperCase()
  if (type === 'CAROUSEL_ALBUM') return 'Карусель'
  if (product === 'REELS' || (type === 'VIDEO' && product === 'REELS')) return 'Reels'
  if (type === 'VIDEO') return 'Видео'
  if (type === 'IMAGE') return 'Публикация'
  return 'Публикация'
}

/** Обрезка подписи по границе слова, чтобы Telegram не отклонил сообщение */
export function cutTelegramCaption(text: string, limit = TELEGRAM_CAPTION_LIMIT): string {
  const value = String(text || '')
  if (limit <= 0 || value.length <= limit) return value
  const cut = value.slice(0, Math.max(0, limit - 1))
  const lastSpace = cut.search(/\s+\S*$/)
  return `${(lastSpace > limit * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`
}

/**
 * Подпись к посту: описание из Instagram как есть плюс ссылка на оригинал.
 * Если описания нет, пишем нейтральное название типа публикации — пустой
 * пост в канале выглядел бы потерянным.
 */
export function buildInstagramCaption(media: InstagramMedia): string {
  const caption = String(media.caption || '').trim()
  const link = String(media.permalink || '').trim()
  const lines: string[] = []
  if (caption) {
    lines.push(caption)
  } else {
    lines.push(`${instagramMediaLabel(media)} N15`)
  }
  if (link && !caption.includes(link)) lines.push('', link)
  return cutTelegramCaption(lines.join('\n'))
}

/** Кусочки альбома не длиннее лимита Telegram (10 медиа на сообщение) */
export function splitTelegramAlbum(items: TelegramMediaItem[]): TelegramMediaItem[][] {
  const out: TelegramMediaItem[][] = []
  for (let i = 0; i < items.length; i += TELEGRAM_ALBUM_MAX) {
    out.push(items.slice(i, i + TELEGRAM_ALBUM_MAX))
  }
  // sendMediaGroup не принимает группу из одного медиа: если последний кусок
  // остался одиночным (11-я, 21-я картинка), перекладываем в него один кадр
  // из предыдущего куска — 9+2 вместо 10+1.
  if (out.length > 1 && out[out.length - 1].length === 1) {
    const last = out[out.length - 1]
    const previous = out[out.length - 2]
    const moved = previous.pop()
    if (moved) last.unshift(moved)
  }
  return out
}

/**
 * Как отправить публикацию в Telegram.
 *
 * - карусель → media group (до 10 фото/видео в одном сообщении);
 * - видео/Reels → отдельным видео;
 * - снимок → фото;
 * - если медиа нет или ссылка недоступна — текстом со ссылкой на оригинал.
 *
 * Подпись несёт только первое медиа: так Telegram показывает её один раз,
 * а не под каждым кадром.
 */
export function planInstagramMedia(media: InstagramMedia): TelegramPlan {
  const caption = buildInstagramCaption(media)
  const type = String(media.media_type || '').toUpperCase()

  if (type === 'CAROUSEL_ALBUM') {
    const items: TelegramMediaItem[] = []
    for (const child of media.children?.data || []) {
      const url = String(child.media_url || '').trim()
      if (!url) continue
      items.push({ type: String(child.media_type || '').toUpperCase() === 'VIDEO' ? 'video' : 'photo', url })
    }
    if (items.length >= 2) return { kind: 'album', items, caption }
    if (items.length === 1) {
      return items[0].type === 'video'
        ? { kind: 'video', url: items[0].url, caption }
        : { kind: 'photo', url: items[0].url, caption }
    }
  }

  if (type === 'VIDEO') {
    const video = String(media.media_url || '').trim()
    if (video) return { kind: 'video', url: video, caption }
    const thumb = String(media.thumbnail_url || '').trim()
    if (thumb) return { kind: 'photo', url: thumb, caption }
  }

  const image = String(media.media_url || media.thumbnail_url || '').trim()
  if (image) return { kind: 'photo', url: image, caption }

  return { kind: 'text', text: cutTelegramCaption(caption || 'Новая публикация N15', TELEGRAM_MESSAGE_LIMIT) }
}

/** Восстановить публикацию из записи журнала (для повторной отправки) */
export function instagramMediaFromRecord(record: Record<string, unknown>): InstagramMedia {
  const children = Array.isArray(record.children)
    ? (record.children as InstagramChildMedia[])
    : []
  return {
    id: typeof record.mediaId === 'string' ? record.mediaId : undefined,
    caption: typeof record.caption === 'string' ? record.caption : '',
    media_type: typeof record.mediaType === 'string' ? record.mediaType : undefined,
    media_product_type: typeof record.productType === 'string' ? record.productType : undefined,
    media_url: typeof record.mediaUrl === 'string' ? record.mediaUrl : undefined,
    thumbnail_url: typeof record.thumbnailUrl === 'string' ? record.thumbnailUrl : undefined,
    permalink: typeof record.permalink === 'string' ? record.permalink : undefined,
    timestamp: typeof record.publishedAt === 'string' ? record.publishedAt : undefined,
    children: children.length ? { data: children } : undefined,
  }
}
