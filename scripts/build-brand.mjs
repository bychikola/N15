#!/usr/bin/env node
/**
 * Сборка файлов знака N15 из обозначения заявки Роспатента № 2026837025.
 *
 * Единственный эталон — официальное изображение из публикации заявки:
 * docs/brand-source/2026837025.jpg (FIPS, 836×486). На нём заглавная латинская
 * N и цифры 15 без засечек, ключей, рамок, теней и декоративных элементов.
 *
 * Скрипт не рисует литеры заново и не подбирает шрифт: он берёт официальный
 * растр, отделяет штрихи от белого фона по яркости (чем темнее пиксель, тем
 * плотнее альфа), обрезает поля и окрашивает штрихи в фирменное золото
 * #A98544. Так сохраняются точные пропорции и рисунок знака, включая разрыв
 * в верхней части «5».
 *
 * Результат:
 *   public/logo.png            — прозрачный знак в золоте, полный размер;
 *   public/brand/logo.png      — логотип интерфейса, 720 px по ширине;
 *   public/brand/watermark.png — водяной знак, 2× от исходного растра;
 *   public/brand/icon.png      — квадратный значок для вкладки браузера.
 *
 * Ширину и высоту логотипа скрипт записывает в src/lib/brand.json — по ним
 * разметка страницы держит пропорцию до загрузки картинки. Версию знака скрипт
 * не трогает: её поднимают вручную, когда меняется сам рисунок.
 *
 * Запуск: npm run brand:build
 *
 * Требуется sharp — он уже стоит в зависимостях проекта (им Payload готовит
 * размеры фото). Никаких шрифтов и системных библиотек не нужно.
 */

import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BRAND_PATH = path.join(ROOT, 'src', 'lib', 'brand.json')
const BRAND = JSON.parse(readFileSync(BRAND_PATH, 'utf8'))
/** Официальное изображение из публикации заявки — единственный эталон */
const OFFICIAL = path.join(ROOT, 'docs', 'brand-source', '2026837025.jpg')
const OUT_DIR = path.join(ROOT, 'public', 'brand')
const PUBLIC_LOGO = path.join(ROOT, 'public', 'logo.png')

/** Белый фон публикации: всё светлее — пустое поле, а не штрих */
const WHITE = 245
/** Самый тёмный штрих: ниже этого яркость не различаем, альфа полная */
const INK = 15
/** Пиксели со слабее этой альфы — шум JPEG вокруг знака, в границы не берём */
const ALPHA_MIN = 16
/**
 * Ширина логотипа для сайта. Официальный растр — 618 px по ширине; 720 px дают
 * запас для показа 36–220 px и остаются резкими на экранах с высокой плотностью.
 */
const LOGO_WIDTH = 720
/** Водяной знак — 2× от исходного растра: крупным кадрам нужен запас */
const WATERMARK_SCALE = 2
/** Квадратный значок вкладки: знак по ширине 480 px по центру */
const ICON_SIZE = 512
const ICON_MARK_WIDTH = 480

/** Фирменный цвет из единого источника: #A98544 */
function goldRgb(hex) {
  const value = /^#?([0-9a-f]{6})$/i.exec(hex)?.[1]
  if (!value) throw new Error(`brand.json: не разобрать цвет ${hex}`)
  return [
    parseInt(value.slice(0, 2), 16),
    parseInt(value.slice(2, 4), 16),
    parseInt(value.slice(4, 6), 16),
  ]
}

const GOLD = goldRgb(BRAND.gold)

/**
 * Выделить знак из официального JPEG: белый фон становится прозрачным, штрихи
 * получают альфу по яркости и фирменный цвет. Границы — по видимым пикселям
 * (альфа не ниже ALPHA_MIN), поэтому слабый шум JPEG не растягивает холст.
 */
