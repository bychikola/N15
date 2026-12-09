#!/usr/bin/env node
/**
 * Сборка файлов знака N15 из утверждённого обозначения.
 *
 * Утверждённый файл — public/logo.png: тот самый рисунок, что дизайнер передал
 * как new-logo.png (исходник — new-logo-восстановлено.psd) и что стоял на сайте
 * до замены. Скрипт ничего не рисует и не перекрашивает: он только обрезает
 * прозрачные поля вокруг знака и складывает два одинаковых файла:
 *
 *   public/brand/logo.png       — шапка, подвал, главная, CRM и админка Payload;
 *   public/brand/watermark.png  — водяной знак на фотографиях объектов.
 *
 * Подпись n15-realty.ru под литерами больше не добавляется: утверждённое
 * обозначение состоит только из литер, и любая приписка была бы его правкой.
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
const OFFICIAL = path.join(ROOT, 'public', 'logo.png')
const OUT_DIR = path.join(ROOT, 'public', 'brand')

/** Прозрачный отступ вокруг знака: чтобы мягкое свечение не обрезалось */
const PADDING = 8
/** Пиксели с такой альфой уже считаем рисунком, а не пустым полем */
const ALPHA_MIN = 8
/**
 * Ширина логотипа для сайта. Полный рисунок 1425 px в шапке не нужен: при
 * показе 36–176 px это лишние сотни килобайт на каждой странице. 720 px —
 * двойной запас для самого крупного места (вход в CRM, 176 px).
 */
const LOGO_WIDTH = 720

/**
 * Обрезать прозрачные поля утверждённого файла. Рисунок не масштабируется и не
 * перекрашивается — меняются только границы холста.
 */
async function trimOfficial() {
  const { data, info } = await sharp(OFFICIAL).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  let minX = info.width
  let minY = info.height
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      if (data[(y * info.width + x) * 4 + 3] <= ALPHA_MIN) continue
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }
  if (maxX < 0) throw new Error('public/logo.png пуст: в утверждённом файле нет непрозрачных пикселей')

  const left = Math.max(0, minX - PADDING)
  const top = Math.max(0, minY - PADDING)
  const right = Math.min(info.width - 1, maxX + PADDING)
  const bottom = Math.min(info.height - 1, maxY + PADDING)
  return sharp(OFFICIAL)
    .extract({ left, top, width: right - left + 1, height: bottom - top + 1 })
    .png({ compressionLevel: 9 })
    .toBuffer({ resolveWithObject: true })
}

const trimmed = await trimOfficial()
const logo = await sharp(trimmed.data)
  .resize({ width: Math.min(LOGO_WIDTH, trimmed.info.width), kernel: 'lanczos3' })
  .png({ compressionLevel: 9 })
  .toBuffer({ resolveWithObject: true })
await sharp(logo.data).toFile(path.join(OUT_DIR, 'logo.png'))
await sharp(trimmed.data).toFile(path.join(OUT_DIR, 'watermark.png'))

// Пропорции — в единый источник: по ним шапка, подвал и CRM держат размер
BRAND.logo.width = logo.info.width
BRAND.logo.height = logo.info.height
writeFileSync(BRAND_PATH, `${JSON.stringify(BRAND, null, 2)}\n`)

console.log(
  `build-brand: public/brand/logo.png — ${logo.info.width}×${logo.info.height}, ` +
    `watermark.png — ${trimmed.info.width}×${trimmed.info.height}; ` +
    `источник — утверждённый public/logo.png, версия знака ${BRAND.watermark.version}`,
)
