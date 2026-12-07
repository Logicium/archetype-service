import 'dotenv/config'
import { NestFactory } from '@nestjs/core'
import { ValidationPipe } from '@nestjs/common'
import { NestExpressApplication } from '@nestjs/platform-express'
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger'
import { MikroORM } from '@mikro-orm/core'
import helmet from 'helmet'
import * as cookieParser from 'cookie-parser'
import { AppModule } from './app.module'
import { SitesService } from './sites/sites.service'

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true })

  // Ensure the dedicated Postgres schema exists before any query runs.
  // Lets us safely share a database with sibling services (e.g. apotome-labs).
  const orm = app.get(MikroORM)
  const schema = process.env.DB_SCHEMA || 'archetype'
  await orm.em.getConnection().execute(`CREATE SCHEMA IF NOT EXISTS "${schema}"`)

  // Idempotent column adds for entity fields introduced after initial schema
  // create. Cheap on every boot, avoids needing a full migration runner.
  await orm.em.getConnection().execute(`
    ALTER TABLE "${schema}"."site" ADD COLUMN IF NOT EXISTS "screenshot_url" varchar(255) NULL;
    ALTER TABLE "${schema}"."site" ADD COLUMN IF NOT EXISTS "screenshot_captured_at" timestamptz NULL;
    ALTER TABLE "${schema}"."site" ADD COLUMN IF NOT EXISTS "screenshot_source_url" varchar(255) NULL;
    ALTER TABLE "${schema}"."site" ADD COLUMN IF NOT EXISTS "auto_update" boolean NOT NULL DEFAULT true;
    ALTER TABLE "${schema}"."site" ADD COLUMN IF NOT EXISTS "last_auto_update_at" timestamptz NULL;
    ALTER TABLE "${schema}"."owner" ADD COLUMN IF NOT EXISTS "stripe_account_id" varchar(255) NULL;
    ALTER TABLE "${schema}"."owner" ADD COLUMN IF NOT EXISTS "stripe_charges_enabled" boolean NOT NULL DEFAULT false;
    ALTER TABLE "${schema}"."owner" ADD COLUMN IF NOT EXISTS "stripe_payouts_enabled" boolean NOT NULL DEFAULT false;
    ALTER TABLE "${schema}"."owner" ADD COLUMN IF NOT EXISTS "stripe_details_submitted" boolean NOT NULL DEFAULT false;
    ALTER TABLE "${schema}"."owner" ADD COLUMN IF NOT EXISTS "plaid_item_id" varchar(255) NULL;
    ALTER TABLE "${schema}"."owner" ADD COLUMN IF NOT EXISTS "bank_name" varchar(255) NULL;
    ALTER TABLE "${schema}"."owner" ADD COLUMN IF NOT EXISTS "bank_mask" varchar(255) NULL;
    ALTER TABLE "${schema}"."shop_order" ADD COLUMN IF NOT EXISTS "stripe_session_id" varchar(255) NULL;
    ALTER TABLE "${schema}"."shop_order" ADD COLUMN IF NOT EXISTS "stripe_payment_intent_id" varchar(255) NULL;
    ALTER TABLE "${schema}"."site" ADD COLUMN IF NOT EXISTS "pos_provider" varchar(32) NULL;
    ALTER TABLE "${schema}"."site" ADD COLUMN IF NOT EXISTS "pos_merchant_id" varchar(255) NULL;
    ALTER TABLE "${schema}"."site" ADD COLUMN IF NOT EXISTS "pos_merchant_name" varchar(255) NULL;
    ALTER TABLE "${schema}"."site" ADD COLUMN IF NOT EXISTS "pos_access_token" text NULL;
    ALTER TABLE "${schema}"."site" ADD COLUMN IF NOT EXISTS "pos_refresh_token" text NULL;
    ALTER TABLE "${schema}"."site" ADD COLUMN IF NOT EXISTS "pos_access_token_expires_at" timestamptz NULL;
    ALTER TABLE "${schema}"."site" ADD COLUMN IF NOT EXISTS "pos_refresh_token_expires_at" timestamptz NULL;
    ALTER TABLE "${schema}"."site" ADD COLUMN IF NOT EXISTS "pos_connected_at" timestamptz NULL;
    ALTER TABLE "${schema}"."site" ADD COLUMN IF NOT EXISTS "pos_config" jsonb NULL;
    ALTER TABLE "${schema}"."meal_order" ADD COLUMN IF NOT EXISTS "pos_order_id" varchar(255) NULL;
    ALTER TABLE "${schema}"."meal_order" ADD COLUMN IF NOT EXISTS "pos_synced_at" timestamptz NULL;
    ALTER TABLE "${schema}"."meal_order" ADD COLUMN IF NOT EXISTS "pos_sync_error" text NULL;
    ALTER TABLE "${schema}"."meal_order" ADD COLUMN IF NOT EXISTS "payment_status" varchar(16) NOT NULL DEFAULT 'unpaid';
    ALTER TABLE "${schema}"."meal_order" ADD COLUMN IF NOT EXISTS "stripe_session_id" varchar(255) NULL;
    ALTER TABLE "${schema}"."meal_order" ADD COLUMN IF NOT EXISTS "stripe_payment_intent_id" varchar(255) NULL;
    ALTER TABLE "${schema}"."product" ADD COLUMN IF NOT EXISTS "category" varchar(160) NULL;
    ALTER TABLE "${schema}"."owner" ADD COLUMN IF NOT EXISTS "payment_provider" varchar(16) NULL;
    ALTER TABLE "${schema}"."owner" ADD COLUMN IF NOT EXISTS "square_merchant_id" varchar(255) NULL;
    ALTER TABLE "${schema}"."owner" ADD COLUMN IF NOT EXISTS "square_merchant_name" varchar(255) NULL;
    ALTER TABLE "${schema}"."owner" ADD COLUMN IF NOT EXISTS "square_location_id" varchar(255) NULL;
    ALTER TABLE "${schema}"."owner" ADD COLUMN IF NOT EXISTS "square_access_token" text NULL;
    ALTER TABLE "${schema}"."owner" ADD COLUMN IF NOT EXISTS "square_refresh_token" text NULL;
    ALTER TABLE "${schema}"."owner" ADD COLUMN IF NOT EXISTS "square_access_token_expires_at" timestamptz NULL;
    ALTER TABLE "${schema}"."owner" ADD COLUMN IF NOT EXISTS "square_connected_at" timestamptz NULL;
    ALTER TABLE "${schema}"."shop_order" ADD COLUMN IF NOT EXISTS "square_order_id" varchar(255) NULL;
    ALTER TABLE "${schema}"."shop_order" ADD COLUMN IF NOT EXISTS "square_payment_id" varchar(255) NULL;
    ALTER TABLE "${schema}"."meal_order" ADD COLUMN IF NOT EXISTS "square_order_id" varchar(255) NULL;
    ALTER TABLE "${schema}"."meal_order" ADD COLUMN IF NOT EXISTS "square_payment_id" varchar(255) NULL;
    ALTER TABLE "${schema}"."shop_order" ADD COLUMN IF NOT EXISTS "fulfillment_status" varchar(32) NOT NULL DEFAULT 'received';
    ALTER TABLE "${schema}"."shop_order" ADD COLUMN IF NOT EXISTS "tracking_number" varchar(255) NULL;
    ALTER TABLE "${schema}"."shop_order" ADD COLUMN IF NOT EXISTS "tracking_carrier" varchar(255) NULL;
    ALTER TABLE "${schema}"."shop_order" ADD COLUMN IF NOT EXISTS "tracking_url" varchar(1000) NULL;
    ALTER TABLE "${schema}"."shop_order" ADD COLUMN IF NOT EXISTS "fulfillment_note" text NULL;
    ALTER TABLE "${schema}"."shop_order" ADD COLUMN IF NOT EXISTS "fulfillment_history" jsonb NULL;
    ALTER TABLE "${schema}"."shop_order" ADD COLUMN IF NOT EXISTS "fulfillment_updated_at" timestamptz NULL;
    ALTER TABLE "${schema}"."meal_order" ADD COLUMN IF NOT EXISTS "fulfillment" varchar(16) NOT NULL DEFAULT 'pickup';
    ALTER TABLE "${schema}"."meal_order" ADD COLUMN IF NOT EXISTS "delivery_address" jsonb NULL;
    ALTER TABLE "${schema}"."meal_order" ADD COLUMN IF NOT EXISTS "delivery_fee_cents" int NOT NULL DEFAULT 0;
    ALTER TABLE "${schema}"."site" ADD COLUMN IF NOT EXISTS "order_queue_enabled" boolean NOT NULL DEFAULT false;
    ALTER TABLE "${schema}"."site" ADD COLUMN IF NOT EXISTS "order_queue_code" varchar(16) NULL;
    CREATE TABLE IF NOT EXISTS "${schema}"."order_queue_member" (
      "id" uuid NOT NULL PRIMARY KEY,
      "site_id" uuid NOT NULL,
      "phone" varchar(20) NOT NULL,
      "status" varchar(16) NOT NULL DEFAULT 'invited',
      "source" varchar(16) NOT NULL,
      "joined_at" timestamptz NULL,
      "left_at" timestamptz NULL,
      "last_order_text_at" timestamptz NULL,
      "last_error" text NULL,
      "created_at" timestamptz NOT NULL DEFAULT NOW(),
      "updated_at" timestamptz NOT NULL DEFAULT NOW(),
      CONSTRAINT "order_queue_member_site_phone_uq" UNIQUE ("site_id", "phone")
    );
    CREATE INDEX IF NOT EXISTS "order_queue_member_phone_idx" ON "${schema}"."order_queue_member" ("phone");
    CREATE TABLE IF NOT EXISTS "${schema}"."page_hit" (
      "id" uuid NOT NULL PRIMARY KEY,
      "site_id" uuid NOT NULL,
      "path" varchar(512) NOT NULL,
      "referrer_host" varchar(255) NULL,
      "device" varchar(16) NOT NULL,
      "visitor_hash" varchar(64) NOT NULL,
      "created_at" timestamptz NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS "page_hit_site_created_idx" ON "${schema}"."page_hit" ("site_id", "created_at");
    CREATE INDEX IF NOT EXISTS "page_hit_visitor_idx" ON "${schema}"."page_hit" ("visitor_hash");
  `)

  app.use(helmet({ contentSecurityPolicy: false }))
  app.use(cookieParser())

  // Image uploads from the admin panel send base64-encoded photos in JSON.
  // The default 100kb limit rejects anything larger than a thumbnail.
  app.useBodyParser('json', { limit: '25mb' })
  app.useBodyParser('urlencoded', { limit: '25mb', extended: true })

  // Dynamic CORS: always-allow envvar + every custom domain / vercel URL in
  // the sites table. Primed at boot so the first request does not pay for it.
  const sites = app.get(SitesService)
  await sites.refreshOrigins()
  const allowList = (process.env.CORS_ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean)
  app.enableCors({
    credentials: true,
    origin: async (origin, cb) => {
      if (!origin) return cb(null, true)
      // Allow all localhost origins regardless of port (local dev only).
      if (/^https?:\/\/localhost(:\d+)?$/.test(origin)) return cb(null, true)
      if (allowList.includes(origin)) return cb(null, true)
      // Always allow any Vercel preview/production URL regardless of DB state
      if (origin.endsWith('.vercel.app')) return cb(null, true)
      try {
        if (await sites.isSiteOrigin(origin.toLowerCase())) return cb(null, true)
      } catch (e) {
        // Never silently: a failure here blocks a real customer's domain, and
        // the old bare `catch {}` hid exactly that for every custom domain.
        console.error(`CORS origin lookup failed for ${origin}:`, e)
      }
      cb(new Error(`Origin not allowed: ${origin}`), false)
    },
  })

  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))

  const config = new DocumentBuilder()
    .setTitle('Apotome Archetype Service')
    .setDescription('Backend platform for the Apotome Archetypes program.')
    .setVersion('0.1.0')
    .build()
  SwaggerModule.setup('api/docs', app, SwaggerModule.createDocument(app, config))

  const port = parseInt(process.env.PORT || '3001', 10)
  await app.listen(port)
  console.log(`archetype-service listening on http://localhost:${port}`)
}
bootstrap()