async function extractOfficial() {
  const { data, info } = await sharp(OFFICIAL)
    .removeAlpha()
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true })

  const alphaAt = (index) => {
    const value = Math.round(255 * Math.min(1, Math.max(0, (WHITE - data[index]) / (WHITE - INK))))
    return value < ALPHA_MIN ? 0 : value
  }

  let minX = info.width
  let minY = info.height
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      if (alphaAt(y * info.width + x) === 0) continue
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }
  if (maxX < 0) throw new Error('официальное изображение пусто: штрихов не найдено')

  const width = maxX - minX + 1
  const height = maxY - minY + 1
  const rgba = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const source = (minY + y) * info.width + minX + x
      const target = (y * width + x) * 4
      rgba[target] = GOLD[0]
      rgba[target + 1] = GOLD[1]
      rgba[target + 2] = GOLD[2]
      rgba[target + 3] = alphaAt(source)
    }
  }

  return { data: rgba, width, height }
}

/** Сохранить raw RGBA как PNG */
async function writePng(mark, file) {
  await sharp(mark.data, { raw: { width: mark.width, height: mark.height, channels: 4 } })
    .png({ compressionLevel: 9 })
    .toFile(file)
}

const mark = await extractOfficial()

// Полный прозрачный знак — исходник для остальных файлов и публичный /logo.png
await writePng(mark, PUBLIC_LOGO)

// Логотип интерфейса: ширина 720 px, пропорции официального знака
const logo = await sharp(mark.data, { raw: { width: mark.width, height: mark.height, channels: 4 } })
  .resize({ width: LOGO_WIDTH, kernel: 'lanczos3' })
  .png({ compressionLevel: 9 })
  .toBuffer({ resolveWithObject: true })
await sharp(logo.data).toFile(path.join(OUT_DIR, 'logo.png'))

// Водяной знак: 2× от официального растра, чтобы sharp не растягивал его на
// крупных фотографиях (ширина знака — 24% короткой стороны кадра)
const watermarkWidth = mark.width * WATERMARK_SCALE
const watermark = await sharp(mark.data, { raw: { width: mark.width, height: mark.height, channels: 4 } })
  .resize({ width: watermarkWidth, kernel: 'lanczos3' })
  .png({ compressionLevel: 9 })
  .toBuffer({ resolveWithObject: true })
await sharp(watermark.data).toFile(path.join(OUT_DIR, 'watermark.png'))

// Значок вкладки: квадрат с прозрачным полем, знак по центру
const iconMarkWidth = Math.min(ICON_MARK_WIDTH, ICON_SIZE)
const iconMark = await sharp(mark.data, { raw: { width: mark.width, height: mark.height, channels: 4 } })
  .resize({ width: iconMarkWidth, kernel: 'lanczos3' })
  .png()
  .toBuffer({ resolveWithObject: true })
await sharp({
  create: { width: ICON_SIZE, height: ICON_SIZE, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
})
  .composite([
    {
      input: iconMark.data,
      left: Math.round((ICON_SIZE - iconMark.info.width) / 2),
      top: Math.round((ICON_SIZE - iconMark.info.height) / 2),
    },
  ])
  .png({ compressionLevel: 9 })
  .toFile(path.join(OUT_DIR, 'icon.png'))

// Пропорции — в единый источник: по ним шапка, подвал, CRM и админка держат размер
BRAND.logo.width = logo.info.width
BRAND.logo.height = logo.info.height
writeFileSync(BRAND_PATH, `${JSON.stringify(BRAND, null, 2)}\n`)

console.log(
  `build-brand: public/logo.png — ${mark.width}×${mark.height}; ` +
    `public/brand/logo.png — ${logo.info.width}×${logo.info.height}; ` +
    `watermark.png — ${watermark.info.width}×${watermark.info.height}; ` +
    `icon.png — ${ICON_SIZE}×${ICON_SIZE}; ` +
    `источник — заявка № 2026837025, версия знака ${BRAND.watermark.version}`,
)
