const express = require("express");
const { createProxyMiddleware } = require("http-proxy-middleware");

const app = express();
const PORT = Number(process.env.PORT) || 8080;
const FRONTEND_ORIGIN = process.env.FRONTEND_ORIGIN || "http://localhost:5173";
const registry = new Map();

function setCorsHeaders(req, res) {
    const origin = req.headers.origin;
    if (origin === FRONTEND_ORIGIN || origin === "http://127.0.0.1:5173") {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    }
}

app.get("/health", (_req, res) => {
    res.json({ status: "UP", service: "api-gateway" });
});

app.post("/registry/register", express.json(), (req, res) => {
    setCorsHeaders(req, res);
    const { name, address } = req.body || {};
    if (!name || !address) {
        return res.status(400).json({
            error: "Service name and address are required",
            message: "Service name and address are required"
        });
    }
    registry.set(name, address);
    res.status(200).json({
        message: "Service registered successfully",
        name,
        address
    });
});

app.get("/registry/services", (req, res) => {
    setCorsHeaders(req, res);
    res.json(Object.fromEntries(registry));
});

const ROUTES = [
    { prefix: "/api/auth", serviceName: "auth-service", label: "Auth" },
    { prefix: "/products", serviceName: "catalog-service", label: "Catalog" },
    { prefix: "/api/inventory", serviceName: "inventory-service", label: "Inventory" },
    { prefix: "/api/orders", serviceName: "orders-service", label: "Orders" },
    { prefix: "/api/payments", serviceName: "payments-service", label: "Payments" },
    { prefix: "/api/shipments", serviceName: "shipping-service", label: "Shipping" },
];

for (const { prefix, serviceName, label } of ROUTES) {
    app.use(prefix, (req, res, next) => {
        const address = registry.get(serviceName);
        if (!address) {
            setCorsHeaders(req, res);
            if (req.method === "OPTIONS") return res.sendStatus(204);
            const msg = `${label} service is not registered`;
            return res.status(503).json({ error: msg, message: msg });
        }

        createProxyMiddleware({
            target: address,
            changeOrigin: true,
            pathRewrite: (path) => prefix + path
        })(req, res, next);
    });
}

app.listen(PORT, () => {
    console.log(`API Gateway running on http://localhost:${PORT}`);
});