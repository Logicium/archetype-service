import { Body, Controller, Delete, ForbiddenException, Get, Header, Headers, HttpCode, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import { Throttle, ThrottlerGuard } from '@nestjs/throttler'
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator'
import type { Request } from 'express'
import { JwtAuthGuard, AuthRequest } from '../auth/jwt.guard'
import { SmsService } from '../common/sms.service'
import { OrderQueueService } from './order-queue.service'

class QueuePhoneBody {
  @IsString() siteSlug!: string
  @IsString() @MaxLength(30) phone!: string
  @IsString() @MaxLength(16) code!: string
}

class QueueConfigBody {
  @IsOptional() @IsBoolean() enabled?: boolean
  @IsOptional() @IsBoolean() newCode?: boolean
}

class QueueInviteBody {
  @IsString() @MaxLength(30) phone!: string
}

/** The site's /queue page: staff ask for an invite or step out with the kitchen's queue code. */
@ApiTags('ordering')
@Controller('v1/ordering/queue')
export class OrderQueueController {
  constructor(private readonly queue: OrderQueueService) {}

  @Get()
  info(@Query('siteSlug') siteSlug: string) {
    return this.queue.publicInfo(siteSlug)
  }

  // Tight limits: each call can send a text, and the code is all that guards the queue.
  @Post('request')
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  request(@Body() body: QueuePhoneBody) {
    return this.queue.requestInvite(body.siteSlug, body.phone, body.code)
  }

  @Post('leave')
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  leave(@Body() body: QueuePhoneBody) {
    return this.queue.leaveFromSite(body.siteSlug, body.phone, body.code)
  }
}

@ApiTags('admin:ordering')
@UseGuards(JwtAuthGuard)
@Controller('v1/admin/sites/:siteId/order-queue')
export class AdminOrderQueueController {
  constructor(private readonly queue: OrderQueueService) {}

  @Get()
  state(@Param('siteId') siteId: string, @Req() req: AuthRequest) {
    return this.queue.state(siteId, req.owner)
  }

  @Put()
  configure(@Param('siteId') siteId: string, @Body() body: QueueConfigBody, @Req() req: AuthRequest) {
    return this.queue.configure(siteId, req.owner, body)
  }

  @Post('members')
  invite(@Param('siteId') siteId: string, @Body() body: QueueInviteBody, @Req() req: AuthRequest) {
    return this.queue.inviteByOwner(siteId, req.owner, body.phone)
  }

  @Delete('members/:memberId')
  remove(@Param('siteId') siteId: string, @Param('memberId') memberId: string, @Req() req: AuthRequest) {
    return this.queue.removeMember(siteId, req.owner, memberId)
  }

  @Post('test')
  test(@Param('siteId') siteId: string, @Req() req: AuthRequest) {
    return this.queue.sendTest(siteId, req.owner)
  }
}

const xml = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c] as string))

/**
 * Inbound texts to the platform number.
 *
 * Twilio console → Phone Numbers → the number → Messaging → "A message comes in"
 *   Webhook, HTTP POST, {API}/v1/webhooks/twilio/sms
 * Twilio signs the URL exactly as entered there, so behind a proxy set
 * TWILIO_WEBHOOK_URL when it differs from PUBLIC_BASE_URL.
 */
@ApiTags('webhooks')
@Controller('v1/webhooks/twilio')
export class TwilioWebhookController {
  constructor(private readonly queue: OrderQueueService, private readonly sms: SmsService) {}

  @Post('sms')
  @HttpCode(200)
  @Header('Content-Type', 'text/xml')
  async inbound(@Req() req: Request, @Headers('x-twilio-signature') signature?: string) {
    const params = (req.body ?? {}) as Record<string, string>
    const url = process.env.TWILIO_WEBHOOK_URL || `${(process.env.PUBLIC_BASE_URL || '').replace(/\/$/, '')}/v1/webhooks/twilio/sms`
    if (!this.sms.verifySignature(url, params, signature)) throw new ForbiddenException('Signature check failed')
    const reply = await this.queue.handleInbound(params.From ?? '', params.Body ?? '')
    return reply ? `<Response><Message>${xml(reply)}</Message></Response>` : '<Response/>'
  }
}
