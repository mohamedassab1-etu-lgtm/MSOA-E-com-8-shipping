# MSOA E-Commerce: API Contract

> Module: Microservices Architecture (MSOA), Master Data Science
> Document version: 1.0, 18 November 2026
> Group: 8
> Microservice: Shipping

---

## Shipping Service (port 8086)

| | |
|---|---|
| **Responsible** | `Assab Mohamed` |
| **Technology** | Node.js, Express 5, SQLite (`sqlite3`, WAL), `helmet`, `cors`, `jsonwebtoken`, `dotenv`; native `node:test` tests |
| **Responsibility** | Shipments, tracking numbers, delivery-status transitions kept consistent with the order |
| **Calls other services** | Orders (`GET` order, `PATCH` status) |
| **Called by** | Frontend, Orders (cancellation checks) |
| **Start** | `npm install`, create `.env`, `npm start`. Tests: `npm test` |

**Environment variables**

| Variable | Default | Description |
|---|---|---|
| `JWT_SECRET` | none, **required** (≥ 32 characters, otherwise the service refuses to start) | **Must be identical to the Auth service secret**, and therefore ≥ 32 characters too |
| `PORT` | `8086` | Listening port |
| `HOST` | `0.0.0.0` | Listening address |
| `ORDERS_URL` | `http://localhost:8084` | Orders base URL |
| `FRONTEND_ORIGIN` | `http://localhost:5173,http://127.0.0.1:5173` | Comma-separated CORS origins |

Timeout for calls to Orders: 5 s. JSON body limit: 10 kb.

**Authentication**: **all** `/api/shipments*` endpoints require `Authorization: Bearer <JWT>` signed by Auth (HS256). A user with role `ADMIN` can access every shipment; other users only see the shipments of orders they own.

**Shipment object**

```json
{
  "id": "shipment-0b1c6a52-3f4e-4c9a-8e7d-1a2b3c4d5e6f",
  "orderId": "5b3f2a1e-7c1d-4f08-9d0a-2f6c0f3e9a11",
  "address": { "name": "Demo Customer", "address": "123 Main Street", "city": "Casablanca" },
  "trackingNumber": "MSOA-9F3A1C7B20DE",
  "status": "PREPARING",
  "createdAt": "2026-11-12T10:16:05.000Z",
  "updatedAt": "2026-11-12T10:16:05.000Z"
}
```

`trackingNumber` format: `MSOA-` followed by 12 uppercase hexadecimal characters. `status` is one of `PREPARING`, `SHIPPED`, `IN_TRANSIT`, `DELIVERED`, `CANCELLED`.

**Authentication errors** (all `/api/shipments*` endpoints)

| Status | Body | When |
|---|---|---|
| **401 Unauthorized** | `{ "message": "Unauthorized" }` | Header missing or not `Bearer <token>` |
| **401 Unauthorized** | `{ "message": "Invalid or expired token" }` | Bad signature or expired token |

**Other errors** (all endpoints)

| Status | Body | When |
|---|---|---|
| **400 Bad Request** | `{ "message": "Malformed JSON body." }` | Malformed JSON |
| **413 Payload Too Large** | `{ "message": "Payload too large." }` | Body above 10 kb |
| **404 Not Found** | `{ "message": "Not found" }` | Unknown route |
| **500 Internal Server Error** | `{ "message": "Internal server error" }` | Unexpected error |

### 7.1 `GET /health`

| Status | Body |
|---|---|
| **200 OK** | `{ "status": "ok", "service": "shipping" }` |

### 7.2 `GET /api/shipments`

Lists shipments (maximum 500, newest first): all of them for an `ADMIN`, only the caller's own shipments otherwise.

| Status | Body | When |
|---|---|---|
| **200 OK** | `[ { Shipment }, ... ]` (empty array if none) | Valid token |
| **401** | see authentication errors | |

### 7.3 `GET /api/shipments/order/{orderId}`

Shipment of one order. Used by the frontend tracking component (it treats `404` as "no shipment yet").

| Status | Body | When |
|---|---|---|
| **200 OK** | `{ Shipment }` | Found and the caller may access it |
| **404 Not Found** | `{ "message": "Shipment not found" }` | No shipment for this order, **or** the shipment belongs to another user (same answer on purpose) |
| **401** | see authentication errors | |

### 7.4 `POST /api/shipments`

Creates the shipment of a **paid** order. The delivery address and recipient are read **from the order** in Orders (the `address` object sent by the frontend is accepted but ignored). The caller's `Authorization` header is forwarded to Orders.

**Request body**

```json
{
  "orderId": "5b3f2a1e-7c1d-4f08-9d0a-2f6c0f3e9a11",
  "address": { "name": "Demo Customer", "address": "123 Main Street", "city": "Casablanca" }
}
```

Only `orderId` is used.

| Status | Body | When |
|---|---|---|
| **201 Created** | `{ Shipment }` with `status: "PREPARING"` | Shipment created |
| **400 Bad Request** | `{ "message": "orderId is required" }` | `orderId` missing, not a string, or longer than 100 chars |
| **400 Bad Request** | `{ "message": "Cannot ship order in status: PENDING_PAYMENT" }` | Order is not `PAID` |
| **404 Not Found** | `{ "message": "Order not found" }` | Orders did not return the order |
| **409 Conflict** | `{ "message": "Shipment already exists for this order" }` | A shipment already exists (unique `order_id`) |
| **502 Bad Gateway** | `{ "message": "Upstream service unavailable" }` | Orders unreachable / timeout |
| **401** | see authentication errors | |

### 7.5 `PATCH /api/shipments/{id}/status`

Moves the shipment to the next delivery status. Allowed transitions only: `PREPARING → SHIPPED → IN_TRANSIT → DELIVERED`.

For `SHIPPED` and `DELIVERED`, Shipping **also updates the order** in Orders (`PATCH /api/orders/{orderId}/status`). If that update fails, the shipment change is **rolled back**. The update is a compare-and-set on the previous status (protection against concurrent updates).

**Request body**

```json
{ "status": "SHIPPED" }
```

| Status | Body | When |
|---|---|---|
| **200 OK** | `{ Shipment }` with the new status and updated `updatedAt` | Transition done (and order synchronised if needed) |
| **400 Bad Request** | `{ "message": "Invalid transition: PREPARING → DELIVERED" }` | Transition not allowed, or `status` missing / not a string |
| **404 Not Found** | `{ "message": "Shipment not found" }` | Unknown shipment, or not accessible to the caller |
| **409 Conflict** | `{ "message": "Shipment status changed concurrently, please retry" }` | Concurrent modification |
| **409 Conflict** | `{ "message": "Failed to sync status with Orders Service. Transition rolled back." }` | Orders answered `409` (e.g. invalid order transition); shipment rolled back |
| **502 Bad Gateway** | `{ "message": "Failed to sync status with Orders Service. Transition rolled back." }` | Orders unreachable or answered another error; shipment rolled back |
| **401** | see authentication errors | |

The `IN_TRANSIT` transition is **not** synchronised with Orders (the order stays `SHIPPED`).

---
