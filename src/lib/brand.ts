import brand from './brand.json'

/**
 * Единый источник фирменного знака N15 для всего сайта, CRM, админки Payload и
 * водяного знака на фотографиях.
 *
 * Здесь только данные, без React и без серверных модулей: файл читают и
 * клиентские компоненты (шапка, подвал, CRM), и серверная разметка фото
 * (src/lib/watermark.ts), и скрипты сборки знака (scripts/build-brand.mjs).
 * Меняя название, адрес, цвет или версию знака, правьте src/lib/brand.json —
 * остальные места подхватят значение сами.
 *
 * Сами файлы знака лежат в public/brand и собираются скриптом
 * `npm run brand:build` (scripts/build-brand.mjs) из официального изображения
 * заявки Роспатента № 2026837025 (docs/brand-source/2026837025.jpg): скрипт
 * отделяет штрихи от белого фона и окрашивает их в фирменное золото, литеры и
 * пропорции не перерисовывает. Старые рисунки в public/img не удаляются: по ним
 * разметка узнаёт и снимает прежние знаки с фотографий.
 */
export const BRAND = brand

/** Название бренда — «N15», как в заявке на товарный знак */
export const BRAND_NAME = brand.name
/** Домен без протокола — для ссылок и подписей в интерфейсе */
export const BRAND_DOMAIN = brand.domain
/** Публичный адрес сайта */
export const BRAND_SITE_URL = brand.siteUrl
/** Приглушённое сатиновое золото — акцентный цвет интерфейса */
export const BRAND_GOLD = brand.gold
/** Логотип для шапки, подвала, главной, CRM и админки */
export const BRAND_LOGO_URL = brand.logo.url
/** Размеры файла логотипа — запас под пропорцию до загрузки картинки */
export const BRAND_LOGO_WIDTH = brand.logo.width
export const BRAND_LOGO_HEIGHT = brand.logo.height
/** Водяной знак на фотографиях объектов */
export const BRAND_WATERMARK_URL = brand.watermark.url
/** Версия водяного знака — поле wm в коллекции media */
export const BRAND_WATERMARK_VERSION = brand.watermark.version
/** Геометрия и непрозрачности знака — одно место правды для сервера и скриптов */
export const BRAND_WATERMARK = brand.watermark

/** Подпись логотипа: название бренда, без декоративных элементов */
export const BRAND_ALT = BRAND_NAME
