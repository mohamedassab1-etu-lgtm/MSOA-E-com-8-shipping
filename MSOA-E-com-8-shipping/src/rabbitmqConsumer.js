const amqp = require('amqplib');
const config = require('./config');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Pure message handler (exported for unit testing without a live broker).
 * Returns { action: 'ack' | 'nack', requeue?: boolean, result?: object, error?: string }
 */
async function handleShipmentMessage(rawBuffer, { shipmentService, simulateDelayMs = 0, logger = console }) {
    let payload;
    try {
        payload = JSON.parse(rawBuffer.toString('utf8'));
    } catch (_) {
        logger.error('[Shipping][RabbitMQ] Discarding malformed JSON message');
        return { action: 'nack', requeue: false, error: 'MALFORMED_JSON' };
    }

    if (payload.type && !['ShipmentRequested', 'PaymentSucceeded', 'PAYMENT_SUCCESS'].includes(payload.type)) {
        logger.log(`[Shipping][RabbitMQ] Ignoring unrelated event type: ${payload.type}`);
        return { action: 'ack', result: { skipped: 'UNSUPPORTED_TYPE' } };
    }

    if (simulateDelayMs > 0) {
        logger.log(`[Shipping][RabbitMQ] Simulating processing delay (${simulateDelayMs}ms) before ACK...`);
        await sleep(simulateDelayMs);
    }

    try {
        const result = await shipmentService.processShipmentRequest(payload);
        if (result.created) {
            logger.log(
                `[Shipping][RabbitMQ] Created shipment ${result.shipment.id} (${result.shipment.tracking_number}) for order ${result.shipment.order_id}`
            );
        } else {
            logger.log(
                `[Shipping][RabbitMQ] Skipped order ${payload.orderId} (${result.skipped || 'ALREADY_EXISTS'})`
            );
        }
        return { action: 'ack', result };
    } catch (err) {
        if (err.permanent) {
            logger.error(`[Shipping][RabbitMQ] Permanent error for message, discarding: ${err.message}`);
            return { action: 'nack', requeue: false, error: err.message };
        }
        logger.error(`[Shipping][RabbitMQ] Transient error, requeuing message: ${err.message}`);
        return { action: 'nack', requeue: true, error: err.message };
    }
}

function createRabbitMQConsumer({ shipmentService, rabbitConfig = config.rabbitmq, logger = console }) {
    let connection = null;
    let channel = null;
    let reconnectTimer = null;
    let stopped = false;
    let connected = false;

    async function connectAndConsume() {
        if (stopped) return;

        try {
            connection = await amqp.connect(rabbitConfig.url);
            connection.on('error', (err) => {
                connected = false;
                logger.error(`[Shipping][RabbitMQ] Connection error: ${err.message}`);
            });
            connection.on('close', () => {
                connected = false;
                channel = null;
                connection = null;
                if (!stopped) {
                    logger.warn(`[Shipping][RabbitMQ] Connection closed. Reconnecting in ${rabbitConfig.reconnectMs}ms...`);
                    scheduleReconnect();
                }
            });

            channel = await connection.createChannel();
            await channel.assertQueue(rabbitConfig.queue, {
                durable: true,
                exclusive: false,
                autoDelete: false
            });
            await channel.prefetch(rabbitConfig.prefetch);

            connected = true;
            logger.log(`[Shipping][RabbitMQ] Connected and listening on queue "${rabbitConfig.queue}"`);

            await channel.consume(
                rabbitConfig.queue,
                async (msg) => {
                    if (!msg) return;
                    const decision = await handleShipmentMessage(msg.content, {
                        shipmentService,
                        simulateDelayMs: rabbitConfig.simulateDelayMs,
                        logger
                    });

                    if (!channel) return;
                    if (decision.action === 'ack') {
                        channel.ack(msg);
                    } else {
                        if (decision.requeue) await sleep(1000);
                        channel.nack(msg, false, Boolean(decision.requeue));
                    }
                },
                { noAck: false }
            );
        } catch (err) {
            connected = false;
            logger.error(`[Shipping][RabbitMQ] Failed to connect (${err.message}). Retrying in ${rabbitConfig.reconnectMs}ms...`);
            scheduleReconnect();
        }
    }

    function scheduleReconnect() {
        if (stopped || reconnectTimer) return;
        reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            connectAndConsume();
        }, rabbitConfig.reconnectMs);
    }

    async function start() {
        if (!rabbitConfig.enabled) {
            logger.log('[Shipping][RabbitMQ] Consumer disabled via RABBITMQ_ENABLED=false');
            return;
        }
        stopped = false;
        await connectAndConsume();
    }

    async function stop() {
        stopped = true;
        connected = false;
        if (reconnectTimer) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
        }
        try { if (channel) await channel.close(); } catch (_) { /* ignore */ }
        try { if (connection) await connection.close(); } catch (_) { /* ignore */ }
        channel = null;
        connection = null;
    }

    return {
        start,
        stop,
        isConnected: () => connected
    };
}

module.exports = { createRabbitMQConsumer, handleShipmentMessage };