require('dotenv').config();
const path = require('path');

const ALLOWED_ORIGINS = (process.env.FRONTEND_ORIGIN || 'http://localhost:5173,http://127.0.0.1:5173')
    .split(',').map(s => s.trim()).filter(Boolean);

module.exports = {
    serviceName: 'shipping',
    port: Number(process.env.PORT) || 8086,
    host: process.env.HOST || '0.0.0.0',
    jwtSecret: process.env.JWT_SECRET,
    ordersUrl: process.env.ORDERS_URL || 'http://localhost:8084',
    requestTimeoutMs: 5000,
    allowedOrigins: ALLOWED_ORIGINS,
    dbPath: path.resolve(__dirname, '..', 'shipping.db'),
    rabbitmq: {
        enabled: process.env.RABBITMQ_ENABLED !== 'false',
        url: process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5672',
        queue: process.env.RABBITMQ_QUEUE || 'shipping_requests',
        prefetch: Math.max(1, Number(process.env.RABBITMQ_PREFETCH) || 1),
        reconnectMs: Number(process.env.RABBITMQ_RECONNECT_MS) || 5000,
        simulateDelayMs: Math.max(0, Number(process.env.RABBITMQ_SIMULATE_DELAY_MS) || 0)
    }
};