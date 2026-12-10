/**
 * Уведомление о новой заявке с сайта — ответственному агенту и общему ящику.
 *
 * Заявки публичных форм сохраняет REST Payload (POST /api/applications), поэтому
 * уведомление живёт в afterChange коллекции applications, а не в отдельном
 * маршруте: запрос в обход формы получает то же поведение, что и обычная
 * отправка. Вызывается только для заявок с источником сайта (source = site,
 * «Ипотека», «Рассрочка») и только при создании.
 *
 * Кому уходит письмо:
 *   — ответственному агенту заявки (он назначается из карточки объекта или
 *     при переводе заявки из «Неразобранного»), если у агента есть почта;
 *   — иначе — общему ящику агентства из настроек «Почта»: заявку ещё никто
 *     не забрал, и её нужно увидеть дежурному.
 *
 * Почему почта, а не Telegram: у агента в карточке есть почта, а chat_id для
 * бота — нет; Bot API не пишет пользователю по @username. SMTP уже настроен
 * для писем доски и договоров (глобал mail-settings).
 *
 * Недоставленное уведомление не теряется: запись попадает в журнал
 * «Недоставленные заявки» (коллекция application-deliveries), администратор
 * видит её в админке и связывается с клиентом вручную. Сама заявка при этом
 * уже сохранена в CRM — уведомление вспомогательное и никогда не роняет
 * создание заявки.
 */
import nodemailer from 'nodemailer'
import type { Payload } from 'payload'

/** Подписи типов заявок для письма (те же значения, что в коллекции applications) */
const TYPE_LABELS: Record<string, string> = {
  viewing: 'Просмотр',
  callback: 'Обратный звонок',
  mortgage: 'Ипотека',
  consultation: 'Консультация',
  valuation: 'Оценка объекта',
  sale: 'Продажа объекта',
  selection: 'Подбор недвижимости',
  search: 'Заявка на поиск',
  installment: 'Рассрочка',
}

export const applicationTypeLabel = (value?: string | null): string =>
  TYPE_LABELS[String(value || '')] || 'Заявка'

interface AgentRef {
  id?: number
  name?: string
  email?: string | null
}

interface ObjectRef {
  id?: number
  title?: string
}

interface ApplicationDoc {
  id: number
  type?: string | null
  status?: string | null
  clientName?: string | null
  clientPhone?: string | null
  clientEmail?: string | null
  message?: string | null
  source?: string | null
  createdAt?: string | null
  consent?: boolean | null
  consentCallback?: boolean | null
  marketingConsent?: boolean | null
  consentAt?: string | null
  legalVersion?: string | null
  agent?: number | AgentRef | null
  object?: number | ObjectRef | null
}

