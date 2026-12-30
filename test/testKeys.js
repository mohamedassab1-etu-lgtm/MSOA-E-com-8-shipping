const { generateKeyPairSync, randomUUID } = require("crypto");
const jwt = require("jsonwebtoken");
const AUDIENCE = [
    "api-gateway",
    "auth-service",
    "catalog-service",
    "inventory-service",
    "orders-service",
    "payments-service",
    "shipping-service",
];
const pair = () =>
    generateKeyPairSync("rsa", {
        modulusLength: 2048,
        publicKeyEncoding: { type: "spki", format: "pem" },
        privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
const team = pair();
const attacker = pair();
function sign(
    sub,
    role,
    { expiresIn = "1h", audience = AUDIENCE, key = team.privateKey, exp } = {},
) {
    const payload = { sub, email: `${sub}@test.local`, role };
    const opts = { algorithm: "RS256", issuer: "auth-service", audience, jwtid: randomUUID() };
    if (exp !== undefined) payload.exp = exp;
    else opts.expiresIn = expiresIn;
    return jwt.sign(payload, key, opts);
}
const now = () => Math.floor(Date.now() / 1000);
const tokens = {
    customer: (sub = "user-c1") => sign(sub, "CUSTOMER"),
    admin: (sub = "user-a1") => sign(sub, "ADMIN"),
    expired: (sub = "user-c1") => sign(sub, "CUSTOMER", { exp: now() - 3600 }),
    badSignature: (sub = "user-c1") => sign(sub, "CUSTOMER", { key: attacker.privateKey }),
    wrongAudience: (sub = "user-c1") => sign(sub, "CUSTOMER", { audience: "some-other-service" }),
};
module.exports = { publicKey: team.publicKey, tokens, AUDIENCE };