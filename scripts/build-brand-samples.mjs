#!/usr/bin/env node
/**
 * Образцы нового водяного знака N15 для согласования — до массовой замены на
 * уже загруженных фотографиях.
 *
 * Берём три чистых кадра без прежних знаков и накладываем тот же знак, что
 * серверная разметка (см. scripts/lib/brand-mark.mjs): тёмный вечерний,
 * светлый интерьер и дневная архитектура — чтобы проверить читаемость на
 * светлом, тёмном и золотистом фоне.
 *
 * Результат — docs/brand-samples: три файла и общий лист 00-overview.jpg.
 * Это только образцы для показа: боевые фотографии не трогаются, массовая
 * разметка запускается после согласования (см. docs/brand-audit.md).
 *
 * Запуск: node scripts/build-brand-samples.mjs
 */

import { mkdirSync } from 'node:fs'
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
console.log(`build-brand-samples: знак ${BRAND.name}, ${BRAND.domain}, ${BRAND.gold}; ждёт согласования`)
