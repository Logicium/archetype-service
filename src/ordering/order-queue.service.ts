import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common'
import { InjectRepository } from '@mikro-orm/nestjs'
import { EntityManager, EntityRepository } from '@mikro-orm/postgresql'
import { MealOrder } from '../entities/meal-order.entity'
import { OrderQueueMember, QueueMemberSource } from '../entities/order-queue-member.entity'
import { OrderingConfig, Site } from '../entities/site.entity'
import { Owner } from '../entities/owner.entity'
import { SMS_OPTED_OUT, SmsService } from '../common/sms.service'
import { formatPhone, toE164 } from '../common/phone'
import { findCodes, newQueueCode, normalizeCode, orderText, queueCopy, readIntent } from './order-queue.text'

/** A stranger (or an auto-responder) gets one "text your code" reply an hour, not one per message. */
const UNKNOWN_REPLY_GAP_MS = 60 * 60_000

const siteName = (site: Site) => site.displayName || site.slug

/**
 * The live order queue: a text thread that stands in for the kitchen printer.
 * Staff join by texting the site's queue code to the platform number (or by
 * asking for an invite from the site), confirm with YES, and from then on
 * every placed order is texted to them until they text OUT or STOP.
 */
@Injectable()
export class OrderQueueService {
  private readonly logger = new Logger(OrderQueueService.name)
  private readonly unknownRepliedAt = new Map<string, number>()

  constructor(
    @InjectRepository(OrderQueueMember) private readonly members: EntityRepository<OrderQueueMember>,
    @InjectRepository(Site) private readonly sites: EntityRepository<Site>,
    private readonly em: EntityManager,
    private readonly sms: SmsService,
  ) {}

  // ----- Owner dashboard -----

  async state(siteId: string, owner: Owner) {
    const site = await this.owned(siteId, owner)
    return this.stateOf(site)
  }

  async configure(siteId: string, owner: Owner, patch: { enabled?: boolean; newCode?: boolean }) {
    const site = await this.owned(siteId, owner)
    if (patch.enabled != null) site.orderQueueEnabled = patch.enabled
    if (patch.newCode || (site.orderQueueEnabled && !site.orderQueueCode)) site.orderQueueCode = await this.freshCode()
    await this.em.flush()
    return this.stateOf(site)
  }

  async inviteByOwner(siteId: string, owner: Owner, rawPhone: string) {
    const site = await this.owned(siteId, owner)
    await this.invite(site, rawPhone, 'admin')
    return this.stateOf(site)
  }

  /**
   * Deletes the row rather than marking it left: a phone the owner removed
   * must not be able to text IN and walk back into customer order details.
   */
  async removeMember(siteId: string, owner: Owner, memberId: string) {
    const site = await this.owned(siteId, owner)
    const member = await this.members.findOne({ id: memberId, site })
    if (!member) throw new NotFoundException('That phone is not in the queue')
    const wasActive = member.status === 'active'
    await this.em.removeAndFlush(member)
    if (wasActive) await this.sms.send(member.phone, queueCopy.removed(siteName(site)))
    return this.stateOf(site)
  }

  async sendTest(siteId: string, owner: Owner) {
    const site = await this.owned(siteId, owner)
    const active = await this.members.find({ site, status: 'active' })
    if (!active.length) throw new BadRequestException('Nobody is in the queue yet')
    const results = await Promise.all(active.map(m => this.sms.send(m.phone, queueCopy.test(siteName(site)))))
    const failed = results.find(r => !r.ok)
    if (failed) throw new BadRequestException(`A test text did not go out: ${failed.error}`)
    return { sent: active.length }
  }

  // ----- The site's /queue page -----

  async publicInfo(siteSlug: string) {
    const site = await this.sites.findOne({ slug: siteSlug })
    if (!site) throw new NotFoundException('Site not found')
    const open = this.isOpen(site)
    return { open, name: siteName(site), number: open ? this.sms.fromNumber : null }
  }

