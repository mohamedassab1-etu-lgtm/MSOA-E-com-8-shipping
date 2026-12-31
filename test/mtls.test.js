const test = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const config = require('../src/config');
config.registry.enabled = false;
const { createMtlsClient } = require('../src/mtlsClient');
const { createShipmentService } = require('../src/shipmentService');
const { createInMemoryRepository } = require('./inMemoryRepository');
const { teamPki } = require('./mtlsCerts');

const pki = teamPki();

// Fake Orders internal port: client certificate required, signed by the team CA
async function fakeOrders(t) {
    const seen = [];
    const server = https
        .createServer(
            { ...pki.orders, ca: pki.ca, requestCert: true, rejectUnauthorized: true },
            (req, res) => {
                seen.push({
                    cn: req.socket.getPeerCertificate().subject.CN,
                    method: req.method,
                    url: req.url,
                    auth: req.headers.authorization
                });

                res.setHeader('Content-Type', 'application/json');

                res.end(
                    JSON.stringify({
                        id: 'order-1',
                        userId: 'user-1',
                        status: 'PAID',
                        customer: { name: 'A', address: '1 rue', city: 'Casa' }
                    })
                );
            }
        )
        .listen(0);

    await new Promise((r) => server.once('listening', r));
    
    t.after(() => server.close());
    config.mtls.ordersUrl = `https://localhost:${server.address().port}`;
    
    return seen;
}

function service(client, t) {
    const mtlsClient = createMtlsClient({ ...client, ca: pki.ca, timeoutMs: 2000 });
    t.after(() => mtlsClient.close());

    return createShipmentService({ repo: createInMemoryRepository(), mtlsClient });
}

test('a. Shipping calls Orders on /internal/orders with its own certificate', async (t) => {
    const seen = await fakeOrders(t);
    const svc = service(pki.shipping, t);
    const r = await svc.fetchOrder('order-1', 'Bearer abc');

    assert.equal(r.status, 200);
    assert.equal(r.data.status, 'PAID');

    await svc.updateOrderStatus('order-1', 'SHIPPED', 'Bearer abc');
    assert.deepEqual(
        seen.map((s) => [s.cn, s.method, s.url, s.auth]),
        [
            ['shipping-service', 'GET', '/internal/orders/order-1', 'Bearer abc'],
            ['shipping-service', 'PATCH', '/internal/orders/order-1/status', 'Bearer abc']
        ]
    );
});

test('b. RabbitMQ path (no user token): the certificate alone identifies Shipping', async (t) => {
    const seen = await fakeOrders(t);
    const svc = service(pki.shipping, t);
    const { shipment, created } = await svc.processShipmentRequest({ orderId: 'order-1' });

    assert.equal(created, true);
    assert.equal(shipment.order_id, 'order-1');
    assert.equal(seen[0].auth, undefined);
});

test('c. certificate signed by another CA: the call fails (502), nothing reaches Orders', async (t) => {
    const seen = await fakeOrders(t);
    const svc = service(pki.roguePayments, t);

    await assert.rejects(svc.fetchOrder('order-1'), (e) => e.status === 502);
    assert.equal(seen.length, 0);
});