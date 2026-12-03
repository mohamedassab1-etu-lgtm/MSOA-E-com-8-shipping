const config = require('./config');

if (!config.jwtSecret || config.jwtSecret.length < 32) {
    console.error('[Shipping] JWT_SECRET missing or shorter than 32 characters. Refusing to start.');
    process.exit(1);
}

const { initDatabase } = require('./db');
const { createShippingRepository } = require('./shippingRepository');
const { createRegistryClient } = require('./registryClient');
const { createShipmentService } = require('./shipmentService');
const { createRabbitMQConsumer } = require('./rabbitmqConsumer');
const { createApp } = require('./app');

const db = initDatabase(config.dbPath);

db.initDb().then(async () => {
    const repo = createShippingRepository(db);
    const registryClient = createRegistryClient();
    const shipmentService = createShipmentService({ repo, registryClient });
    const consumer = createRabbitMQConsumer({ shipmentService });
    const app = createApp({ repo, shipmentService, consumer });

    const server = app.listen(config.port, config.host, () => {
        console.log(`[Shipping] Independent Service listening on ${config.host}:${config.port}`);
        registryClient.registerSelf();
    });

    consumer.start();

    const shutdown = async (signal) => {
        console.log(`[Shipping] Received ${signal}, shutting down...`);
        registryClient.stop();
        await consumer.stop();
        server.close(() => process.exit(0));
    };

    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
}).catch(err => {
    console.error('[Shipping] Startup failed:', err);
    process.exit(1);
});