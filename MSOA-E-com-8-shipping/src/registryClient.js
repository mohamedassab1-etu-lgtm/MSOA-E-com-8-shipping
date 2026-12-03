const config = require('./config');
const { HttpError } = require('./errors');

function createRegistryClient({ registryConfig = config.registry, publicUrl = config.publicUrl, logger = console } = {}) {
    let retryTimer = null;
    let stopped = false;

    async function registerOnce() {
        const res = await fetch(`${registryConfig.url}/registry/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                name: registryConfig.serviceName,
                address: publicUrl
            }),
            signal: AbortSignal.timeout(config.requestTimeoutMs)
        });

        if (!res.ok) {
            throw new Error(`Registry responded with HTTP ${res.status}`);
        }
        return res.json();
    }

    async function registerSelf() {
        if (!registryConfig.enabled || stopped) return;

        try {
            const data = await registerOnce();
            logger.log(`[Shipping][Registry] Registered as "${data.name}" -> ${data.address}`);
        } catch (err) {
            logger.warn(`[Shipping][Registry] Registration failed (${err.message}). Retrying in ${registryConfig.retryMs}ms...`);
            retryTimer = setTimeout(() => {
                retryTimer = null;
                registerSelf();
            }, registryConfig.retryMs);
        }
    }

    async function getServiceUrl(targetServiceName, fallbackUrl) {
        if (!registryConfig.enabled) return fallbackUrl;

        let res;
        try {
            res = await fetch(`${registryConfig.url}/registry/services`, {
                method: 'GET',
                signal: AbortSignal.timeout(config.requestTimeoutMs)
            });
        } catch (_) {
            throw new HttpError(503, 'Service registry unavailable');
        }

        if (!res.ok) {
            throw new HttpError(503, `Service registry error (HTTP ${res.status})`);
        }

        const services = await res.json();
        const address = services[targetServiceName];
        if (!address) {
            throw new HttpError(503, `Service "${targetServiceName}" is not registered`);
        }
        return address.replace(/\/+$/, '');
    }

    function stop() {
        stopped = true;
        if (retryTimer) {
            clearTimeout(retryTimer);
            retryTimer = null;
        }
    }

    return { registerSelf, getServiceUrl, stop };
}

module.exports = { createRegistryClient };