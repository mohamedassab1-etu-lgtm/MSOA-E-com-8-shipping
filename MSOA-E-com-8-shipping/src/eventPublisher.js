const crypto = require('crypto');
const { Kafka, Partitioners, logLevel } = require('kafkajs');
const config = require('./config');

function toEventShipment(row) {
    return {
        id: row.id,
        orderId: row.order_id,
        userId: row.user_id || null,
        status: row.status,
        trackingNumber: row.tracking_number,
        city: row.city,
        createdAt: row.created_at,
        updatedAt: row.updated_at
    };
}

function createEventPublisher({ kafkaConfig = config.kafka, logger = console } = {}) {
    if (!kafkaConfig.enabled) {
        logger.log('[Shipping][Kafka] Event publishing disabled via KAFKA_ENABLED');
        return { publish: () => {}, disconnect: async () => {} };
    }

    const kafka = new Kafka({
        clientId: kafkaConfig.clientId,
        brokers: kafkaConfig.brokers,
        logLevel: logLevel.NOTHING,
        retry: { retries: 3 }
    });
    const producer = kafka.producer({
        allowAutoTopicCreation: true,
        createPartitioner: Partitioners.DefaultPartitioner
    });

    let connecting = null;
    const ensureConnected = () => {
        if (!connecting) {
            connecting = producer.connect().catch((err) => {
                connecting = null;
                throw err;
            });
        }
        return connecting;
    };

    function publish(type, row, extra = {}) {
        const event = {
            eventId: `evt-${crypto.randomUUID()}`,
            type,
            source: 'shipping-service',
            occurredAt: new Date().toISOString(),
            ...extra,
            shipment: toEventShipment(row)
        };

        ensureConnected()
            .then(() => producer.send({
                topic: kafkaConfig.topic,
                messages: [{ key: event.shipment.orderId, value: JSON.stringify(event) }]
            }))
            .then(() => logger.log(`[Shipping][Kafka] Published ${type} for order ${event.shipment.orderId}`))
            .catch((err) => logger.error(`[Shipping][Kafka] Could not publish ${type}: ${err.message}`));
    }

    async function disconnect() {
        if (connecting) await producer.disconnect().catch(() => {});
    }

    return { publish, disconnect };
}

module.exports = { createEventPublisher, toEventShipment };