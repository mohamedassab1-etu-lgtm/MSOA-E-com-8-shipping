const crypto = require('crypto');
const { HttpError } = require('./errors');
const config = require('./config');
const { createRegistryClient } = require('./registryClient');
const { readCerts, createMtlsClient } = require('./mtlsClient');

const isUniqueConstraint = (e) => Boolean(e && e.code === 'DUPLICATE_ORDER');

function formatShipment(row) {
    return {
        id: row.id,
        orderId: row.order_id,
        address: {
            name: row.recipient_name,
            address: row.address,
            city: row.city
        },
        trackingNumber: row.tracking_number,
        status: row.status,
        createdAt: row.created_at,
        updatedAt: row.updated_at
    };
}

function normalizeAddress(rawAddress) {
    if (!rawAddress) return null;
    if (typeof rawAddress === 'string' && rawAddress.trim()) {
        return { name: 'Customer', address: rawAddress.trim(), city: '' };
    }
    if (typeof rawAddress === 'object') {
        const name = typeof rawAddress.name === 'string' ? rawAddress.name.trim() : 'Customer';
        const address = typeof rawAddress.address === 'string' ? rawAddress.address.trim() : '';
        const city = typeof rawAddress.city === 'string' ? rawAddress.city.trim() : '';
        if (address || city) return { name: name || 'Customer', address, city };
    }
    return null;
}

function defaultMtlsClient() {
    if (!config.mtls.enabled) return null;
    return createMtlsClient({ ...readCerts(config.mtls.certDir), timeoutMs: config.requestTimeoutMs });
}

function createShipmentService({
    repo,
    registryClient = createRegistryClient(),
    mtlsClient = defaultMtlsClient()
}) {
    async function requestJson(url, { method = 'GET', headers = {}, body } = {}) {
        let res;
        try {
            res = await fetch(url, {
                method,
                headers: { 'Content-Type': 'application/json', ...headers },
                body: body === undefined ? undefined : JSON.stringify(body),
                signal: AbortSignal.timeout(config.requestTimeoutMs)
            });
        } catch (_) {
            throw new HttpError(502, 'Upstream service unavailable');
        }
        let data = null;
        try { data = await res.json(); } catch (_) { /* no JSON body */ }
        return { ok: res.ok, status: res.status, data };
    }

    async function getOrdersUrl() {
        return registryClient.getServiceUrl('orders-service', config.ordersUrl);
    }

    async function ordersCall(subPath, authHeader, options = {}) {
        const headers = authHeader ? { Authorization: authHeader } : {};
        if (mtlsClient) {
            const url = `${config.mtls.ordersUrl}/internal/orders${subPath}`;
            return mtlsClient.requestJson(url, { ...options, headers });
        }
        const ordersUrl = await getOrdersUrl();
        return requestJson(`${ordersUrl}/api/orders${subPath}`, { ...options, headers });
    }

    async function fetchOrder(orderId, authHeader) {
        return ordersCall(`/${encodeURIComponent(orderId)}`, authHeader);
    }
    
    async function updateOrderStatus(orderId, status, authHeader) {
        return ordersCall(`/${encodeURIComponent(orderId)}/status`, authHeader, {
            method: 'PATCH',
            body: { status }
        });
    }


    /**
     * Creates a shipment in PREPARING status.
     * Returns { shipment, created } so callers know whether it was newly created or already existed.
     */
    async function createShipment({ orderId, userId, address }) {
        const shipmentId = `shipment-${crypto.randomUUID()}`;
        const trackingNumber = `MSOA-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
        const now = new Date().toISOString();

        try {
            await repo.insert({
                id: shipmentId,
                orderId,
                userId: userId || null,
                recipientName: address.name || 'Customer',
                address: address.address || '',
                city: address.city || '',
                trackingNumber,
                now
            });
            return { shipment: await repo.getById(shipmentId), created: true };
        } catch (e) {
            if (isUniqueConstraint(e)) {
                const existing = await repo.getByOrder(orderId);
                if (existing) return { shipment: existing, created: false };
            }
            throw e;
        }
    }

    /**
     * Used by the RabbitMQ consumer when a ShipmentRequested / PaymentSucceeded message arrives.
     * - Idempotent: if a shipment already exists for orderId, returns it without duplicating.
     * - Fetches authoritative customer/address from Orders Service.
     * - Falls back to payload address if testing standalone (e.g. Lab H3 Step 4 sample messages).
     */
    async function processShipmentRequest(payload) {
        const rawOrderId = payload?.orderId;
        const orderId = rawOrderId !== undefined && rawOrderId !== null ? String(rawOrderId).trim() : '';
        if (!orderId || orderId.length > 100) {
            const err = new Error('Invalid or missing orderId in message');
            err.permanent = true;
            throw err;
        }

        // Fast-path idempotency check
        const existing = await repo.getByOrder(orderId);
        if (existing) {
            return { shipment: existing, created: false, skipped: 'ALREADY_EXISTS' };
        }

        const fallbackAddress = normalizeAddress(payload.address || payload.customer);
        let userId = payload.userId || null;
        let resolvedAddress = null;

        try {
            const orderRes = await fetchOrder(orderId);
            if (orderRes.ok && orderRes.data) {
                const order = orderRes.data;
                if (order.status === 'CANCELLED') {
                    return { shipment: null, created: false, skipped: 'ORDER_CANCELLED' };
                }
                if (order.status && order.status !== 'PAID') {
                    // Payments may still be patching Orders to PAID; treat as transient so RabbitMQ retries
                    const err = new Error(`Order ${orderId} is not PAID yet (status: ${order.status})`);
                    err.transient = true;
                    throw err;
                }
                userId = order.userId || userId;
                resolvedAddress = normalizeAddress(order.customer) || fallbackAddress;
            } else if (orderRes.status === 404 && fallbackAddress) {
                // Standalone testing with sample payloads (e.g. orderId: 101, address: "Casablanca, Morocco")
                resolvedAddress = fallbackAddress;
            } else {
                const err = new Error(`Order ${orderId} not found in Orders service`);
                err.permanent = orderRes.status === 404;
                throw err;
            }
        } catch (err) {
            if (err.permanent || err.transient) throw err;
            // Orders service unreachable
            if (fallbackAddress) {
                resolvedAddress = fallbackAddress;
            } else {
                err.transient = true;
                throw err;
            }
        }

        if (!resolvedAddress) {
            const err = new Error(`No delivery address available for order ${orderId}`);
            err.permanent = true;
            throw err;
        }

        return createShipment({ orderId, userId, address: resolvedAddress });
    }

    return {
        requestJson,
        fetchOrder,
        updateOrderStatus,
        createShipment,
        processShipmentRequest,
        formatShipment
    };
}

module.exports = { createShipmentService, formatShipment, isUniqueConstraint };