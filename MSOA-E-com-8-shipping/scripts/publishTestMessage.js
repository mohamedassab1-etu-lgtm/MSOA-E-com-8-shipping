require('dotenv').config();
const amqp = require('amqplib');
const crypto = require('crypto');

const RABBITMQ_URL = process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5672';
const QUEUE = process.env.RABBITMQ_QUEUE || 'shipping_requests';

async function main() {
    const orderId = process.argv[2] || `order-test-${crypto.randomBytes(3).toString('hex')}`;
    const address = process.argv[3] || 'Casablanca, Morocco';
    const messageId = process.argv[4] || `msg-${crypto.randomUUID().slice(0, 8)}`;

    const payload = {
        messageId,
        type: 'ShipmentRequested',
        orderId,
        paymentId: `pay-${crypto.randomBytes(4).toString('hex')}`,
        amount: 199,
        method: 'CARD',
        status: 'SUCCESS',
        address,
        createdAt: new Date().toISOString()
    };

    const connection = await amqp.connect(RABBITMQ_URL);
    const channel = await connection.createChannel();

    await channel.assertQueue(QUEUE, {
        durable: true,
        exclusive: false,
        autoDelete: false
    });

    const sent = channel.sendToQueue(
        QUEUE,
        Buffer.from(JSON.stringify(payload)),
        { persistent: true, contentType: 'application/json' }
    );

    console.log(`[TestProducer] Published to "${QUEUE}" (sent=${sent}):`, payload);

    await channel.close();
    await connection.close();
}

main().catch((err) => {
    console.error('[TestProducer] Failed to publish:', err.message);
    process.exit(1);
});