interface MailSettings {
  enabled?: boolean
  username?: string
  password?: string
  smtpHost?: string
  smtpPort?: number | string
  senderName?: string
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

/**
 * Одна почта, без списков: иначе в «кому» можно подставить несколько адресов.
 * Та же проверка, что у писем доски (src/lib/board-mail.ts).
 */
const validEmail = (value: unknown): string => {
  const email = str(value).toLowerCase()
  if (!email || email.includes(',') || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return ''
  return email
}

const agentOf = (app: ApplicationDoc): AgentRef | null =>
  app.agent && typeof app.agent === 'object' ? (app.agent as AgentRef) : null

const agentIdOf = (app: ApplicationDoc): number | null => {
  const raw = app.agent && typeof app.agent === 'object' ? app.agent.id : app.agent
  return typeof raw === 'number' && Number.isInteger(raw) && raw > 0 ? raw : null
}

const objectTitle = (app: ApplicationDoc): string =>
  app.object && typeof app.object === 'object' ? str(app.object.title) : ''

/** Куда открыть заявку сотруднику: карточка переписки в CRM */
const crmLink = (id: number): string => {
  const base = str(process.env.NEXT_PUBLIC_SERVER_URL) || 'http://localhost:3000'
  return `${base.replace(/\/+$/, '')}/crm/messages/${id}`
}

const consentLine = (app: ApplicationDoc): string => {
  const yesNo = (v: unknown) => (v === true ? 'да' : 'нет')
  const parts = [
    `персональные данные — ${yesNo(app.consent)}`,
    `обратный звонок — ${yesNo(app.consentCallback)}`,
    `рекламные сообщения — ${yesNo(app.marketingConsent)}`,
  ]
  const extra = [str(app.consentAt) ? `дата ${str(app.consentAt).slice(0, 10)}` : '', str(app.legalVersion)]
    .filter(Boolean)
    .join(', ')
  return `Согласия: ${parts.join('; ')}${extra ? ` (${extra})` : ''}`
}

/** Тема и текст письма; персональные данные видит только сотрудник-получатель */
export function buildApplicationMessage(app: ApplicationDoc): { subject: string; text: string } {
  const type = applicationTypeLabel(app.type)
  const agent = agentOf(app)
  const object = objectTitle(app)
  const unsorted = !agentIdOf(app)
  const subject = `${unsorted ? '[Неразобранное] ' : ''}Новая заявка с сайта: ${type}${object ? ` — ${object}` : ''}`
  const lines = [
    'Новая заявка с сайта N15.',
    '',
    `Тип: ${type}`,
    `Объект: ${object || '—'}`,
    `Телефон: ${str(app.clientPhone) || '—'}`,
    `Имя: ${str(app.clientName) || '—'}`,
    ...(str(app.clientEmail) ? [`Почта: ${str(app.clientEmail)}`] : []),
    ...(str(app.message) ? ['', 'Сообщение:', str(app.message)] : []),
    '',
    consentLine(app),
    `Источник: ${str(app.source) || '—'}`,
    `Заявка №${app.id} от ${str(app.createdAt) ? str(app.createdAt).slice(0, 16).replace('T', ' ') : '—'}`,
    '',
    `Ответственный: ${agent ? str(agent.name) || `агент #${agent.id}` : 'не назначен, заявка в «Неразобранном»'}`,
    `Открыть в CRM: ${crmLink(app.id)}`,
  ]
  return { subject, text: lines.join('\n') }
}

/**
 * Запись в журнал недоставленных заявок. Повторный сбой по той же заявке
 * обновляет существующую строку (попытки, причина), а не плодит дубли.
 * Ошибку записи только логируем: журнал — последний рубеж, но и он не должен
 * влиять на сохранение заявки.
 */
async function logUndelivered(
  payload: Payload,
  app: ApplicationDoc,
  recipient: string,
  reason: string,
): Promise<void> {
  try {
    const title = `Заявка #${app.id} → ${recipient || 'получатель не определён'}`
    const now = new Date().toISOString()
    const existing = await payload.find({
      collection: 'application-deliveries',
      where: { application: { equals: app.id } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    const prev = existing.docs[0] as { id: number; attempts?: number } | undefined
    if (prev) {
      await payload.update({
        collection: 'application-deliveries',
        id: prev.id,
        data: {
          title,
          recipient,
          reason,
          attempts: (Number(prev.attempts) || 1) + 1,
          lastAttemptAt: now,
        },
        overrideAccess: true,
      })
    } else {
      await payload.create({
        collection: 'application-deliveries',
        data: {
          title,
          application: app.id,
          agent: agentIdOf(app) ?? undefined,
          channel: 'email',
          recipient,
          reason,
          attempts: 1,
          lastAttemptAt: now,
        },
        overrideAccess: true,
      })
    }
  } catch (error) {
    console.error('Application notifications: не удалось записать журнал недоставленных:', error)
  }
}

/**
 * Уведомление доставлено — снимаем прежнюю запись журнала, если она была:
 * в журнале остаются только действительно недоставленные заявки. Ошибку
 * удаления только логируем.
 */
async function clearUndelivered(payload: Payload, applicationId: number): Promise<void> {
  try {
    const { docs } = await payload.find({
      collection: 'application-deliveries',
      where: { application: { equals: applicationId } },
      limit: 10,
      depth: 0,
      overrideAccess: true,
    })
    for (const doc of docs) {
      await payload.delete({
        collection: 'application-deliveries',
        id: doc.id,
        overrideAccess: true,
      })
    }
  } catch (error) {
    console.error('Application notifications: не удалось очистить журнал недоставленных:', error)
  }
}

/**
 * Отправить уведомление по уже сохранённой заявке. Никогда не бросает:
 * при любой ошибке пишет причину в журнал недоставленных и возвращает
 * результат для логов и проверок.
 */
export async function notifyNewApplication(
  payload: Payload,
  applicationId: number,
): Promise<{ ok: boolean; recipient?: string; error?: string }> {
  let app: ApplicationDoc | null = null
  try {
    app = (await payload.findByID({
      collection: 'applications',
      id: applicationId,
      depth: 2,
      overrideAccess: true,
    })) as unknown as ApplicationDoc | null
  } catch (error) {
    // Заявку могли удалить до отправки уведомления — журнал вести не по чему
    console.error(`Application notifications: заявка #${applicationId} не прочитана:`, error)
    return { ok: false, error: 'Заявка не найдена' }
  }
  if (!app?.id) return { ok: false, error: 'Заявка не найдена' }

  const settings = (await payload
    .findGlobal({ slug: 'mail-settings', overrideAccess: true })
    .catch(() => null)) as unknown as MailSettings | null

  const agent = agentOf(app)
  const agentEmail = validEmail(agent?.email)
  const officeEmail = validEmail(settings?.username)
  // Агенту — его почта; заявке без ответственного (и агенту без почты) —
  // общий ящик агентства, чтобы заявку увидел дежурный
  const recipient = agentEmail || officeEmail

  if (!settings?.enabled || !settings.username || !settings.password) {
    const reason = 'Почта не подключена: уведомление агенту не отправлено'
    await logUndelivered(payload, app, recipient, reason)
    console.error(`Application notifications: заявка #${app.id}: ${reason}`)
    return { ok: false, recipient, error: reason }
  }
  if (!recipient) {
    const reason = 'Не указана почта ответственного агента и общий ящик агентства'
    await logUndelivered(payload, app, '', reason)
    console.error(`Application notifications: заявка #${app.id}: ${reason}`)
    return { ok: false, error: reason }
  }

  const { subject, text } = buildApplicationMessage(app)
  const fromName = str(settings.senderName).replace(/"/g, '')
  const from = fromName ? `"${fromName}" <${settings.username}>` : str(settings.username)

  try {
    const transporter = nodemailer.createTransport({
      host: str(settings.smtpHost) || 'smtp.mail.ru',
      port: Number(settings.smtpPort) || 465,
      secure: true,
      auth: { user: str(settings.username), pass: str(settings.password) },
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 25000,
    })
    await transporter.sendMail({ from, to: recipient, subject, text })
    transporter.close()
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    await logUndelivered(payload, app, recipient, reason)
    console.error(`Application notifications: заявка #${app.id} не доставлена (${recipient}):`, reason)
    return { ok: false, recipient, error: reason }
  }

  // Копия в «Отправленные» — только после того, как сервер принял письмо.
  // Сбой копии не делает доставку неуспешной: письмо уже ушло.
  await payload
    .create({
      collection: 'emails',
      data: {
        folder: 'sent',
        toEmail: recipient,
        subject,
        text,
        receivedAt: new Date().toISOString(),
        read: true,
        application: app.id,
      },
      overrideAccess: true,
    })
    .catch((error) => console.error('Application notifications: копия письма не сохранена:', error))

  await clearUndelivered(payload, app.id)
  return { ok: true, recipient }
}
