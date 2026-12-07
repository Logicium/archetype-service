import { Injectable, Logger } from '@nestjs/common'
import { createHmac, timingSafeEqual } from 'crypto'

export interface SmsResult {
  ok: boolean
  /** Twilio error code when the send was refused. */
  code?: number
  error?: string
}

/** Twilio: the recipient texted STOP to this number, so every text to them is refused until they text START. */
export const SMS_OPTED_OUT = 21610

/**
 * Plain Programmable SMS through Twilio's REST API from one platform number
 * (TWILIO_FROM_NUMBER). No SDK: two calls do not earn a dependency.
 */
@Injectable()
export class SmsService {
  private readonly logger = new Logger(SmsService.name)

  get fromNumber(): string {
    return process.env.TWILIO_FROM_NUMBER || ''
  }

  get isLive(): boolean {
    return !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && this.fromNumber)
  }

  /** Never throws: callers decide what a failed text means for them. */
  async send(to: string, body: string): Promise<SmsResult> {
    if (!this.isLive) return { ok: false, error: 'Texting is not set up on this server yet' }
    const sid = process.env.TWILIO_ACCOUNT_SID as string
    try {
      const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${sid}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ To: to, From: this.fromNumber, Body: body }).toString(),
      })
      if (res.ok) return { ok: true }
      const err = (await res.json().catch(() => ({}))) as { code?: number; message?: string }
      this.logger.error(`SMS to ${to.slice(0, -4)}XXXX refused (${res.status}): ${err.code ?? ''} ${err.message ?? ''}`)
      return { ok: false, code: err.code, error: err.message || `Twilio answered ${res.status}` }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      this.logger.error(`SMS send failed: ${message}`)
      return { ok: false, error: message }
    }
  }

  /**
   * Twilio signs each webhook: base64 HMAC-SHA1, keyed by the auth token, over
   * the exact URL it called followed by every POST field as name+value in
   * name order.
   */
  verifySignature(url: string, params: Record<string, string>, signature?: string): boolean {
    const token = process.env.TWILIO_AUTH_TOKEN
    if (!token || !signature) return false
    const data = Object.keys(params).sort().reduce((acc, key) => acc + key + params[key], url)
    const expected = createHmac('sha1', token).update(data, 'utf8').digest()
    const given = Buffer.from(signature, 'base64')
    return given.length === expected.length && timingSafeEqual(given, expected)
  }
}
