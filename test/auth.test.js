const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const config = require("../src/config");
config.allowedOrigins = ["http://localhost:5173"];
config.registry.enabled = false;
const { createInMemoryRepository } = require("./inMemoryRepository");
const { createShipmentService } = require("../src/shipmentService");
const { createApp } = require("../src/app");
const { createJwtAuth } = require("../src/jwtAuth");
const { publicKey, tokens } = require("./testKeys");
const OWNER = tokens.customer("user-1");
const OTHER = tokens.customer("user-2");
const ADMIN = tokens.admin("admin-1");
async function setup() {
    // Fake Orders service: the order belongs to user-1
    const orders = express();
    orders.use(express.json());
    orders.get("/api/orders/:id", (req, res) =>
        res.json({
            id: req.params.id,
            userId: "user-1",
            status: "PAID",
            customer: { name: "A", address: "B", city: "C" },
        }),
    );
    orders.patch("/api/orders/:id/status", (req, res) => res.json({ success: true }));
    const ordersServer = orders.listen(0);
    config.ordersUrl = `http://127.0.0.1:${ordersServer.address().port}`;
    const repo = createInMemoryRepository();
    const auth = createJwtAuth({ audience: "shipping-service", publicKey });
    const server = createApp({
        repo,
        shipmentService: createShipmentService({ repo }),
        auth,
    }).listen(0);
    const base = `http://127.0.0.1:${server.address().port}`;
    const http = async (method, path, token, body) => {
        const headers = { "Content-Type": "application/json" };
        if (token) headers.Authorization = `Bearer ${token}`;
        const r = await fetch(base + path, {
            method,
            headers,
            body: body ? JSON.stringify(body) : undefined,
        });
        const text = await r.text();
        return { status: r.status, headers: r.headers, body: text ? JSON.parse(text) : null };
    };
    const shipment = (await http("POST", "/api/shipments", OWNER, { orderId: "order-1" })).body;
    return {
        http,
        shipment,
        close: () => {
            server.close();
            ordersServer.close();
        },
    };
}
test("a. sans JWT : 401 + WWW-Authenticate: Bearer ; /health reste public", async () => {
    const { http, close } = await setup();
    const res = await http("GET", "/api/shipments");
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("www-authenticate"), "Bearer");
    assert.equal((await http("GET", "/health")).status, 200);
    close();
});
test("b. JWT invalide ou expiré : 401", async () => {
    const { http, close } = await setup();
    for (const t of [
        tokens.expired("user-1"),
        tokens.badSignature("user-1"),
        tokens.wrongAudience("user-1"),
        "abc.def.ghi",
    ]) {
        assert.equal((await http("GET", "/api/shipments", t)).status, 401);
    }
    close();
});
test("c. JWT valide sans les droits : 403", async () => {
    const { http, shipment, close } = await setup();
    assert.equal((await http("GET", "/api/shipments/order/order-1", OTHER)).status, 403);
    const res = await http("PATCH", `/api/shipments/${shipment.id}/status`, OWNER, {
        status: "SHIPPED",
    });
    assert.equal(res.status, 403);
    assert.equal(res.body.error, "forbidden");
    close();
});
test("d. JWT valide avec les droits : 200", async () => {
    const { http, shipment, close } = await setup();
    assert.equal((await http("GET", "/api/shipments/order/order-1", OWNER)).status, 200);
    assert.equal((await http("GET", "/api/shipments", ADMIN)).body.length, 1);
    assert.equal((await http("GET", "/api/shipments", OTHER)).body.length, 0);
    assert.equal(
        (await http("PATCH", `/api/shipments/${shipment.id}/status`, ADMIN, { status: "SHIPPED" }))
            .status,
        200,
    );
    close();
});