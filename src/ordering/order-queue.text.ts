import type { MealOrder } from '../entities/meal-order.entity'
import { formatPhone, toE164 } from '../common/phone'

/**
 * What a text to the queue number is asking for.
 * `stop` and `help` are the words Twilio and the carriers answer themselves:
 * after a stop word the carrier refuses anything we send that phone until it
 * texts START, so we act on those and reply with nothing.
 */
export type QueueIntent = 'join' | 'leave' | 'stop' | 'help' | 'other'

const JOIN_WORDS = new Set(['YES', 'Y', 'YEP', 'JOIN', 'IN', 'START', 'UNSTOP'])
const LEAVE_WORDS = new Set(['OUT', 'LEAVE', 'PAUSE', 'NO'])
const STOP_WORDS = new Set(['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'REVOKE', 'OPTOUT'])
const HELP_WORDS = new Set(['HELP', 'INFO'])

export function readIntent(body: string): QueueIntent {
  const word = (body || '').trim().toUpperCase().split(/[^A-Z]+/).find(Boolean) ?? ''
  if (JOIN_WORDS.has(word)) return 'join'
  if (LEAVE_WORDS.has(word)) return 'leave'
  if (STOP_WORDS.has(word)) return 'stop'
  if (HELP_WORDS.has(word)) return 'help'
  return 'other'
}

/** No I, L, O, 0 or 1: the code gets read off a screen and typed on a phone. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const CODE_LENGTH = 6
const CODE_SHAPE = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`)

/** Always carries a digit, so a code can never be mistaken for a word in someone's message. */
export function newQueueCode(random: () => number = Math.random): string {
  for (;;) {
    let code = ''
    for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[Math.floor(random() * CODE_ALPHABET.length)]
    if (/\d/.test(code)) return code
  }
}

export function normalizeCode(raw: string): string {
  return (raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
}

/** Anything in a text that could be a queue code, in the order it was written. */
export function findCodes(body: string): string[] {
  return (body || '').toUpperCase().split(/[^A-Z0-9]+/).filter(w => CODE_SHAPE.test(w) && /\d/.test(w)).slice(0, 3)
}

/**
 * Keeps texts in the GSM-7 alphabet where we control the wording. One
 * character outside it switches the whole message to UCS-2, which cuts a
 * segment from 160 characters to 70 and more than doubles the cost of every
 * order text.
 */
function plain(s: string): string {
  return s
    .replace(/[‘’′]/g, "'")
    .replace(/[“”″]/g, '"')
    .replace(/[–—−]/g, '-')
    .replace(/[   ]/g, ' ')
    .replace(/×/g, 'x')
    .replace(/…/g, '...')
}

function listNames(names: string[]): string {
  const unique = [...new Set(names)]
  return unique.length <= 2 ? unique.join(' and ') : `${unique.slice(0, -1).join(', ')} and ${unique[unique.length - 1]}`
}

export const queueCopy = {
  invite: (site: string) =>
    plain(`${site} live orders: reply YES to get every new online order texted to you here as it comes in. Reply STOP to opt out. Msg and data rates may apply.`),
  joined: (sites: string[]) =>
    plain(`You're in the ${listNames(sites)} order queue. New orders will land in this thread. Text OUT to step out and IN to come back. Reply STOP to block all texts.`),
  alreadyIn: (sites: string[]) => plain(`You're in the ${listNames(sites)} order queue. Text OUT to step out.`),
  waiting: (sites: string[]) => plain(`Reply YES to join the ${listNames(sites)} order queue.`),
  left: (sites: string[]) =>
    plain(`You're out of the ${listNames(sites)} order queue. No more order texts. Text IN any time to come back.`),
  notIn: () => `You're not in an order queue right now. Text IN to rejoin your last one, or text a queue code to join.`,
  off: (site: string) => plain(`The ${site} order queue is switched off right now.`),
  unknown: () => 'This number texts live online orders to restaurant staff. To join a queue, text the queue code from your manager.',
  removed: (site: string) => plain(`You were taken off the ${site} order queue. No more order texts.`),
  test: (site: string) => plain(`${site}: test from your dashboard. Live orders will arrive in this thread just like this.`),
}

/** The tail of the id the customer sees on their order page, so the counter can match the two. */
export function orderRef(id: string): string {
  return id.replace(/-/g, '').slice(-8).toUpperCase()
}

/** Twilio joins segments up to 1600 characters; stay well inside that. */
const MAX_TEXT = 1400

export function orderText(order: MealOrder, siteName: string, timezone: string): string {
  const money = (cents: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: order.currency }).format(cents / 100)
  const when = new Intl.DateTimeFormat('en-US', { timeZone: timezone, weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(order.pickupAt)
  const delivery = order.fulfillment === 'delivery'
  const phone = order.phone ? formatPhone(toE164(order.phone) ?? order.phone) : ''
  const a = order.deliveryAddress
  const paid = order.paymentStatus === 'paid' ? 'Paid online' : (delivery ? 'Pay on delivery' : 'Pay at pickup')

  const head = [
    `${siteName}: NEW ORDER #${orderRef(order.id)}`,
    `${delivery ? 'Delivery' : 'Pickup'} ${when}`,
    [order.name, phone].filter(Boolean).join(', '),
    delivery && a ? `To: ${[a.line1, a.line2, `${a.city} ${a.postalCode}`].filter(Boolean).join(', ')}` : '',
  ].filter(Boolean)
  const tail = [order.notes ? `Note: ${order.notes}` : '', `Total ${money(order.totalCents)}. ${paid}.`].filter(Boolean)
  const lines = order.items.map(it => `${it.quantity} x ${it.name}${it.notes ? ` (${it.notes})` : ''}`)

  const fixed = [...head, ...tail].join('\n').length + 1
  const kept: string[] = []
  let used = fixed
  for (const line of lines) {
    // Room is held back for the "more" line so a long order never ends mid-item.
    if (used + line.length + 1 > MAX_TEXT - 40) break
    kept.push(line)
    used += line.length + 1
  }
  if (kept.length < lines.length) kept.push(`+ ${lines.length - kept.length} more, see your dashboard`)
  return plain([...head, ...kept, ...tail].join('\n'))
}