  async requestInvite(siteSlug: string, rawPhone: string, code: string) {
    const site = await this.siteForCode(siteSlug, code)
    const member = await this.invite(site, rawPhone, 'site')
    return { status: member.status, number: this.sms.fromNumber }
  }

  async leaveFromSite(siteSlug: string, rawPhone: string, code: string) {
    const site = await this.siteForCode(siteSlug, code)
    const phone = toE164(rawPhone)
    if (!phone) throw new BadRequestException('Enter a 10-digit US phone number')
    const member = await this.members.findOne({ site, phone })
    if (!member || member.status === 'left') return { status: 'left' as const }
    const wasActive = member.status === 'active'
    member.status = 'left'
    member.leftAt = new Date()
    await this.em.flush()
    if (wasActive) await this.sms.send(phone, queueCopy.left([siteName(site)]))
    return { status: 'left' as const }
  }

  // ----- Texts to the queue number -----

  /** Returns the reply to text back, or null to stay silent. */
  async handleInbound(rawFrom: string, body: string): Promise<string | null> {
    const phone = toE164(rawFrom)
    if (!phone) return null
    const mine = await this.members.find({ phone }, { populate: ['site'], orderBy: { updatedAt: 'DESC' } })

    // A queue code names the kitchen outright, whoever is texting.
    for (const code of findCodes(body)) {
      const site = await this.sites.findOne({ orderQueueCode: code })
      if (!site) continue
      if (!this.isOpen(site)) return queueCopy.off(siteName(site))
      const existing = mine.find(m => m.site.id === site.id)
      if (existing?.status === 'active') return queueCopy.alreadyIn([siteName(site)])
      if (existing) existing.status = 'invited'
      else this.em.persist(this.em.create(OrderQueueMember, { site, phone, source: 'text' }))
      await this.em.flush()
      return queueCopy.invite(siteName(site))
    }

    const open = mine.filter(m => m.status !== 'left')
    const active = mine.filter(m => m.status === 'active')
    const intent = readIntent(body)

    if (intent === 'help') return null
    if (intent === 'stop' || intent === 'leave') {
      const now = new Date()
      for (const m of open) Object.assign(m, { status: 'left', leftAt: now })
      await this.em.flush()
      if (intent === 'stop') return null
      if (open.length) return queueCopy.left(open.map(m => siteName(m.site)))
      return mine.length ? queueCopy.notIn() : this.unknownReply(phone)
    }

    if (intent === 'join') {
      // YES answers every pending invite; with none pending, IN reopens the queue they last stepped out of.
      let joining = mine.filter(m => m.status === 'invited')
      if (!joining.length && !active.length) joining = mine.slice(0, 1)
      const closed = joining.find(m => !this.isOpen(m.site))
      joining = joining.filter(m => this.isOpen(m.site))
      if (joining.length) {
        const now = new Date()
        for (const m of joining) Object.assign(m, { status: 'active', joinedAt: now, leftAt: undefined, lastError: undefined })
        await this.em.flush()
        return queueCopy.joined(joining.map(m => siteName(m.site)))
      }
      if (active.length) return queueCopy.alreadyIn(active.map(m => siteName(m.site)))
      if (closed) return queueCopy.off(siteName(closed.site))
      return this.unknownReply(phone)
    }

    if (active.length) return queueCopy.alreadyIn(active.map(m => siteName(m.site)))
    if (open.length) return queueCopy.waiting(open.map(m => siteName(m.site)))
    return this.unknownReply(phone)
  }

  // ----- New orders -----

