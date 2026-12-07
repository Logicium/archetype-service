import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator'
import { Type } from 'class-transformer'
import type { Request } from 'express'
import { ShopService } from './shop.service'
import type { ShopConfig } from '../entities/site.entity'
import type { FulfillmentStatus, FulfillmentType, ShippingAddress } from '../entities/shop-order.entity'
import { JwtAuthGuard, AuthRequest } from '../auth/jwt.guard'

class ShopOrderItemBody {
  @IsString() productId!: string
  @IsInt() @Min(1) quantity!: number
}

class ShippingAddressBody {
  @IsString() @MaxLength(200) line1!: string
  @IsOptional() @IsString() @MaxLength(200) line2?: string
  @IsString() @MaxLength(120) city!: string
  @IsOptional() @IsString() @MaxLength(120) region?: string
  @IsString() @MaxLength(20) postalCode!: string
  @IsString() @MaxLength(80) country!: string
}

class CreateShopOrderBody {
  @IsString() siteSlug!: string
  @IsString() @MaxLength(200) name!: string
  @IsEmail() email!: string
  @IsOptional() @IsString() @MaxLength(50) phone?: string
  @IsOptional() @IsString() @MaxLength(2000) notes?: string
  @IsIn(['pickup', 'shipping']) fulfillment!: FulfillmentType
  @IsOptional() @ValidateNested() @Type(() => ShippingAddressBody) shippingAddress?: ShippingAddress
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => ShopOrderItemBody)
  items!: ShopOrderItemBody[]
  /** "/order" from the checkout page: the payment provider returns to the order status page. */
  @IsOptional() @IsString() @MaxLength(200) returnPath?: string
}

@ApiTags('shop')
@Controller('v1/shop')
export class ShopController {
  constructor(private readonly shop: ShopService) {}

  /** GET /v1/shop/products?siteSlug=... */
  @Get('products')
  listProducts(@Query('siteSlug') siteSlug: string) {
    return this.shop.listPublicProducts(siteSlug)
  }

  @Post('orders')
  createOrder(@Body() body: CreateShopOrderBody) {
    return this.shop.createOrder(body)
  }

  /** Create a pending order + Stripe Checkout session (destination charge to the site owner). */
  @Post('checkout')
  checkout(@Body() body: CreateShopOrderBody, @Req() req: Request) {
    const origin = (req.headers.origin as string | undefined) || (req.headers.referer as string | undefined)
    return this.shop.createCheckoutSession(body, origin)
  }

  /** Confirm payment on the storefront success redirect (verifies with Stripe). */
  @Post('orders/:id/confirm')
  confirm(@Param('id') id: string) {
    return this.shop.confirmCheckout(id)
  }

  @Get('orders/:id')
  getOrder(@Param('id') id: string) {
    return this.shop.getPublicOrder(id)
  }
}

class ProductBody {
  @IsString() @MaxLength(80) sku!: string
  @IsString() @MaxLength(200) name!: string
  @IsOptional() @IsString() @MaxLength(4000) description?: string
  @IsInt() @Min(0) priceCents!: number
  @IsOptional() @IsString() @MaxLength(10) currency?: string
  @IsOptional() @IsString() @MaxLength(1000) imageUrl?: string
  @IsOptional() @IsString() @MaxLength(160) category?: string
  @IsOptional() @IsInt() @Min(-1) inventory?: number
  @IsOptional() @IsBoolean() active?: boolean
  @IsOptional() @IsInt() sortOrder?: number
}

class ProductPatchBody {
  @IsOptional() @IsString() @MaxLength(80) sku?: string
  @IsOptional() @IsString() @MaxLength(200) name?: string
  @IsOptional() @IsString() @MaxLength(4000) description?: string
  @IsOptional() @IsInt() @Min(0) priceCents?: number
  @IsOptional() @IsString() @MaxLength(10) currency?: string
  @IsOptional() @IsString() @MaxLength(1000) imageUrl?: string
  @IsOptional() @IsString() @MaxLength(160) category?: string
  @IsOptional() @IsInt() @Min(-1) inventory?: number
  @IsOptional() @IsBoolean() active?: boolean
  @IsOptional() @IsInt() sortOrder?: number
}

class UpdateShopConfigBody {
  @IsOptional() @IsObject() config?: ShopConfig | null
}

