/**
 * Connects one site to Clover with an API token the merchant made in their own
 * Clover dashboard, for a merchant our OAuth app cannot reach. Clover allows
 * this for a business's own tools only, so it is run by hand per merchant and
 * has no dashboard button.
 *
 * In Clover: Settings > View all settings > Business operations > API Tokens >
 * Create New Token, with Merchant read and Orders read + write. The merchant id
 * is the 13 characters after /m/ in the dashboard address.
 *
 * The token is typed at the prompt (never an argument, so it stays out of
 * shell history), checked against Clover, then stored. Run it again with
 * --replace to renew a token Clover has started rejecting.
 *
 * Run: npx ts-node -r tsconfig-paths/register scripts/clover-token-connect.ts --slug <site-slug> --merchant <merchantId>
 */
import 'dotenv/config'
import * as readline from 'node:readline'
import { MikroORM } from '@mikro-orm/core'
import { PostgreSqlDriver } from '@mikro-orm/postgresql'
import config from '../src/mikro-orm.config'
import { Site } from '../src/entities/site.entity'
import { CLOVER_PRODUCTION_API } from '../src/pos/clover.adapter'
import { posBehaviour } from '../src/pos/pos-config'

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}

/** Reads one line without echoing it. */
function askHidden(question: string): Promise<string> {
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true })
    process.stdout.write(question)
    ;(rl as unknown as { _writeToOutput: () => void })._writeToOutput = () => undefined
    rl.question('', answer => {
      rl.close()
      process.stdout.write('\n')
      resolve(answer.trim())
    })
  })
}

type Listed = { elements?: Array<Record<string, unknown>> }

async function main() {
  const slug = arg('slug')
  const merchantId = arg('merchant')
  if (!slug || !merchantId) {
    console.error('Usage: clover-token-connect.ts --slug <site-slug> --merchant <merchantId> [--replace]')
    process.exit(1)
  }

  // Query logging would print the token as it is saved.
  const orm = await MikroORM.init<PostgreSqlDriver>({ ...config, debug: false })
  const em = orm.em.fork()
  const stop = async (message: string): Promise<never> => {
    console.error(message)
    await orm.close(true)
    process.exit(1)
  }

  const site = await em.findOne(Site, { slug })
  if (!site) return stop(`No site with slug ${slug}.`)
  if (site.posAccessToken && !process.argv.includes('--replace')) {
    return stop(`${slug} already has a ${site.posProvider} connection (${site.posMerchantName || site.posMerchantId}). Add --replace to swap it.`)
  }

  const token = await askHidden('Clover API token (input hidden): ')
  if (!token) return stop('No token entered.')

  const base = `${CLOVER_PRODUCTION_API}/v3/merchants/${encodeURIComponent(merchantId)}`
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
  const read = async (path: string, needs: string): Promise<Record<string, unknown>> => {
    const res = await fetch(`${base}${path}`, { headers })
    const text = await res.text()
    if (!res.ok) return stop(`Clover answered ${res.status} for ${needs}: ${text.slice(0, 200) || '(empty body)'}\nNothing was saved.`)
    return JSON.parse(text) as Record<string, unknown>
  }

  const merchant = (await read('', 'Merchant read')) as { name?: string }
  await read('/orders?limit=1', 'Orders read')
  console.log(`\nmerchant : ${merchant.name || merchantId}`)
  console.log('token    : reads the merchant and its orders (Orders write is proven by the first test ticket)')

  // Not fatal: the listing only shows which device a ticket can come out of.
  const devices = await fetch(`${base}/devices`, { headers }).then(r => (r.ok ? (r.json() as Promise<Listed>) : null)).catch(() => null)
  if (devices?.elements?.length) {
    console.log(`devices  : ${devices.elements.length}`)
    for (const d of devices.elements) {
      console.log(`           - ${['name', 'model', 'deviceTypeName', 'serial'].filter(k => d[k] != null).map(k => `${k}=${String(d[k])}`).join('  ')}`)
    }
  } else {
    console.log('devices  : none listed, so a ticket has nowhere to print yet')
  }

  site.posProvider = 'clover'
  site.posMerchantId = merchantId
  site.posMerchantName = merchant.name
  site.posAccessToken = token
  site.posRefreshToken = undefined
  site.posAccessTokenExpiresAt = undefined
  site.posRefreshTokenExpiresAt = undefined
  site.posConnectedAt = new Date()
  site.posConfig = { ...posBehaviour(site.posConfig), tokenSource: 'merchant' }
  await em.persistAndFlush(site)

  console.log(`\nSaved. ${slug} now sends online orders to ${merchant.name || merchantId}.`)
  console.log(`Next: npx ts-node -r tsconfig-paths/register scripts/clover-print.check.ts --slug ${slug} --create`)
  console.log('That creates a real test order in their Clover and prints one ticket, so agree a time with the kitchen first.\n')
  await orm.close(true)
}

main().catch(e => { console.error(e); process.exit(1) })
