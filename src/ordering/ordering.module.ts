import { Module } from '@nestjs/common'
import { MikroOrmModule } from '@mikro-orm/nestjs'
import { MenuItem } from '../entities/menu-item.entity'
import { MealOrder } from '../entities/meal-order.entity'
import { OrderQueueMember } from '../entities/order-queue-member.entity'
import { Site } from '../entities/site.entity'
import { AuthModule } from '../auth/auth.module'
import { PosModule } from '../pos/pos.module'
import { PaymentsModule } from '../payments/payments.module'
import { OrderingService } from './ordering.service'
import { AdminOrderingController, OrderingController } from './ordering.controller'
import { OrderQueueService } from './order-queue.service'
import { AdminOrderQueueController, OrderQueueController, TwilioWebhookController } from './order-queue.controller'

@Module({
  imports: [MikroOrmModule.forFeature([MenuItem, MealOrder, OrderQueueMember, Site]), AuthModule, PosModule, PaymentsModule],
  controllers: [OrderingController, AdminOrderingController, OrderQueueController, AdminOrderQueueController, TwilioWebhookController],
  providers: [OrderingService, OrderQueueService],
  exports: [OrderingService],
})
export class OrderingModule {}