class ImportParseBody {
  @IsString() @MaxLength(260) filename!: string
  /** The spreadsheet itself, base64 (the JSON body limit is 25 MB). */
  @IsString() base64!: string
}

class ImportProductsBody {
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => ProductBody)
  products!: ProductBody[]
  /** Overwrite products whose SKU already exists (default: skip them). */
  @IsOptional() @IsBoolean() updateExisting?: boolean
}

class UpdateOrderStatusBody {
  @IsIn(['pending', 'paid', 'fulfilled', 'cancelled']) status!: 'pending' | 'paid' | 'fulfilled' | 'cancelled'
}

class UpdateFulfillmentBody {
  @IsIn(['received', 'label_printed', 'shipped', 'delivered', 'ready_for_pickup', 'picked_up'])
  status!: FulfillmentStatus
  @IsOptional() @IsString() @MaxLength(120) trackingNumber?: string
  @IsOptional() @IsString() @MaxLength(80) trackingCarrier?: string
  @IsOptional() @IsString() @MaxLength(1000) trackingUrl?: string
  /** Optional message to the customer for this step. */
  @IsOptional() @IsString() @MaxLength(1000) note?: string
  /** Email the customer about this step. Default true. */
  @IsOptional() @IsBoolean() notify?: boolean
}

@ApiTags('admin:shop')
@UseGuards(JwtAuthGuard)
@Controller('v1/admin/sites/:siteId')
export class AdminShopController {
  constructor(private readonly shop: ShopService) {}

  @Get('products')
  listProducts(@Param('siteId') siteId: string, @Req() req: AuthRequest) {
    return this.shop.listForSite(siteId, req.owner)
  }

  @Post('products')
  createProduct(@Param('siteId') siteId: string, @Body() body: ProductBody, @Req() req: AuthRequest) {
    return this.shop.createProduct(siteId, req.owner, body)
  }

  @Patch('products/:productId')
  updateProduct(
    @Param('siteId') siteId: string,
    @Param('productId') productId: string,
    @Body() body: ProductPatchBody,
    @Req() req: AuthRequest,
  ) {
    return this.shop.updateProduct(siteId, req.owner, productId, body)
  }

  @Delete('products/:productId')
  deleteProduct(@Param('siteId') siteId: string, @Param('productId') productId: string, @Req() req: AuthRequest) {
    return this.shop.deleteProduct(siteId, req.owner, productId)
  }

  /** Step 1 of a spreadsheet import: the file as rows, nothing written yet. */
  @Post('products/import/parse')
  parseImport(@Param('siteId') siteId: string, @Body() body: ImportParseBody, @Req() req: AuthRequest) {
    return this.shop.parseImport(siteId, req.owner, body.filename, body.base64)
  }

  /** Step 2: the mapped products, created or updated by SKU in one go. */
  @Post('products/import')
  importProducts(@Param('siteId') siteId: string, @Body() body: ImportProductsBody, @Req() req: AuthRequest) {
    return this.shop.importProducts(siteId, req.owner, body.products, body.updateExisting === true)
  }

  @Get('shop-orders')
  listOrders(@Param('siteId') siteId: string, @Req() req: AuthRequest) {
    return this.shop.listOrders(siteId, req.owner)
  }

  @Patch('shop-orders/:orderId')
  updateOrder(
    @Param('siteId') siteId: string,
    @Param('orderId') orderId: string,
    @Body() body: UpdateOrderStatusBody,
    @Req() req: AuthRequest,
  ) {
    return this.shop.updateOrderStatus(siteId, req.owner, orderId, body.status)
  }

  /** Advance the fulfillment tracker one step (and email the customer). */
  @Patch('shop-orders/:orderId/fulfillment')
  updateFulfillment(
    @Param('siteId') siteId: string,
    @Param('orderId') orderId: string,
    @Body() body: UpdateFulfillmentBody,
    @Req() req: AuthRequest,
  ) {
    return this.shop.updateFulfillment(siteId, req.owner, orderId, body)
  }

  @Get('shop-config')
  getConfig(@Param('siteId') siteId: string, @Req() req: AuthRequest) {
    return this.shop.getShopConfig(siteId, req.owner)
  }

  @Put('shop-config')
  updateConfig(@Param('siteId') siteId: string, @Body() body: UpdateShopConfigBody, @Req() req: AuthRequest) {
    return this.shop.updateShopConfig(siteId, req.owner, body.config ?? null)
  }
}
