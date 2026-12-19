# VeriReturn

**VeriReturn** is a full-stack, multi-agent product returns verification platform connecting **Customers**, **Sellers**, **Delivery Partners**, and **Administrators**. It enforces a mandatory delivery-proof-backed return workflow with real-time live camera AI inspection, composite-indexed seller matching (**Agent CHECK**), 7-day auto-expiring delivery proofs, and a strict 3-stage **Authentication → Verification → Authorization** security model.

---

## Key Features

### Multi-Agent Workflow
- **Delivery Partner Panel**: Captures doorstep handover photos with Order ID, Customer ID, Customer Name, Phone Number, Email ID, and Product Name. Proofs are routed simultaneously to both the **Customer** and **Seller** dashboards and automatically deleted after **7 days** (return window expiry).
- **Customer Panel (Delivery-Only Returns)**:
  - Customers **cannot** manually create orders—returns can only be initiated by selecting an active delivered product uploaded by a delivery partner.
  - Mandatory return evidence: damage type (`internal` or `external`), product image upload, product video upload, and a **mandatory live camera detection test**.
  - **Agent 1 (Live Vision Scanner)**: Performs real-time bounding-box detection on the live camera feed (`gemini-3.5-flash-lite`) with optional real-time voice/video WebSocket streaming (`gemini-4-live`).
  - **Agent 2 (Triage Agent)**: Routes visible physical damage forward for return processing; tags cases with no visible external damage as `internal_or_software_damage` with **Human Manual Attention Needed**.
- **Agent CHECK (Central Seller-Matching Broker)**:
  - Matches `(phone_norm, email_norm, order_id_norm, product_name_norm)` using PostgreSQL **composite B-tree indexes** designed for high-scale seller/bill catalogs.
  - Routes return requests **exclusively** to the verified and authorized seller who owns the matching bill.
- **Seller Panel**:
  - Manages indexed customer bills and views active 7-day delivery proof cards alongside expired proof logs.
  - **Seller Review Agent**: Compares the original delivery handover photo against the customer's live camera return photo to produce one of four decisions:
    - `PHYSICAL_DAMAGE_VERIFIED`
    - `HUMAN_REVIEW_INTERNAL_OR_SOFTWARE`
    - `PRODUCT_MISMATCH`
    - `NO_DAMAGE_FOUND`
  - Sellers can manually approve refunds, approve replacements, request inspection, or reject returns scoped strictly to their own routed requests.
- **Admin Console**:
  - Reviews newly registered accounts (all start locked as `pending`).
  - Verifies, rejects, or suspends users, assigns custom role permissions, and inspects the authentication/authorization audit log.

---

## Tech Stack

| Layer | Technologies |
| --- | --- |
| **Frontend** | React 19, TypeScript, Vite 8, Tailwind CSS v4, Lucide React |
| **Backend** | Node.js, Express 4, WebSocket (`ws`), `tsx` |
| **Database** | Cloud SQL for PostgreSQL, Drizzle ORM, `pg` (`node-postgres` lazy pool) |
| **Authentication** | Firebase Authentication (Google Sign-In popup + `firebase-admin` ID token verification) + PostgreSQL-backed sessions for email/password & Admin passcode login |
| **AI Models** | `@google/genai` SDK — `gemini-3.5-flash-lite` (Interactions API, `thinking_level: 'minimal'`) & `gemini-4-live` (Live API `v1beta`) |

---

## Project Structure

```text
.
├── index.html
├── metadata.json
├── package.json
├── server.ts                          # Express + WebSocket entry point (port 3000)
├── server/
│   ├── gemini.ts                      # Gemini Interactions & Live API client wrappers
│   └── store.ts                       # Shared normalization, hashing, HMAC signing & constants
├── src/
│   ├── App.tsx                        # Auth gate, role router & 5s state sync polling
│   ├── types.ts                       # Shared TypeScript interfaces & permission unions
│   ├── lib/
│   │   ├── firebase.ts                # Client Firebase Auth (Google Sign-In + ID token helper)
│   │   └── firebase-admin.ts          # Server Firebase Admin ID token verifier
│   ├── middleware/
│   │   └── auth.ts                    # 3-stage requireAuth -> requireVerified -> requireAuthorize
│   ├── db/
│   │   ├── index.ts                   # Lazy pg.Pool using discrete SQL_* env vars
│   │   ├── drizzle.config.ts          # Drizzle Kit PostgreSQL config (uses SQL_ADMIN_*)
│   │   ├── schema.ts                  # 9 PostgreSQL tables & composite B-tree indexes
│   │   └── repository.ts              # Type-safe Drizzle queries & sanitized error layer
│   └── components/
│       ├── AuthView.tsx               # Google Sign-In, email/password, Admin login & profile completion
│       ├── VerificationGateView.tsx   # Lock screen for pending/rejected/suspended users
│       ├── AdminPanel.tsx             # User verification, permissions matrix & audit logs
│       ├── CustomerPanel.tsx          # Delivered order selection, media upload & live camera HUD
│       ├── DeliveryPanel.tsx          # Handover photo capture & dual customer/seller dispatch
│       ├── SellerPanel.tsx            # Bill registry, 7-day vault & return review actions
│       └── BrokerPanel.tsx            # Agent CHECK lookup & routing diagnostics view
├── data/
│   └── uploads/                       # Local uploaded product videos (served via HMAC-signed URLs)
└── firebase-applet-config.json        # Public Firebase client config (static JSON import)
```

