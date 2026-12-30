const cassandra = require('cassandra-driver');
const config = require('./config');

const { consistencies } = cassandra.types;
const KEYSPACE_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,47}$/;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function buildClient(cfg) {
    return new cassandra.Client({
        contactPoints: cfg.contactPoints,
        localDataCenter: cfg.localDataCenter,
        credentials: cfg.username ? { username: cfg.username, password: cfg.password } : undefined,
        queryOptions: {
            prepare: true,
            consistency: consistencies.localQuorum,
            serialConsistency: consistencies.localSerial
        }
    });
}

async function connectWithRetry(cfg, logger) {
    for (let attempt = 1; ; attempt++) {
        const client = buildClient(cfg);
        try {
            await client.connect();
            logger.log(`[Shipping][Cassandra] Connected to ${cfg.contactPoints.join(', ')} (dc: ${cfg.localDataCenter})`);
            return client;
        } catch (err) {
            await client.shutdown().catch(() => {});
            if (attempt >= cfg.connectRetries) throw err;
            logger.warn(`[Shipping][Cassandra] Not reachable (${err.message}). Retry ${attempt}/${cfg.connectRetries} in ${cfg.connectRetryMs}ms...`);
            await sleep(cfg.connectRetryMs);
        }
    }
}

function schemaStatements(keyspace, replicationFactor) {
    return [
        `CREATE KEYSPACE IF NOT EXISTS ${keyspace}
            WITH replication = {'class': 'SimpleStrategy', 'replication_factor': ${replicationFactor}}`,
        `CREATE TABLE IF NOT EXISTS ${keyspace}.shipments (
            id text PRIMARY KEY,
            order_id text,
            user_id text,
            recipient_name text,
            address text,
            city text,
            tracking_number text,
            status text,
            created_at text,
            updated_at text
        )`,
        `CREATE TABLE IF NOT EXISTS ${keyspace}.shipments_by_order (
            order_id text PRIMARY KEY,
            shipment_id text
        )`,
        `CREATE TABLE IF NOT EXISTS ${keyspace}.shipments_by_user (
            user_id text,
            created_at text,
            shipment_id text,
            PRIMARY KEY ((user_id), created_at, shipment_id)
        ) WITH CLUSTERING ORDER BY (created_at DESC, shipment_id ASC)`
    ];
}

async function initDatabase(cfg = config.cassandra, logger = console) {
    if (!KEYSPACE_PATTERN.test(cfg.keyspace)) {
        throw new Error(`Invalid CASSANDRA_KEYSPACE "${cfg.keyspace}"`);
    }
    const client = await connectWithRetry(cfg, logger);
    for (const statement of schemaStatements(cfg.keyspace, cfg.replicationFactor)) {
        await client.execute(statement, [], { prepare: false });
    }
    logger.log(`[Shipping][Cassandra] Keyspace "${cfg.keyspace}" and tables ready`);
    return {
        client,
        keyspace: cfg.keyspace,
        shutdown: () => client.shutdown()
    };
}

module.exports = { initDatabase };