/**
 * Live order queue check. No database, no Twilio: the service runs against
 * in-memory stand-ins and every outgoing text is captured.
 *
 *   npx ts-node -r tsconfig-paths/register scripts/order-queue.check.ts
 */
import { createHmac } from 'crypto'
import { OrderQueueService } from '../src/ordering/order-queue.service'
import { findCodes, newQueueCode, orderText, readIntent } from '../src/ordering/order-queue.text'
import { SmsService } from '../src/common/sms.service'
import { resolveOrderingConfig } from '../src/ordering/ordering-config'
import type { MealOrder } from '../src/entities/meal-order.entity'
import type { Site } from '../src/entities/site.entity'

let failed = 0
function check(label: string, ok: boolean, detail?: unknown) {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok || detail === undefined ? '' : `\n     got: ${JSON.stringify(detail)}`}`)
}

type Row = Record<string, any>
const matches = (row: Row, where: Row) => Object.entries(where).every(([k, v]) => (row[k]?.id ?? row[k]) === ((v as Row)?.id ?? v))

function repo(rows: Row[]) {
  return {
    findOne: async (where: Row) => rows.find(r => matches(r, where)) ?? null,
    find: async (where: Row) => rows.filter(r => matches(r, where)).sort((a, b) => b.updatedAt - a.updatedAt),
    count: async (where: Row) => rows.filter(r => matches(r, where)).length,
  }
}

async function main() {
  process.env.TWILIO_ACCOUNT_SID = 'ACcheck'
  process.env.TWILIO_AUTH_TOKEN = 'check-token'
  process.env.TWILIO_FROM_NUMBER = '+18005550100'

  const site = { id: 's1', slug: 'mesa', displayName: 'Mesa Verde', addOns: ['ordering'], orderQueueEnabled: true, orderQueueCode: 'K7QP3M', owner: { id: 'o1' } } as unknown as Site
  const sites: Row[] = [site]
  const members: Row[] = []
  const sent: Array<{ to: string; body: string }> = []
  let refuse: number | undefined
  let clock = 0

  const sms = new SmsService()
  sms.send = async (to, body) => {
    if (refuse) return { ok: false, code: refuse, error: 'refused' }
    sent.push({ to, body })
    return { ok: true }
  }
  const em = {
    create: (_e: unknown, data: Row) => ({ id: `m${members.length + 1}`, status: 'invited', updatedAt: ++clock, ...data }),
    persist: (row: Row) => { if (!members.includes(row)) members.push(row) },
    persistAndFlush: async (row: Row) => { if (!members.includes(row)) members.push(row); row.updatedAt = ++clock },
    removeAndFlush: async (row: Row) => { members.splice(members.indexOf(row), 1) },
    flush: async () => { for (const m of members) m.updatedAt ??= ++clock },
  }
  const queue = new OrderQueueService(repo(members) as never, repo(sites) as never, em as never, sms)
  const touch = (phone: string) => { const m = members.find(r => r.phone === phone); if (m) m.updatedAt = ++clock }

  check('YES, yes!, In, START read as join', ['YES', 'yes!', ' In ', 'START'].every(w => readIntent(w) === 'join'))
  check('OUT, leave, No read as leave', ['OUT', 'leave', 'No thanks'].every(w => readIntent(w) === 'leave'))
  check('STOP and QUIT read as carrier stop', ['STOP', 'quit', 'Unsubscribe'].every(w => readIntent(w) === 'stop'))
  check('ordinary words are not a command', readIntent('on my way') === 'other' && readIntent("I'm out sick") === 'other')
  check('a code is found inside a sentence', findCodes('join k7qp3m please')[0] === 'K7QP3M')
  check('plain words are never codes', findCodes('CANCEL PLEASE THANKS').length === 0)
  check('new codes carry a digit and round-trip', Array.from({ length: 200 }, () => newQueueCode()).every(c => /\d/.test(c) && findCodes(c)[0] === c))

  const cook = '+17195550142'
  let reply = await queue.handleInbound(cook, 'hello?')
  check('a stranger is told to text a code', !!reply?.includes('queue code'), reply)
  check('and is not answered twice in the hour', (await queue.handleInbound(cook, 'hello??')) === null)

  reply = await queue.handleInbound(cook, 'K7QP3M')
  check('the code brings the join question', !!reply?.includes('reply YES') && members[0]?.status === 'invited', reply)
  reply = await queue.handleInbound('(719) 555-0142', 'Yes')
  check('YES joins the queue', members[0].status === 'active' && !!reply?.includes("You're in the Mesa Verde order queue"), reply)

  const order = {
    id: '0b1c2d3e-0000-4000-8000-00007f3a9c21', name: 'Jamie Rivera', phone: '7195550199', pickupAt: new Date('2026-12-01T01:15:00Z'),
    fulfillment: 'pickup', items: [{ name: 'Green chile burger', quantity: 2, notes: 'no onions' }, { name: 'Fries', quantity: 1 }],
    notes: 'extra napkins', totalCents: 3150, currency: 'USD', paymentStatus: 'paid',
  } as unknown as MealOrder
  const config = resolveOrderingConfig({ timezone: 'America/Denver' })
  await queue.broadcastOrder(order, site, config)
  const text = sent[sent.length - 1]?.body ?? ''
  console.log(`\n${text}\n`)
  check('a placed order is texted to the member', sent[sent.length - 1]?.to === cook && text.includes('NEW ORDER #7F3A9C21'))
  check('with time, customer, items, note and total', ['Pickup Mon 6:15 PM', 'Jamie Rivera, (719) 555-0199', '2 x Green chile burger (no onions)', 'Note: extra napkins', 'Total $31.50. Paid online.'].every(s => text.includes(s)), text)
  check('the text stays in the GSM-7 alphabet', /^[\x0A\x20-\x7E]*$/.test(text), text)

  const long = { ...order, items: Array.from({ length: 120 }, (_, i) => ({ name: `Combination plate number ${i}`, quantity: 1 })) } as unknown as MealOrder
  const longText = orderText(long, 'Mesa Verde', 'America/Denver')
  check('a huge order is cut short, total kept', longText.length <= 1400 && longText.includes('more, see your dashboard') && longText.endsWith('Paid online.'), longText.length)

  let before = sent.length
  reply = await queue.handleInbound(cook, 'out')
  check('OUT leaves and says how to come back', members[0].status === 'left' && !!reply?.includes('Text IN'), reply)
  await queue.broadcastOrder(order, site, config)
  check('no order texts after leaving', sent.length === before)
  touch(cook)
  reply = await queue.handleInbound(cook, 'IN')
  check('IN rejoins in the same thread, no code needed', members[0].status === 'active' && !!reply?.includes("You're in"), reply)

  reply = await queue.handleInbound(cook, 'STOP')
  check('STOP leaves silently (the carrier answers)', members[0].status === 'left' && reply === null, reply)
  reply = await queue.handleInbound(cook, 'START')
  check('START comes back', members[0].status === 'active', reply)

  refuse = 21610
  await queue.broadcastOrder(order, site, config)
  check('a carrier block drops the member from the queue', members[0].status === 'left')
  refuse = undefined

  const owner = { id: 'o1' } as never
  const host = '+17195550111'
  await queue.inviteByOwner('s1', owner, '719-555-0111')
  check('the dashboard invite texts the join question', sent[sent.length - 1]?.to === host && members.some(m => m.phone === host && m.status === 'invited'))
  await queue.handleInbound(host, 'y')
  await queue.requestInvite('mesa', '7195550123', 'k7qp-3m')
  check('the site page invites with the right code', members.some(m => m.phone === '+17195550123' && m.source === 'site'))
  const wrong = await queue.requestInvite('mesa', '7195550124', 'AAAAA2').then(() => 'sent', e => (e as Error).message)
  check('and refuses a wrong code', wrong.includes('does not match'), wrong)

  const hostRow = members.find(m => m.phone === host) as Row
  await queue.removeMember('s1', owner, hostRow.id)
  reply = await queue.handleInbound(host, 'IN')
  check('a removed phone cannot text its way back in', !members.some(m => m.phone === host) && !reply?.includes("You're in"), reply)

  site.orderQueueEnabled = false
  before = sent.length
  touch(cook)
  reply = await queue.handleInbound(cook, 'IN')
  await queue.broadcastOrder(order, site, config)
  check('a switched-off queue sends nothing and says so', sent.length === before && !!reply?.includes('switched off'), reply)

  const url = 'https://api.example.test/v1/webhooks/twilio/sms'
  const params = { To: '+18005550100', From: cook, Body: 'YES', MessageSid: 'SM1' }
  const data = Object.keys(params).sort().reduce((acc, k) => acc + k + (params as Row)[k], url)
  const signature = createHmac('sha1', 'check-token').update(data, 'utf8').digest('base64')
  check('a correctly signed webhook passes', sms.verifySignature(url, params, signature))
  check('a tampered body fails', !sms.verifySignature(url, { ...params, Body: 'K7QP3M' }, signature))
  check('a missing signature fails', !sms.verifySignature(url, params, undefined))

  console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed')
  process.exit(failed ? 1 : 0)
}

void main()