---

## Database Schema (PostgreSQL + Drizzle)

All 9 tables live in the `public` schema:

1. **`users`** — Accounts (`id`, `uid` unique Firebase/local ID, `role`, `name`, `email`, `phone_number`, `verification_status`, `authorized`, `permissions` JSONB, seller metadata, `password_hash`).
2. **`sessions`** — Server-side 7-day opaque session tokens for email/password and Admin passcode logins.
3. **`sellers`** — Verified seller profiles linked to `users.id`.
4. **`orders`** — Seller bills and delivery-created orders with composite B-tree indexes for Agent CHECK:
   - `idx_orders_agent_check_full (phone_norm, email_norm, order_id_norm, product_name_norm)`
   - `idx_orders_agent_check_order (phone_norm, email_norm, order_id_norm)`
   - `idx_orders_customer_pk (phone_norm, email_norm)`
5. **`delivery_proofs`** — Active handover proof photos with `delivered_at`, `expires_at` (`+7 days`), indexed for seller, customer, delivery user, and expiry sweeps.
6. **`return_requests`** — Submitted returns including selected delivery proof snapshot, uploaded image/video metadata, live camera verification report, Agent 1/2 outputs, Agent CHECK report, and Seller Review decision.
7. **`expiry_logs`** — Audit trail of delivery proofs automatically purged after 7 days.
8. **`videos`** — Metadata for customer-uploaded videos (`owner_user_id`, `filename`, `mime_type`, `size_bytes`).
9. **`audit_logs`** — History of registrations, admin claim, verification decisions, suspensions, and permission changes.

---

## 3-Stage Security Model

Every protected REST endpoint and the `/api/live-cam` WebSocket execute three sequential gates:

1. **Authentication (`requireAuth` → `401 AUTH_REQUIRED`)**
   - JWT Bearer tokens are cryptographically verified via `adminAuth.verifyIdToken()`.
   - Email/password and Admin passcode logins use `scrypt` salted password hashes, timing-safe passcode comparison, and PostgreSQL-backed session tokens.
2. **Verification (`requireVerified` → `403 VERIFICATION_REQUIRED`)**
   - All newly registered non-admin accounts start strictly as `pending`, `authorized: false`, `permissions: []`.
   - Business data and routes remain blocked until an Admin approves the account.
3. **Authorization (`requireAuthorize` → `403 FORBIDDEN_ROLE` / `FORBIDDEN_PERMISSION`)**
   - Enforces both role and granular permission checks:
     - **Customer**: `orders:create` *(manual create blocked server-side)*, `media:upload`, `live_cam:use`, `returns:submit`, `broker:view`
     - **Seller**: `bills:manage`, `returns:resolve`, `proofs:view`, `broker:view`
     - **Delivery Partner**: `delivery:upload`, `proofs:view`
     - **Admin**: `users:verify`, `users:authorize`, `users:suspend`, `broker:view`
   - Additional ownership checks ensure customers can only return their own delivered proofs, Agent CHECK only routes to verified & authorized sellers, sellers can only resolve their own routed returns, and uploaded videos stream only through HMAC-signed URLs.

---

## API Reference

