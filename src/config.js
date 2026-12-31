require('dotenv').config();

const ALLOWED_ORIGINS = (process.env.FRONTEND_ORIGIN || 'http://localhost:5173,http://127.0.0.1:5173')
    .split(',').map(s => s.trim()).filter(Boolean);

const toList = (value, fallback) => (value || fallback).split(',').map(s => s.trim()).filter(Boolean);

const port = Number(process.env.PORT) || 8086;

module.exports = {
    serviceName: process.env.SERVICE_NAME || 'shipping',
    port,
    host: process.env.HOST || '0.0.0.0',
    publicUrl: process.env.PUBLIC_URL || `http://127.0.0.1:${port}`,
    jwt: {
        publicKeyPath: process.env.JWT_PUBLIC_KEY_PATH || '/etc/jwt/jwt-public.pem',
        audience: process.env.JWT_AUDIENCE || 'shipping-service',
        issuer: process.env.JWT_ISSUER || 'auth-service'
    },
    ordersUrl: process.env.ORDERS_URL || 'http://127.0.0.1:8084',
    mtls: {
        enabled: process.env.MTLS_ENABLED === 'true',
        certDir: process.env.MTLS_CERT_DIR || '/etc/mtls',
        ordersUrl: process.env.ORDERS_MTLS_URL || 'https://orders-service:8444'
    },
    requestTimeoutMs: Number(process.env.REQUEST_TIMEOUT_MS) || 5000,
    allowedOrigins: ALLOWED_ORIGINS,
    cassandra: {
        contactPoints: toList(process.env.CASSANDRA_CONTACT_POINTS, '127.0.0.1:9042'),
        localDataCenter: process.env.CASSANDRA_LOCAL_DC || 'datacenter1',
        keyspace: process.env.CASSANDRA_KEYSPACE || 'msoa_shipping',
        replicationFactor: Math.max(1, Number(process.env.CASSANDRA_REPLICATION_FACTOR) || 1),
        username: process.env.CASSANDRA_USERNAME || '',
        password: process.env.CASSANDRA_PASSWORD || '',
        connectRetries: Math.max(1, Number(process.env.CASSANDRA_CONNECT_RETRIES) || 30),
        connectRetryMs: Number(process.env.CASSANDRA_CONNECT_RETRY_MS) || 5000
    },
    kafka: {
        enabled: process.env.KAFKA_ENABLED === 'true',
        brokers: toList(process.env.KAFKA_BROKERS, 'localhost:9092'),
        topic: process.env.KAFKA_TOPIC || 'shipping-events',
        clientId: process.env.KAFKA_CLIENT_ID || 'shipping-service'
    },
    registry: {
        enabled: process.env.REGISTRY_ENABLED !== 'false',
        url: process.env.REGISTRY_URL || 'http://127.0.0.1:8080',
        serviceName: process.env.REGISTRY_SERVICE_NAME || 'shipping-service',
        retryMs: Number(process.env.REGISTRY_RETRY_MS) || 5000
    },
    loadTest: {
        enabled: process.env.LOAD_TEST_ENABLED === 'true',
        maxWorkMs: Math.max(1, Number(process.env.LOAD_TEST_MAX_WORK_MS) || 200)
    },
    rabbitmq: {
        enabled: process.env.RABBITMQ_ENABLED !== 'false',
        url: process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5672',
        queue: process.env.RABBITMQ_QUEUE || 'shipping_requests',
        prefetch: Math.max(1, Number(process.env.RABBITMQ_PREFETCH) || 1),
        reconnectMs: Number(process.env.RABBITMQ_RECONNECT_MS) || 5000,
        simulateDelayMs: Math.max(0, Number(process.env.RABBITMQ_SIMULATE_DELAY_MS) || 0)
    }
};