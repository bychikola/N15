#!/usr/bin/env node
/**
 * Сборка фирменных файлов N15 из единого источника src/lib/brand.json:
 *
 *   public/brand/logo.png       — логотип N15 для шапки, подвала, главной,
 *                                 CRM и админки Payload;
 *   public/brand/watermark.png  — водяной знак N15 с адресом n15-realty.ru
 *                                 для фотографий объектов.
 *
 * Рисунок один и тот же: латинские литеры N15 шрифтом New Standard, приглушённое
 * сатиновое золото #A98544, прозрачный фон, без ключика, рамки и прочих
 * декоративных элементов. Под знаком на фото — адрес сайта.
 *
 * Запуск: npm run brand:build
 *
 * Старый рисунок public/img/watermark.png (кириллица «Н15» с ключиком и рамкой)
 * не перезаписывается: скрипт сохраняет его копию public/img/watermark-v3.png,
 * если копии ещё нет. По прежним рисункам разметка узнаёт и снимает старые
 * знаки с фотографий (см. src/lib/watermark.ts).
 *
 * Требуется sharp — он уже стоит в зависимостях проекта (им Payload готовит
 * размеры фото). Шрифт берётся из public/fonts, системные шрифты не нужны.
 */

import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BRAND = JSON.parse(readFileSync(path.join(ROOT, 'src', 'lib', 'brand.json'), 'utf8'))
const FONT_DIR = path.join(ROOT, 'public', 'fonts')
const OUT_DIR = path.join(ROOT, 'public', 'brand')

const GOLD = BRAND.gold
const NAME = BRAND.name
const DOMAIN = BRAND.domain

/** Fontconfig с одним каталогом шрифтов проекта: без системных зависимостей */
function configureFonts() {
  const dir = mkdtempSync(path.join(tmpdir(), 'n15-fonts-'))
  const conf = path.join(dir, 'fonts.conf')
  writeFileSync(
    conf,
    `<?xml version="1.0"?>\n<!DOCTYPE fontconfig SYSTEM "fonts.dtd">\n` +
      `<fontconfig><dir>${FONT_DIR}</dir><cachedir>${path.join(dir, 'cache')}</cachedir></fontconfig>`,
  )
  process.env.FONTCONFIG_FILE = conf
}

/**
 * Отрисовать текст в прозрачный PNG, обрезать поля и добавить одинаковый отступ.
 * Холст заведомо больше текста: после trim размеры файла определяет сам рисунок,
 * поэтому логотип и знак не зависят от кегля и метрик шрифта.
 */
async function renderText({ width, height, fontSize, lines, letterSpacing, padding }) {
  const body = lines
    .map(
      (line) =>
        `<text x="${width / 2}" y="${line.y}" text-anchor="middle" ` +
        `font-family="NewStandard" font-size="${line.size ?? fontSize}" ` +
        `letter-spacing="${line.spacing ?? letterSpacing}" fill="${GOLD}">${line.text}</text>`,
    )
    .join('\n')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${body}</svg>`

  const trimmed = await sharp(Buffer.from(svg))
    .trim({ threshold: 10 })
    .png()
    .toBuffer({ resolveWithObject: true })

  return sharp({
    create: {
      width: trimmed.info.width + padding * 2,
      height: trimmed.info.height + padding * 2,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([{ input: trimmed.data, left: padding, top: padding }])
    .png({ compressionLevel: 9 })
    .toBuffer()
}

async function buildLogo() {
  return renderText({
    width: 2400,
    height: 1200,
    fontSize: 760,
    letterSpacing: 18,
    padding: 28,
    lines: [{ text: NAME, y: 980 }],
  })
}

async function buildWatermark() {
  return renderText({
    width: 2400,
    height: 1500,
    fontSize: 760,
    letterSpacing: 18,
    padding: 32,
    lines: [
      { text: NAME, y: 920 },
      // Подпись заметно мельче литер: на плитке каталога адрес читается, но
      // не спорит с монограммой
      { text: DOMAIN, y: 1210, size: 190, spacing: 10 },
    ],
  })
}

configureFonts()
mkdirSync(OUT_DIR, { recursive: true })

// Прежний знак — в архив, если копии ещё нет: по нему снимаются старые знаки
const oldMark = path.join(ROOT, 'public', 'img', 'watermark.png')
const oldMarkArchive = path.join(ROOT, 'public', 'img', 'watermark-v3.png')
if (existsSync(oldMark) && !existsSync(oldMarkArchive)) {
  copyFileSync(oldMark, oldMarkArchive)
  console.log('build-brand: прежний знак сохранён как public/img/watermark-v3.png')
}

const [logo, watermark] = await Promise.all([buildLogo(), buildWatermark()])
await Promise.all([
  sharp(logo).toFile(path.join(OUT_DIR, 'logo.png')),
  sharp(watermark).toFile(path.join(OUT_DIR, 'watermark.png')),
])

for (const name of ['logo.png', 'watermark.png']) {
  const file = path.join(OUT_DIR, name)
  const meta = await sharp(file).metadata()
  console.log(`build-brand: public/brand/${name} — ${meta.width}×${meta.height}, ${GOLD}`)
}
