/**
 * Наложение фирменного знака N15 на кадр — тот же рисунок и те же числа, что
 * у серверной разметки (src/lib/watermark.ts). Нужен скриптам, которые не
 * могут импортировать TypeScript: сборке образцов и проверке знака.
 *
 * Эталон — обозначение из заявки Роспатента № 2026837025. Файл знака собирает
 * `npm run brand:build` из официального изображения заявки; здесь он только
 * масштабируется и ложится по центру. Ни тени, ни канта, ни рамки: заявка
 * требует чистые золотые штрихи с умеренной прозрачностью.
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

/**
 * Наложить знак по центру кадра. Возвращает JPEG 92 в 4:4:4 — как серверная
 * разметка пережимает JPEG; для образцов этого достаточно. Слоёв только один:
 * золотые штрихи, без тени и канта (требование заявки).
 */
export async function applyBrandMark(input, { quality = 92 } = {}) {
  const meta = await sharp(input).metadata()
  const swapped = (meta.orientation ?? 1) >= 5
  const width = swapped ? meta.height : meta.width
  const height = swapped ? meta.width : meta.height
  const short = Math.min(width, height)
  const markWidth = Math.max(W.minWidth, Math.round(short * W.widthRatio))

  const layer = await markLayer(MARK, markWidth, W.opacity)
  const left = Math.max(0, Math.round((width - layer.width) / 2))
  const top = Math.max(0, Math.round((height - layer.height) / 2))

  return sharp(input)
    .rotate()
    .composite([{ input: layer.data, raw: { width: layer.width, height: layer.height, channels: 4 }, left, top }])
    .jpeg({ quality, chromaSubsampling: '4:4:4' })
    .toBuffer()
}