  /**
   * Texts one placed order to everyone in the site's queue. Never throws: the
   * queue is a courtesy channel and must not fail a customer's checkout.
   */
  async broadcastOrder(order: MealOrder, site: Site, config: Required<OrderingConfig>): Promise<void> {
    try {
      if (!this.isOpen(site)) return
      const active = await this.members.find({ site, status: 'active' })
      if (!active.length) return
      const text = orderText(order, siteName(site), config.timezone)
      await Promise.all(active.map(async m => {
        const res = await this.sms.send(m.phone, text)
        if (res.ok) Object.assign(m, { lastOrderTextAt: new Date(), lastError: undefined })
        else if (res.code === SMS_OPTED_OUT) Object.assign(m, { status: 'left', leftAt: new Date() })
        else m.lastError = (res.error || 'The text was refused').slice(0, 500)
      }))
      await this.em.flush()
    } catch (e) {
      this.logger.error(`Order queue text failed for order ${order.id}: ${(e as Error).message}`)
    }
  }

  // ----- Internals -----

  /** Orders are only texted while the add-on, the queue switch and the Twilio number are all on. */
  private isOpen(site: Site): boolean {
    return site.orderQueueEnabled && !!site.addOns?.includes('ordering') && this.sms.isLive
  }

  private async invite(site: Site, rawPhone: string, source: QueueMemberSource): Promise<OrderQueueMember> {
    if (!this.sms.isLive) throw new BadRequestException('Texting is not set up on this server yet')
    if (!this.isOpen(site)) throw new BadRequestException('The live order queue is switched off for this site')
    const phone = toE164(rawPhone)
    if (!phone) throw new BadRequestException('Enter a 10-digit US phone number')

    let member = await this.members.findOne({ site, phone })
    if (member?.status === 'active') return member
    const res = await this.sms.send(phone, queueCopy.invite(siteName(site)))
    if (!res.ok) {
      throw new BadRequestException(res.code === SMS_OPTED_OUT
        ? `That phone has blocked this number. Text START to ${formatPhone(this.sms.fromNumber)} from it, then try again.`
        : `The invite did not go out: ${res.error}`)
    }
    if (member) member.status = 'invited'
    else member = this.em.create(OrderQueueMember, { site, phone, source })
    await this.em.persistAndFlush(member)
    return member
  }

  private async siteForCode(siteSlug: string, code: string): Promise<Site> {
    const site = await this.sites.findOne({ slug: siteSlug })
    if (!site) throw new NotFoundException('Site not found')
    if (!site.orderQueueCode || normalizeCode(code) !== site.orderQueueCode) {
      throw new ForbiddenException('That queue code does not match. Ask your manager for the current one.')
    }
    return site
  }

  private unknownReply(phone: string): string | null {
    const now = Date.now()
    for (const [key, at] of this.unknownRepliedAt) if (now - at > UNKNOWN_REPLY_GAP_MS) this.unknownRepliedAt.delete(key)
    if (this.unknownRepliedAt.has(phone)) return null
    this.unknownRepliedAt.set(phone, now)
    return queueCopy.unknown()
  }

  private async freshCode(): Promise<string> {
    for (;;) {
      const code = newQueueCode()
      if (!(await this.sites.count({ orderQueueCode: code }))) return code
    }
  }

  private async owned(siteId: string, owner: Owner): Promise<Site> {
    const site = await this.sites.findOne({ id: siteId, owner: owner.id })
    if (!site) throw new NotFoundException('Site not found')
    return site
  }

  private async stateOf(site: Site) {
    const members = await this.members.find({ site }, { orderBy: { createdAt: 'ASC' } })
    return {
      enabled: site.orderQueueEnabled,
      /** False until the server has Twilio credentials; the dashboard says so instead of failing on invite. */
      live: this.sms.isLive,
      code: site.orderQueueCode ?? null,
      number: this.sms.fromNumber || null,
      members: members.map(m => ({
        id: m.id,
        phone: m.phone,
        status: m.status,
        source: m.source,
        joinedAt: m.joinedAt ?? null,
        lastOrderTextAt: m.lastOrderTextAt ?? null,
        lastError: m.lastError ?? null,
      })),
    }
  }
}
