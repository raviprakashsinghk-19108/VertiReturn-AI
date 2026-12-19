import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';
import type {
  AgentCheckReport,
  BrokerSellerQuery,
  CustomerTriageResult,
  DeliveryAiVerification,
  Permission,
  ReturnRequest,
  SellerReviewResult,
  VisionDetectionResult,
} from '../types.ts';

export const users = pgTable(
  'users',
  {
    id: text('id').primaryKey(),
    uid: text('uid').notNull().unique(), // Firebase Auth UID or local:<id>
    role: text('role').notNull(), // 'customer' | 'seller' | 'delivery' | 'admin'
    name: text('name').notNull(),
    email: text('email').notNull().unique(),
    phoneNumber: text('phone_number').notNull().default(''),
    verificationStatus: text('verification_status').notNull().default('pending'),
    authorized: boolean('authorized').notNull().default(false),
    permissions: jsonb('permissions').$type<Permission[]>().notNull().default([]),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    verifiedBy: text('verified_by'),
    verificationNote: text('verification_note'),
    customerId: text('customer_id'),
    sellerId: text('seller_id'),
    storeName: text('store_name'),
    category: text('category'),
    city: text('city'),
    passwordHash: text('password_hash').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_users_phone_email').on(table.phoneNumber, table.email)],
);

export const sessions = pgTable(
  'sessions',
  {
    token: text('token').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_sessions_user').on(table.userId), index('idx_sessions_expires').on(table.expiresAt)],
);

export const sellers = pgTable(
  'sellers',
  {
    id: text('id').primaryKey(),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    category: text('category').notNull(),
    city: text('city').notNull(),
    agentName: text('agent_name').notNull(),
    contactEmail: text('contact_email').notNull(),
    phoneNumber: text('phone_number').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_sellers_owner').on(table.ownerUserId)],
);

export const orders = pgTable(
  'orders',
  {
    id: text('id').primaryKey(),
    billId: text('bill_id').notNull(),
    orderId: text('order_id').notNull(),
    customerId: text('customer_id').notNull(),
    customerUserId: text('customer_user_id').references(() => users.id, { onDelete: 'set null' }),
    customerName: text('customer_name').notNull(),
    phoneNumber: text('phone_number').notNull(),
    phoneNorm: text('phone_norm').notNull(),
    email: text('email').notNull(),
    emailNorm: text('email_norm').notNull(),
    orderIdNorm: text('order_id_norm').notNull(),
    productName: text('product_name').notNull(),
    productNameNorm: text('product_name_norm').notNull(),
    productCategory: text('product_category').notNull(),
    productDetails: text('product_details').notNull(),
    sellerId: text('seller_id').references(() => sellers.id, { onDelete: 'set null' }),
    orderValueInr: integer('order_value_inr').notNull().default(0),
    listedBy: text('listed_by').notNull(),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_orders_agent_check_full').on(
      table.phoneNorm,
      table.emailNorm,
      table.orderIdNorm,
      table.productNameNorm,
    ),
    index('idx_orders_agent_check_order').on(table.phoneNorm, table.emailNorm, table.orderIdNorm),
    index('idx_orders_customer_pk').on(table.phoneNorm, table.emailNorm),
    index('idx_orders_seller').on(table.sellerId),
  ],
);

export const deliveryProofs = pgTable(
  'delivery_proofs',
  {
    id: text('id').primaryKey(),
    orderId: text('order_id').notNull(),
    billId: text('bill_id'),
    customerId: text('customer_id').notNull(),
    customerUserId: text('customer_user_id').references(() => users.id, { onDelete: 'set null' }),
    customerName: text('customer_name').notNull(),
    phoneNumber: text('phone_number').notNull(),
    phoneNorm: text('phone_norm').notNull(),
    email: text('email').notNull(),
    emailNorm: text('email_norm').notNull(),
    sellerId: text('seller_id')
      .notNull()
      .references(() => sellers.id, { onDelete: 'cascade' }),
    sellerName: text('seller_name'),
    deliveryUserId: text('delivery_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    productName: text('product_name').notNull(),
    photoDataUrl: text('photo_data_url').notNull(),
    photo2DataUrl: text('photo2_data_url'),
    deliveryVideoId: text('delivery_video_id'),
    deliveryVideoUrl: text('delivery_video_url'),
    deliveryAgentName: text('delivery_agent_name').notNull(),
    notes: text('notes').notNull().default(''),
    aiDeliveryStatus: jsonb('ai_delivery_status').$type<DeliveryAiVerification>(),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    index('idx_proofs_seller').on(table.sellerId),
    index('idx_proofs_delivery_user').on(table.deliveryUserId),
    index('idx_proofs_customer_pk').on(table.phoneNorm, table.emailNorm),
    index('idx_proofs_expires_at').on(table.expiresAt),
  ],
);

export const returnRequests = pgTable(
  'return_requests',
  {
    id: text('id').primaryKey(),
    orderId: text('order_id').notNull(),
    customerId: text('customer_id').notNull(),
    customerUserId: text('customer_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    customerName: text('customer_name').notNull(),
    phoneNumber: text('phone_number').notNull(),
    phoneNorm: text('phone_norm').notNull(),
    email: text('email').notNull(),
    emailNorm: text('email_norm').notNull(),
    productName: text('product_name').notNull(),
    productCategory: text('product_category').notNull(),
    claimedDamageType: text('claimed_damage_type').notNull(),
    customerNote: text('customer_note').notNull().default(''),
    uploadedImageDataUrl: text('uploaded_image_data_url').notNull(),
    uploadedVideoId: text('uploaded_video_id').notNull(),
    uploadedVideoUrl: text('uploaded_video_url').notNull(),
    liveCamVerified: boolean('live_cam_verified').notNull().default(true),
    liveCamScanCount: integer('live_cam_scan_count').notNull().default(1),
    returnPhotoDataUrl: text('return_photo_data_url').notNull(),
    visionDetection: jsonb('vision_detection').$type<VisionDetectionResult>().notNull(),
    customerTriage: jsonb('customer_triage').$type<CustomerTriageResult>().notNull(),
    brokerValidationPassed: boolean('broker_validation_passed').notNull().default(true),
    brokerMissingFields: jsonb('broker_missing_fields').$type<string[]>().notNull().default([]),
    agentCheck: jsonb('agent_check').$type<AgentCheckReport>(),
    brokerQueries: jsonb('broker_queries').$type<BrokerSellerQuery[]>().notNull().default([]),
    matchedSellerId: text('matched_seller_id').references(() => sellers.id, { onDelete: 'set null' }),
    matchedSellerName: text('matched_seller_name'),
    matchedBillId: text('matched_bill_id'),
    deliveryProofSnapshot: jsonb('delivery_proof_snapshot').$type<
      ReturnRequest['deliveryProofSnapshot']
    >(),
    sellerReview: jsonb('seller_review').$type<SellerReviewResult | null>(),
    status: text('status').notNull(),
    sellerOverrideNote: text('seller_override_note'),
    sellerOverrideAction: text('seller_override_action'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_returns_matched_seller').on(table.matchedSellerId),
    index('idx_returns_customer_user').on(table.customerUserId),
    index('idx_returns_customer_pk').on(table.phoneNorm, table.emailNorm),
  ],
);

export const expiryLogs = pgTable(
  'expiry_logs',
  {
    id: text('id').primaryKey(),
    proofId: text('proof_id').notNull(),
    orderId: text('order_id').notNull(),
    sellerId: text('seller_id').notNull(),
    customerId: text('customer_id').notNull(),
    productName: text('product_name').notNull(),
    reason: text('reason').notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_expiry_seller').on(table.sellerId)],
);

export const videos = pgTable(
  'videos',
  {
    id: text('id').primaryKey(),
    filename: text('filename').notNull(),
    mimeType: text('mime_type').notNull(),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    sizeBytes: integer('size_bytes').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_videos_owner').on(table.ownerUserId)],
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: text('id').primaryKey(),
    targetUserId: text('target_user_id').notNull(),
    targetEmail: text('target_email').notNull(),
    actorUserId: text('actor_user_id').notNull(),
    actorEmail: text('actor_email').notNull(),
    action: text('action').notNull(),
    details: text('details').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_audit_created_at').on(table.createdAt)],
);

export const adminAgentSettings = pgTable('admin_agent_settings', {
  id: text('id').primaryKey(), // 'default'
  autoApproveEnabled: boolean('auto_approve_enabled').notNull().default(true),
  updatedBy: text('updated_by').notNull().default('system'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});
