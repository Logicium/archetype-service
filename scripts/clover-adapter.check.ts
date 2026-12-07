/**
 * Exercises the real CloverAdapter against a stub Clover server: request
 * shapes, token parsing, quantity expansion, and the print event — without
 * touching a live merchant.
 *
 * Run: npx ts-node -r tsconfig-paths/register scripts/clover-adapter.check.ts
 */
import * as http from 'node:http'
import type { AddressInfo } from 'node:net'

type Call = { method?: string; url?: string; body: Record<string, unknown> | null; auth?: string }

async function main() {
  const calls: Call[] = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', c => (body += c))
    req.on('end', () => {
      calls.push({ method: req.method, url: req.url, body: body ? JSON.parse(body) : null, auth: req.headers.authorization })
      const send = (o: unknown) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)) }
      const url = req.url ?? ''
      if (url === '/oauth/v2/token') {
        return send({
          access_token: 'AT-1',
          refresh_token: 'RT-1',
          access_token_expiration: Math.floor(Date.now() / 1000) + 3600,
          refresh_token_expiration: Math.floor(Date.now() / 1000) + 86400,
          merchant_id: 'MERCH1',
        })
      }
      if (url.endsWith('/print_event')) return send({ id: 'PE-1' })
      if (url.includes('/line_items')) return send({ id: 'LI-' + calls.length })
      if (url.endsWith('/orders')) return send({ id: 'ORD-9' })
      if (url.startsWith('/v3/merchants/')) return send({ name: 'Big Momma’s Food Truck' })
      res.writeHead(404); res.end('{}')
    })
  })

  await new Promise<void>(r => server.listen(0, () => r()))
  const port = (server.address() as AddressInfo).port
  process.env.CLOVER_API_BASE = `http://127.0.0.1:${port}`
  process.env.CLOVER_OAUTH_BASE = `http://127.0.0.1:${port}`
  process.env.CLOVER_APP_ID = 'APPID'
  process.env.CLOVER_APP_SECRET = 'SECRET'

  const { CloverAdapter } = await import('../src/pos/clover.adapter')
  const clover = new CloverAdapter()

  const results: Array<{ n: string; ok: boolean; info?: string }> = []
  const check = (n: string, ok: boolean, info?: string) => results.push({ n, ok, info })

  // 1. Authorize URL
  const url = new URL(clover.authorizeUrl('STATE123', 'https://api.example.com/v1/pos/callback'))
  check('authorize URL carries client_id, redirect_uri and state',
    url.searchParams.get('client_id') === 'APPID' &&
    url.searchParams.get('state') === 'STATE123' &&
    url.searchParams.get('redirect_uri') === 'https://api.example.com/v1/pos/callback' &&
    url.pathname === '/oauth/v2/authorize')

  // 2. Token exchange — epoch seconds must become real Dates
  const tokens = await clover.exchangeCode('CODE', 'https://api.example.com/v1/pos/callback', { merchant_id: 'MERCH1' })
  check('exchangeCode returns access + refresh tokens', tokens.accessToken === 'AT-1' && tokens.refreshToken === 'RT-1')
  check('epoch-second expiries parse to future Dates',
    !!tokens.accessTokenExpiresAt && tokens.accessTokenExpiresAt > new Date() &&
    !!tokens.refreshTokenExpiresAt && tokens.refreshTokenExpiresAt > tokens.accessTokenExpiresAt)
  check('merchant id captured from the callback query', tokens.merchantId === 'MERCH1')

  // 3. Merchant name
  const name = await clover.fetchMerchantName({ accessToken: 'AT-1', merchantId: 'MERCH1' })
  check('merchant name fetched for the dashboard', name === 'Big Momma’s Food Truck', String(name))

  // 4. Push an order (qty 2 + item note)
  calls.length = 0
  const order = {
    id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    name: 'Jane D.',
    email: 'j@example.com',
    phone: '555-0100',
    notes: 'No onions',
    pickupAt: new Date('2026-08-18T17:30:00Z'),
    items: [
      { menuItemId: 'm1', sku: 'BRG', name: 'Smash Burger', unitPriceCents: 1200, quantity: 2, lineTotalCents: 2400, notes: 'well done' },
      { menuItemId: 'm2', sku: 'FRY', name: 'Fries', unitPriceCents: 450, quantity: 1, lineTotalCents: 450 },
    ],
  }
  const cfg = { autoSend: true, autoPrint: true, titlePrefix: 'ONLINE' }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { posOrderId, printed: printedOk } = await clover.pushOrder({ accessToken: 'AT-1', merchantId: 'MERCH1', order: order as any, site: {} as any, config: cfg, print: true })
  check('pushOrder returns the POS order id', posOrderId === 'ORD-9')
  check('successful print is reported as printed: true', printedOk === true)

  const orderCall = calls.find(c => c.url === '/v3/merchants/MERCH1/orders')
  const title = String(orderCall?.body?.title ?? '')
  check('order created open, with a prefixed ticket title', orderCall?.body?.state === 'open' && title.startsWith('ONLINE Jane D.'), title)
  const note = String(orderCall?.body?.note ?? '')
  check('customer contact rides on the ticket note', note.includes('555-0100') && note.includes('No onions'), note)

  const lineCalls = calls.filter(c => (c.url ?? '').includes('/line_items'))
  check('quantity 2 becomes two ticket rows (3 lines total)', lineCalls.length === 3, `got ${lineCalls.length}`)
  check('line items send UNIT price in cents, not the line total',
    lineCalls[0]?.body?.price === 1200 && lineCalls[2]?.body?.price === 450,
    JSON.stringify(lineCalls.map(c => c.body?.price)))
  check('per-item note preserved', lineCalls[0]?.body?.note === 'well done')

  const printCall = calls.find(c => (c.url ?? '').endsWith('/print_event'))
  check('PRINT EVENT fired for the new order (this is what prints the ticket)',
    !!printCall && (printCall.body?.orderRef as { id?: string } | undefined)?.id === 'ORD-9')
  check('every call is bearer-authorised', calls.every(c => c.auth === 'Bearer AT-1'))

  // 5. Printer down: order must still land in the POS.
  calls.length = 0
  let printerDownThrew = false
  const origFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/print_event')) return new Response('printer offline', { status: 500 })
    return origFetch(input, init)
  }) as typeof fetch
  try {
    const r = await clover.pushOrder({ accessToken: 'AT-1', merchantId: 'MERCH1', order: order as any, site: {} as any, config: cfg, print: true })
    check('a printer failure does NOT lose the order (still returns its id)', r.posOrderId === 'ORD-9')
    check('a printer failure is REPORTED, not silently swallowed', r.printed === false && !!r.printError, JSON.stringify({ printed: r.printed, printError: r.printError?.slice(0, 60) }))
  } catch {
    printerDownThrew = true
  } finally {
    globalThis.fetch = origFetch
  }
  check('printer failure never throws out of pushOrder', !printerDownThrew)

  // 5b. Clover's terse printing errors must reach the owner as instructions.
  calls.length = 0
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/print_event')) {
      return new Response('{"message":"The default printing device is missing"}', { status: 400 })
    }
    return origFetch(input, init)
  }) as typeof fetch
  let noDefaultPrinter = ''
  try {
    const r = await clover.pushOrder({ accessToken: 'AT-1', merchantId: 'MERCH1', order: order as any, site: {} as any, config: cfg, print: true })
    noDefaultPrinter = r.printError ?? ''
  } finally {
    globalThis.fetch = origFetch
  }
  check('"default printing device is missing" becomes an owner-readable fix',
    /Printers app/.test(noDefaultPrinter) && !/print_event/.test(noDefaultPrinter),
    noDefaultPrinter.slice(0, 80))

  // 6. Expired credentials must be distinguishable from a transient failure.
  globalThis.fetch = (async () => new Response('unauthorized', { status: 401 })) as typeof fetch
  let authErrName = ''
  try {
    await clover.pushOrder({ accessToken: 'BAD', merchantId: 'MERCH1', order: order as any, site: {} as any, config: cfg, print: false })
  } catch (e) {
    authErrName = (e as Error).name
  } finally {
    globalThis.fetch = origFetch
  }
  check('401 from Clover raises PosAuthError (owner must reconnect)', authErrName === 'PosAuthError', authErrName)

  // 7. The ticket says when the customer already paid, in the kitchen's own time.
  calls.length = 0
  const denver = { orderingConfig: { timezone: 'America/Denver' } }
  await clover.pushOrder({ accessToken: 'AT-1', merchantId: 'MERCH1', order: { ...order, paymentStatus: 'paid' } as any, site: denver as any, config: cfg, print: false })
  const paidCall = calls.find(c => c.method === 'POST' && (c.url ?? '').endsWith('/orders'))
  const paidTitle = String(paidCall?.body?.title ?? '')
  check('a paid order says so on the ticket title and note',
    paidTitle.endsWith('- PAID ONLINE') && String(paidCall?.body?.note ?? '').startsWith('PAID ONLINE'), paidTitle)
  check('pickup time prints in the kitchen time zone, in characters a ticket printer has',
    paidTitle.includes('- 11:30 AM') && !paidTitle.includes(' '), paidTitle)
  check('an unpaid order carries no paid marker', !title.includes('PAID'), title)

  // 8. A token made in the merchant's own dashboard always calls production Clover.
  const seen: string[] = []
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    seen.push(String(input))
    return new Response('{"id":"X1"}', { status: 200 })
  }) as typeof fetch
  const merchantSite = { slug: 'pizza', posProvider: 'clover', posAccessToken: 'MT-1', posMerchantId: 'MERCH1', posConfig: { tokenSource: 'merchant' } } as any
  try {
    await clover.pushOrder({ accessToken: 'MT-1', merchantId: 'MERCH1', order: order as any, site: merchantSite, config: cfg, print: true })
  } finally {
    globalThis.fetch = origFetch
  }
  check('a merchant token ignores CLOVER_API_BASE and calls production',
    seen.length === 5 && seen.every(u => u.startsWith('https://api.clover.com/v3/merchants/MERCH1')), seen[0])

  // 9. A rejected token is flagged on the site until an order goes through again.
  const { PosService } = await import('../src/pos/pos.service')
  const em = { persistAndFlush: async () => undefined }
  const pos = new PosService({} as never, {} as never, em as never)
  const mealOrder = { ...order } as any
  globalThis.fetch = (async () => new Response('unauthorized', { status: 401 })) as typeof fetch
  const refused = await pos.pushOrder(mealOrder, merchantSite)
  check('a rejected token is recorded and the dashboard asks for a new one',
    !refused.ok && !!merchantSite.posConfig.rejectedAt && pos.status(merchantSite).needsReconnect === true)
  await pos.saveConfig(merchantSite, { autoPrint: false })
  check('saving dashboard settings keeps the token facts',
    merchantSite.posConfig.tokenSource === 'merchant' && !!merchantSite.posConfig.rejectedAt && merchantSite.posConfig.autoPrint === false)
  globalThis.fetch = (async () => new Response('{"id":"X2"}', { status: 200 })) as typeof fetch
  const accepted = await pos.pushOrder(mealOrder, merchantSite, { force: true })
  check('the flag clears once an order goes through',
    accepted.ok && !merchantSite.posConfig.rejectedAt && pos.status(merchantSite).needsReconnect === false)
  await pos.disconnect(merchantSite)
  check('disconnecting forgets the token facts but keeps the settings',
    !merchantSite.posAccessToken && merchantSite.posConfig.tokenSource === undefined && merchantSite.posConfig.autoPrint === false)
  globalThis.fetch = origFetch

  server.close()
  let pass = 0
  for (const r of results) {
    if (r.ok) pass++
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.n}${!r.ok && r.info ? `\n        got: ${r.info}` : ''}`)
  }
  console.log(`\n${pass}/${results.length} passed`)
  process.exit(pass === results.length ? 0 : 1)
}

main().catch(e => { console.error(e); process.exit(1) })
