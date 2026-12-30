const test = require("node:test");
const assert = require("node:assert/strict");
const config = require("../src/config");
const { burnCpu } = require("../src/loadTest");
const { createApp } = require("../src/app");
const { createInMemoryRepository } = require("./inMemoryRepository");

async function start(enabled) {
    config.loadTest.enabled = enabled;
    const app = createApp({ repo: createInMemoryRepository() });
    const server = app.listen(0);
    const base = `http://127.0.0.1:${server.address().port}`;
    return { base, close: () => server.close() };
}

test("burnCpu consomme au moins le temps CPU demandé", () => {
    const used = burnCpu(30);
    assert.ok(used >= 30, `used ${used} ms`);
    assert.ok(used < 200, `used ${used} ms`);
});

test("load-test : endpoint absent quand LOAD_TEST_ENABLED n'est pas activé", async () => {
    const s = await start(false);
    const r = await fetch(`${s.base}/internal/load-test/cpu?ms=10`);
    assert.equal(r.status, 404);
    s.close();
});

test("load-test : consomme le CPU demandé et refuse une valeur invalide", async () => {
    const s = await start(true);
    const ok = await fetch(`${s.base}/internal/load-test/cpu?ms=20`);
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.ok(body.cpuMs >= 20);
    assert.equal((await fetch(`${s.base}/internal/load-test/cpu?ms=0`)).status, 400);
    assert.equal((await fetch(`${s.base}/internal/load-test/cpu?ms=5000`)).status, 400);
    s.close();
    config.loadTest.enabled = false;
});