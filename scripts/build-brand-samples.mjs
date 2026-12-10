#!/usr/bin/env node
/**
 * Образцы утверждённого водяного знака N15 на трёх чистых кадрах.
 *
 * Берём три кадра без прежних знаков и накладываем тот же знак, что серверная
 * разметка (см. scripts/lib/brand-mark.mjs): тёмный вечерний, светлый интерьер
 * и дневная архитектура — чтобы показать читаемость на светлом, тёмном и
 * золотистом фоне в отчёте о замене.
 *
 * Результат — docs/brand-samples: три файла и общий лист 00-overview.jpg.
 * Боевые фотографии не трогаются: их размечает серверная очередь.
 *
 * Запуск: node scripts/build-brand-samples.mjs
 */

import { mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { applyBrandMark, BRAND } from './lib/brand-mark.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = path.join(ROOT, 'docs', 'brand-samples')

const SAMPLES = [
  {
    src: path.join(ROOT, 'public', 'img', 'hero.png'),
    out: '01-dark-golden-hero.jpg',
    note: 'тёмный вечерний кадр, золотистый свет',
  },
  {
    src: path.join(ROOT, 'public', 'img', 'apartment.png'),
    out: '02-light-interior.jpg',
    note: 'светлый интерьер, много белого',
  },
  {
    src: path.join(ROOT, 'public', 'img', 'villa.png'),
    out: '03-daylight-villa.jpg',
    note: 'дневная архитектура, светлое небо и камень',
  },
]

mkdirSync(OUT, { recursive: true })

const made = []
for (const sample of SAMPLES) {
  const marked = await applyBrandMark(await sharp(sample.src).toBuffer())
  const file = path.join(OUT, sample.out)
  await sharp(marked).toFile(file)
  const meta = await sharp(file).metadata()
  made.push({ ...sample, file, width: meta.width, height: meta.height })
  console.log(`build-brand-samples: ${sample.out} — ${meta.width}×${meta.height} (${sample.note})`)
}

// Общий лист: три кадра в ряд, по центру каждого — знак. Нужен для быстрого
// взгляда целиком; отдельные файлы показывают знак в полном размере.
const CELL = { width: 520, height: 340 }
const GAP = 12
const PAD = 16
const sheetWidth = PAD * 2 + CELL.width * SAMPLES.length + GAP * (SAMPLES.length - 1)
const sheetHeight = PAD * 2 + CELL.height
const cells = await Promise.all(
  made.map(async (item, index) => ({
    input: await sharp(item.file)
      .resize({ width: CELL.width, height: CELL.height, fit: 'cover', position: 'centre' })
      .toBuffer(),
    left: PAD + index * (CELL.width + GAP),
    top: PAD,
  })),
)
await sharp({
  create: {
    width: sheetWidth,
    height: sheetHeight,
    channels: 3,
    background: { r: 246, g: 242, b: 233 },
  },
})
  .composite(cells)
  .jpeg({ quality: 90, chromaSubsampling: '4:4:4' })
  .toFile(path.join(OUT, '00-overview.jpg'))

console.log(`build-brand-samples: 00-overview.jpg — ${sheetWidth}×${sheetHeight}`)

// Знак в цветах интерфейса: слева — на глубоком зелёном с осветлением, как
// фильтр шапки и подвала; справа — на тёплом светлом фоне страницы. Показывает
// не наложение на фото, а сам файл public/brand/logo.png в двух темах.
const UI = { width: 900, height: 360, logoWidth: 300, green: '#1E4032', light: '#F6F2E9' }
const logoFile = path.join(ROOT, 'public', ...BRAND.logo.url.split('/').filter(Boolean))
const uiLogo = await sharp(readFileSync(logoFile)).resize({ width: UI.logoWidth }).toBuffer()
const uiMeta = await sharp(uiLogo).metadata()
const uiLight = await sharp(uiLogo).linear(1.32, 0).toBuffer()
const uiTop = Math.round((UI.height - uiMeta.height) / 2)
const uiBackdrop = Buffer.from(
  `<svg width="${UI.width}" height="${UI.height}" xmlns="http://www.w3.org/2000/svg">` +
    `<rect width="${UI.width / 2}" height="${UI.height}" fill="${UI.green}"/>` +
    `<rect x="${UI.width / 2}" width="${UI.width / 2}" height="${UI.height}" fill="${UI.light}"/>` +
    '</svg>',
)
await sharp(uiBackdrop)
  .composite([
    { input: uiLight, left: Math.round((UI.width / 2 - uiMeta.width) / 2), top: uiTop },
    { input: uiLogo, left: Math.round(UI.width / 2 + (UI.width / 2 - uiMeta.width) / 2), top: uiTop },
  ])
  .jpeg({ quality: 92, chromaSubsampling: '4:4:4' })
  .toFile(path.join(OUT, '04-logo-ui.jpg'))
console.log(`build-brand-samples: 04-logo-ui.jpg — ${UI.width}×${UI.height}`)
console.log(
  `build-brand-samples: знак ${BRAND.name} (версия ${BRAND.watermark.version}) из заявки Роспатента № 2026837025`,
)