### Auth
| Method | Endpoint | Auth | Description |
| --- | --- | --- | --- |
| `POST` | `/api/auth/firebase-sync` | Firebase ID Token | Upserts Google Sign-In user in PostgreSQL & checks profile completeness |
| `GET` | `/api/auth/admin-status` | Public | Returns `{ adminClaimed, envPasscodeConfigured }` booleans |
| `POST` | `/api/auth/admin-setup` | Public (one-time) | Claims initial Admin account when `ADMIN_PASSCODE` is unset |
| `POST` | `/api/auth/admin-login` | Public | Signs in via `ADMIN_PASSCODE` env secret or Admin credentials |
| `POST` | `/api/auth/register` | Public | Creates pending Customer, Seller, or Delivery account |
| `POST` | `/api/auth/login` | Public | Authenticates email/password user for the matching role |
| `POST` | `/api/auth/logout` | `requireAuth` | Revokes active database session token |
| `GET` | `/api/state` | `requireAuth` | Returns role-scoped bootstrap state (empty for unverified users) |

### Admin
| Method | Endpoint | Permission | Description |
| --- | --- | --- | --- |
| `GET` | `/api/admin/users` | `users:verify` | Lists all accounts and auth audit logs |
| `PATCH` | `/api/admin/users/:id/verify` | `users:verify` | Verifies (creates seller profile if seller), rejects, or suspends user |
| `PATCH` | `/api/admin/users/:id/authorization` | `users:authorize` | Updates role, active status, and granular permissions |

### Core Operations & AI Agents
| Method | Endpoint | Permission | Description |
| --- | --- | --- | --- |
| `POST` | `/api/seller/bills` | `bills:manage` | Adds an indexed customer bill for Agent CHECK |
| `POST` | `/api/delivery-proofs` | `delivery:upload` | Saves handover photo & routes to both customer and seller (7-day TTL) |
| `POST` | `/api/uploads/video` | `media:upload` | Uploads raw product video (MP4/WebM/MOV, max 15 MB) |
| `GET` | `/api/media/:id?sig=...` | HMAC signature | Streams uploaded video via signed token |
| `POST` | `/api/agents/live-scan` | `live_cam:use` | Real-time bounding-box scan on a live camera frame |
| `POST` | `/api/agents/vision-detect` | `live_cam:use` | Full Agent 1 inspection + Agent 2 triage report |
| `POST` | `/api/agents/submit-return` | `returns:submit` | Validates delivery proof, uploads & live test, runs Agent CHECK & Seller Review |
| `PATCH` | `/api/returns/:id/resolve` | `returns:resolve` | Seller decision (`approve_refund`, `approve_replacement`, `request_inspection`, `reject_return`) |
| `WS` | `/api/live-cam?token=...` | Customer + `live_cam:use` | Real-time Gemini Live voice/video session |

---

## Environment Variables

Configure these in your environment / Secrets panel (never commit real secrets):

| Variable | Purpose |
| --- | --- |
| `GEMINI_API_KEY` | Server-side Gemini API key for Agent 1, Live API, and Seller Review Agent |
| `APP_URL` | Hosted application base URL |
| `ADMIN_PASSCODE` | Optional server-side Admin passcode (takes precedence over first-run Admin setup) |
| `SESSION_SECRET` | Recommended fixed secret used for HMAC-signing `/api/media/:id` video URLs |
| `SQL_HOST` | Cloud SQL Unix socket directory (runtime) |
| `SQL_DB_NAME` | PostgreSQL database name |
| `SQL_USER` / `SQL_PASSWORD` | Runtime database credentials (read/write only) |
| `SQL_ADMIN_USER` / `SQL_ADMIN_PASSWORD` | Development schema migration credentials (used by `src/db/drizzle.config.ts`) |

---

## Scripts

```bash
npm run dev     # Start Express + Vite development server on port 3000
npm run lint    # Run TypeScript type check (tsc --noEmit)
npm run build   # Build production frontend bundle into dist/
npm start       # Start production server (node --import tsx server.ts)
```

---

## Pre-Deployment Checklist

Before going live in production:
1. **Object Storage**: Move uploaded videos (`data/uploads/`) and base64 photos to durable cloud object storage (e.g., Cloud Storage or S3).
2. **Fixed `SESSION_SECRET`**: Set a persistent secret so HMAC-signed video links remain valid across restarts and instances.
3. **Distributed Rate Limiting**: Replace the in-memory auth rate limiter with a shared store for multi-instance scaling.
4. **Scheduled 7-Day Media Cleanup**: Pair the in-process expiry sweep with a scheduled job that also deletes expired files from object storage.
5. **Automated Identity Verification** *(optional)*: Add email/SMS OTP alongside manual Admin verification if desired.
6. **End-to-End Verification**: Run a complete live walkthrough (Admin verification → Seller bill → Delivery proof → Customer selection, uploads & live cam test → Agent CHECK match → Seller decision → 7-day expiry).
