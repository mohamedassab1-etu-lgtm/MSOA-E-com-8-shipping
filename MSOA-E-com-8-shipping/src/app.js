const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const jwt = require('jsonwebtoken');
const { HttpError } = require('./errors');
const config = require('./config');
const { createShipmentService } = require('./shipmentService');
const { burnCpu } = require('./loadTest');

function createApp({ repo, shipmentService: providedService, consumer } = {}) {
    const shipmentService = providedService || createShipmentService({ repo });
    const { fetchOrder, updateOrderStatus, createShipment, formatShipment } = shipmentService;

    const app = express();
    app.use(helmet());
    app.use(cors({ origin: config.allowedOrigins, allowedHeaders: ['Content-Type', 'Authorization'] }));
    app.use(express.json({ limit: '10kb' }));

    const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

    const TRANSITIONS = {
        PREPARING: ['SHIPPED', 'CANCELLED'],
        SHIPPED: ['IN_TRANSIT'],
        IN_TRANSIT: ['DELIVERED'],
        DELIVERED: [],
        CANCELLED: []
    };
    const SYNCED_TO_ORDER = ['SHIPPED', 'DELIVERED'];

    const authenticateUser = (req, res, next) => {
        const [scheme, token] = (req.headers.authorization || '').split(' ');
        if (scheme !== 'Bearer' || !token) return res.status(401).json({ message: 'Unauthorized' });
        try {
            const payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
            // Support both Auth service's `sub` claim and test tokens using `id`
            req.user = { ...payload, id: payload.id || payload.sub };
            next();
        } catch (_) {
            res.status(401).json({ message: 'Invalid or expired token' });
        }
    };

    const isAdmin = (req) => req.user && req.user.role === 'ADMIN';

    async function canAccessShipment(req, shipment) {
        if (isAdmin(req)) return true;
        if (shipment.user_id) return shipment.user_id === req.user.id;

        let orderRes;
        try {
            orderRes = await fetchOrder(shipment.order_id, req.headers.authorization);
        } catch (_) { return false; }
        if (!orderRes.ok || !orderRes.data || orderRes.data.userId !== req.user.id) return false;

        await repo.updateUserIdIfMissing(shipment.id, req.user.id);
        return true;
    }

    app.get('/health', (req, res) => res.json({
        status: 'ok',
        service: config.serviceName,
        rabbitmq: consumer ? (consumer.isConnected() ? 'connected' : 'disconnected') : 'disabled'
    }));

    // LAB 9 - Problem 1: CPU load simulation (only when LOAD_TEST_ENABLED=true)
    if (config.loadTest.enabled) {
        app.get('/internal/load-test/cpu', (req, res) => {
            const ms = Number(req.query.ms);
            if (!Number.isFinite(ms) || ms <= 0 || ms > config.loadTest.maxWorkMs) {
                return res.status(400).json({ message: `ms must be between 1 and ${config.loadTest.maxWorkMs}` });
            }
            const usedMs = burnCpu(ms);
            res.json({ pod: process.env.HOSTNAME || 'local', cpuMs: Math.round(usedMs) });
        });
    }

    app.get('/api/shipments', authenticateUser, wrap(async (req, res) => {
        const rows = isAdmin(req) ? await repo.getAll() : await repo.getByUser(req.user.id);
        res.json(rows.map(formatShipment));
    }));

    app.get('/api/shipments/order/:orderId', authenticateUser, wrap(async (req, res) => {
        const row = await repo.getByOrder(req.params.orderId);
        if (!row || !(await canAccessShipment(req, row))) throw new HttpError(404, 'Shipment not found');
        res.json(formatShipment(row));
    }));

    app.post('/api/shipments', authenticateUser, wrap(async (req, res) => {
        const { orderId } = req.body || {};
        if (typeof orderId !== 'string' || !orderId || orderId.length > 100) {
            throw new HttpError(400, 'orderId is required');
        }

        // Idempotency: if RabbitMQ already created this shipment moments ago, return it
        const existing = await repo.getByOrder(orderId);
        if (existing) {
            if (!(await canAccessShipment(req, existing))) {
                throw new HttpError(409, 'Shipment already exists for this order');
            }
            return res.status(200).json(formatShipment(existing));
        }

        const orderRes = await fetchOrder(orderId, req.headers.authorization);
        if (!orderRes.ok) throw new HttpError(404, 'Order not found');
        const order = orderRes.data;

        if (order.status !== 'PAID') {
            throw new HttpError(400, `Cannot ship order in status: ${order.status}`);
        }

        const { shipment, created } = await createShipment({
            orderId,
            userId: order.userId,
            address: order.customer
        });

        res.status(created ? 201 : 200).json(formatShipment(shipment));
    }));

    app.patch('/api/shipments/:id/status', authenticateUser, wrap(async (req, res) => {
        const { status } = req.body || {};
        const shipmentId = req.params.id;

        const shipment = await repo.getById(shipmentId);
        if (!shipment || !(await canAccessShipment(req, shipment))) throw new HttpError(404, 'Shipment not found');
        if (typeof status !== 'string' || !(TRANSITIONS[shipment.status] || []).includes(status)) {
            throw new HttpError(400, `Invalid transition: ${shipment.status} → ${status}`);
        }

        const prev = shipment.status;
        const nowStr = new Date().toISOString();
        const cas = await repo.compareAndSetStatus(shipmentId, status, prev, nowStr);

        if (cas.changes === 0) throw new HttpError(409, 'Shipment status changed concurrently, please retry');

        if (SYNCED_TO_ORDER.includes(status)) {
            let sync;
            try {
                sync = await updateOrderStatus(shipment.order_id, status, req.headers.authorization);
            } catch (err) {
                sync = { ok: false, status: err.status || 502 };
            }

            if (!sync.ok) {
                await repo.compareAndSetStatus(shipmentId, prev, status, new Date().toISOString())
                    .catch(e => console.error(`[Shipping] RECONCILE: could not roll back shipment ${shipmentId} to ${prev}: ${e.message}`));
                throw new HttpError(sync.status === 409 ? 409 : 502, 'Failed to sync status with Orders Service. Transition rolled back.');
            }
        }

        res.json(formatShipment(await repo.getById(shipmentId)));
    }));

    app.use((req, res) => res.status(404).json({ message: 'Not found' }));
    app.use((err, req, res, next) => {
        if (err instanceof HttpError) return res.status(err.status).json({ message: err.message });
        if (err.type === 'entity.parse.failed') return res.status(400).json({ message: 'Malformed JSON body.' });
        if (err.type === 'entity.too.large') return res.status(413).json({ message: 'Payload too large.' });
        console.error('[Shipping] Unhandled error:', err);
        res.status(500).json({ message: 'Internal server error' });
    });

    return app;
}

module.exports = { createApp };