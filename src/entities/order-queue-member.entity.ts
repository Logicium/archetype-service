import { Entity, Index, ManyToOne, OptionalProps, PrimaryKey, Property, Unique } from '@mikro-orm/core'
import { randomUUID } from 'crypto'
import { Site } from './site.entity'

/**
 * `invited` — we texted the join question and are waiting for YES.
 * `active`  — every new order for the site is texted to this phone.
 * `left`    — stepped out (OUT, STOP, or the site page); IN brings them back.
 */
export type QueueMemberStatus = 'invited' | 'active' | 'left'

/** Where the invite came from: a text to the queue number, the site's /queue page, or the owner's dashboard. */
export type QueueMemberSource = 'text' | 'site' | 'admin'

/**
 * One phone in a site's live order queue (Ordering add-on): kitchen staff who
 * get each online order by text while the POS ticket integration is pending.
 */
@Entity()
// Names are pinned to what the boot-time SQL in main.ts creates, so `schema:update` has nothing to rename.
@Unique({ properties: ['site', 'phone'], name: 'order_queue_member_site_phone_uq' })
export class OrderQueueMember {
  [OptionalProps]?: 'createdAt' | 'updatedAt' | 'status'

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID()

  @ManyToOne(() => Site)
  site!: Site

  /** E.164. */
  @Property({ length: 20 })
  @Index({ name: 'order_queue_member_phone_idx' })
  phone!: string

  @Property({ type: 'string', length: 16, default: 'invited' })
  status: QueueMemberStatus = 'invited'

  @Property({ type: 'string', length: 16 })
  source!: QueueMemberSource

  @Property({ nullable: true })
  joinedAt?: Date

  @Property({ nullable: true })
  leftAt?: Date

  @Property({ nullable: true })
  lastOrderTextAt?: Date

  /** Why the last order text did not go out, for the owner's dashboard. */
  @Property({ type: 'text', nullable: true })
  lastError?: string

  @Property({ defaultRaw: 'NOW()' })
  createdAt: Date = new Date()

  @Property({ defaultRaw: 'NOW()', onUpdate: () => new Date() })
  updatedAt: Date = new Date()
}
