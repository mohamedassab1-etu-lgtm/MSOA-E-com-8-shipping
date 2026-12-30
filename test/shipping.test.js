const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createJwtAuth } = require("../src/jwtAuth");
const { publicKey, tokens } = require("./testKeys");


// Override config before importing app/services
const config = require("../src/config");
config.allowedOrigins = ["http://localhost:5173"];
config.registry.enabled = false;

const { createInMemoryRepository } = require("./inMemoryRepository");
const { createShipmentService } = require("../src/shipmentService");
const { handleShipmentMessage } = require("../src/rabbitmqConsumer");
const { createApp } = require("../src/app");

const USER_ID = "user-1";
const AUTH_HEADER = `Bearer ${tokens.customer(USER_ID)}`;
const ADMIN_HEADER = `Bearer ${tokens.admin("admin-1")}`;
const SILENT_LOGGER = { log: () => { }, warn: () => { }, error: () => { } };

async function setup() {
    const mockOrdersApp = express();
    mockOrdersApp.use(express.json());

    let mockOrder = {
        id: "order-123",
        userId: USER_ID,
        status: "PAID",
        customer: { name: "Demo", address: "123 St", city: "Casa" }
    };
    let patchedStatuses = [];

    
    
    mockOrdersApp.get("/api/orders/:id", (req, res) => {
        if (!mockOrder || req.params.id !== mockOrder.id) {
            return res.status(404).json({ message: "Order not found." });
        }
        res.json(mockOrder);
    });
    mockOrdersApp.patch("/api/orders/:id/status", (req, res) => {
        patchedStatuses.push(req.body.status);
        res.json({ success: true });
    });

    const ordersServer = mockOrdersApp.listen(0);
    config.ordersUrl = `http://127.0.0.1:${ordersServer.address().port}`;

    const repo = createInMemoryRepository();
    const shipmentService = createShipmentService({ repo });
    const auth = createJwtAuth({ audience: "shipping-service", publicKey });
    const app = createApp({ repo, shipmentService, auth });
    const server = app.listen(0);

    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    const http = async (method, path, body, headers = {}) => {
        const r = await fetch(baseUrl + path, {
            method,
            headers: { "Content-Type": "application/json", Authorization: AUTH_HEADER, ...headers },
            body: body ? JSON.stringify(body) : undefined,
        });
        const text = await r.text();
        return { status: r.status, body: text ? JSON.parse(text) : null };
    };

    return {
        http,
        repo,
        shipmentService,
        setOrderMock: (data) => { mockOrder = data; },
        getPatchedStatuses: () => patchedStatuses,
        close: () => {
            server.close();
            ordersServer.close();
        }
    };
}

test("REST création : génère un tracking number et initialise à PREPARING", async () => {
    const { http, close } = await setup();

    const res = await http("POST", "/api/shipments", { orderId: "order-123" });

    assert.equal(res.status, 201);
    assert.equal(res.body.status, "PREPARING");
    assert.equal(res.body.orderId, "order-123");
    assert.match(res.body.trackingNumber, /^MSOA-[A-F0-9]{12}$/);
    assert.equal(res.body.address.city, "Casa");

    close();
});

test("REST création : refusée si la commande n'est pas PAID", async () => {
    const { http, setOrderMock, close } = await setup();

    setOrderMock({ id: "order-999", userId: USER_ID, status: "PENDING_PAYMENT", customer: {} });

    const res = await http("POST", "/api/shipments", { orderId: "order-999" });

    assert.equal(res.status, 400);
    assert.match(res.body.message, /Cannot ship order/i);

    close();
});

test("REST transition : SHIPPED synchronise le statut avec Orders", async () => {
    const { http, getPatchedStatuses, close } = await setup();

    const created = await http("POST", "/api/shipments", { orderId: "order-123" });
    const shipmentId = created.body.id;

    const res = await http("PATCH", `/api/shipments/${shipmentId}/status`, { status: "SHIPPED" }, 
        { Authorization: ADMIN_HEADER });

    assert.equal(res.status, 200);
    assert.equal(res.body.status, "SHIPPED");
    assert.deepEqual(getPatchedStatuses(), ["SHIPPED"]);

    close();
});

test("RabbitMQ consumer : crée une expédition à partir d'un événement ShipmentRequested et ACK", async () => {
    const { shipmentService, repo, http, close } = await setup();

    const msg = Buffer.from(JSON.stringify({
        messageId: "msg-001",
        type: "ShipmentRequested",
        orderId: "order-123"
    }));

    const decision = await handleShipmentMessage(msg, { shipmentService, logger: SILENT_LOGGER });
    assert.equal(decision.action, "ack");
    assert.equal(decision.result.created, true);

    const saved = await repo.getByOrder("order-123");
    assert.equal(saved.status, "PREPARING");
    assert.equal(saved.city, "Casa");

    // Verify frontend POST /api/shipments after RabbitMQ creation returns 200 idempotently
    const restRes = await http("POST", "/api/shipments", { orderId: "order-123" });
    assert.equal(restRes.status, 200);
    assert.equal(restRes.body.id, saved.id);

    close();
});

test("RabbitMQ consumer : idempotent lors d'une redelivery (même orderId)", async () => {
    const { shipmentService, repo, close } = await setup();

    const msg = Buffer.from(JSON.stringify({
        messageId: "msg-002",
        type: "ShipmentRequested",
        orderId: 102,
        address: "Casablanca, Morocco"
    }));

    const first = await handleShipmentMessage(msg, { shipmentService, logger: SILENT_LOGGER });
    const second = await handleShipmentMessage(msg, { shipmentService, logger: SILENT_LOGGER });

    assert.equal(first.action, "ack");
    assert.equal(first.result.created, true);
    assert.equal(second.action, "ack");
    assert.equal(second.result.created, false);
    assert.equal(second.result.skipped, "ALREADY_EXISTS");

    const all = await repo.getAll();
    assert.equal(all.length, 1);

    close();
});

test("RabbitMQ consumer : rejette sans requeue un JSON invalide", async () => {
    const { shipmentService, close } = await setup();

    const decision = await handleShipmentMessage(Buffer.from("{bad-json"), {
        shipmentService,
        logger: SILENT_LOGGER
    });

    assert.equal(decision.action, "nack");
    assert.equal(decision.requeue, false);

    close();
});