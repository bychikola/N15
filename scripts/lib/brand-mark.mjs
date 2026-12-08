/**
 * Наложение фирменного знака N15 на кадр — тот же рисунок и те же числа, что
 * у серверной разметки (src/lib/watermark.ts). Нужен скриптам, которые не
 * могут импортировать TypeScript: сборке образцов для согласования и проверке
 * знака.
 *
 * Все параметры берутся из src/lib/brand.json, файл знака — из public/brand.
 * Если меняется рисунок или пропорции, правьте brand.json и пересоберите знак
 * командой `npm run brand:build`; этот модуль подхватит значения сам.
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const BRAND = JSON.parse(readFileSync(path.join(ROOT, 'src', 'lib', 'brand.json'), 'utf8'))
export const MARK = readFileSync(path.join(ROOT, 'public', ...BRAND.watermark.url.split('/').filter(Boolean)))

const W = BRAND.watermark

/** Слой знака в raw RGBA с нужной непрозрачностью, цветом и размытием */
async function markLayer(mark, width, opacity, options = {}) {
  const { data, info } = await sharp(mark)
    .resize({ width, kernel: 'lanczos3' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })

  const alpha = options.blur
    ? await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } })
      .extractChannel('alpha')
      .blur(options.blur)
      .raw()
      .toBuffer()
    : null

  const out = Buffer.alloc(info.width * info.height * 4)
  const [r, g, b] = options.color ?? []
  for (let i = 0; i < info.width * info.height; i++) {
    const source = alpha ? alpha[i] : data[i * 4 + 3]
    out[i * 4] = r ?? data[i * 4]
    out[i * 4 + 1] = g ?? data[i * 4 + 1]
    out[i * 4 + 2] = b ?? data[i * 4 + 2]
    out[i * 4 + 3] = Math.round(source * opacity)
  }
  return { data: out, width: info.width, height: info.height }
}

/** Тёмный кант по контуру: считается из альфы, как в src/lib/watermark.ts */
async function outlineLayer(mark, width, opacity, blur) {
  const base = await markLayer(mark, width, 1)
  const alpha = await sharp(base.data, {
    raw: { width: base.width, height: base.height, channels: 4 },
  })
    .extractChannel('alpha')
    .blur(blur)
    .raw()
    .toBuffer()
  const out = Buffer.alloc(base.data.length)
  for (let i = 0; i < base.width * base.height; i++) {
    const a = base.data[i * 4 + 3] / 255
    const ring = Math.min(1, (alpha[i] / 255) * 2.5) * (1 - a)
    out[i * 4 + 3] = Math.round(ring * opacity * 255)
  }
  return { data: out, width: base.width, height: base.height }
}

/**
 * Наложить знак по центру кадра. Возвращает JPEG 92 в 4:4:4 — как серверная
 * разметка пережимает JPEG; для образцов этого достаточно.
 */
export async function applyBrandMark(input, { quality = 92 } = {}) {
  const meta = await sharp(input).metadata()
  const swapped = (meta.orientation ?? 1) >= 5
  const width = swapped ? meta.height : meta.width
  const height = swapped ? meta.width : meta.height
  const short = Math.min(width, height)
  const markWidth = Math.max(W.minWidth, Math.round(short * W.widthRatio))

  const [layer, shadow, outline] = await Promise.all([
    markLayer(MARK, markWidth, W.opacity),
    markLayer(MARK, markWidth, W.shadowOpacity, {
      color: [0, 0, 0],
      blur: Math.max(4, Math.round(markWidth * W.shadowBlurRatio)),
    }),
    outlineLayer(MARK, markWidth, W.outlineOpacity, Math.max(1, Math.round(markWidth * W.outlineWidthRatio))),
  ])

  const left = Math.max(0, Math.round((width - layer.width) / 2))
  const top = Math.max(0, Math.round((height - layer.height) / 2))
  const raw = (l) => ({ input: l.data, raw: { width: l.width, height: l.height, channels: 4 } })

  return sharp(input)
    .rotate()
    .composite([
      { ...raw(shadow), left, top },
      { ...raw(outline), left, top },
      { ...raw(layer), left, top },
    ])
    .jpeg({ quality, chromaSubsampling: '4:4:4' })
    .toBuffer()
}
