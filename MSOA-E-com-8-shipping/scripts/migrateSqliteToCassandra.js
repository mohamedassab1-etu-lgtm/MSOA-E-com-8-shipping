require('dotenv').config();
const path = require('path');
const sqlite3 = require('sqlite3');
const config = require('../src/config');
const { initDatabase } = require('../src/db');

const SQLITE_FILE = path.resolve(process.argv[2] || path.join(__dirname, '..', 'shipping.db'));

function readSqliteShipments(file) {
    return new Promise((resolve, reject) => {
        const db = new sqlite3.Database(file, (openErr) => {
            if (openErr) return reject(openErr);
            db.all('SELECT * FROM shipments ORDER BY created_at', (err, rows) => {
                db.close();
                if (err) reject(err);
                else resolve(rows);
            });
        });
    });
}

async function main() {
    const rows = await readSqliteShipments(SQLITE_FILE);
    console.log(`[Migration] ${rows.length} shipments read from ${SQLITE_FILE}`);

    const { client, keyspace, shutdown } = await initDatabase(config.cassandra);
    const table = (name) => `${keyspace}.${name}`;
    let inserted = 0;
    let alreadyPresent = 0;
    let conflicts = 0;

    for (const r of rows) {
        const claim = await client.execute(
            `INSERT INTO ${table('shipments_by_order')} (order_id, shipment_id) VALUES (?, ?) IF NOT EXISTS`,
            [r.order_id, r.id]
        );
        if (!claim.wasApplied() && claim.first().shipment_id !== r.id) {
            console.warn(`[Migration] Skipped ${r.id}: order ${r.order_id} already has shipment ${claim.first().shipment_id}`);
            conflicts++;
            continue;
        }

        const created = await client.execute(
            `INSERT INTO ${table('shipments')}
                (id, order_id, user_id, recipient_name, address, city, tracking_number, status, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) IF NOT EXISTS`,
            [r.id, r.order_id, r.user_id, r.recipient_name, r.address, r.city,
                r.tracking_number, r.status, r.created_at, r.updated_at]
        );

        if (r.user_id) {
            await client.execute(
                `INSERT INTO ${table('shipments_by_user')} (user_id, created_at, shipment_id) VALUES (?, ?, ?)`,
                [r.user_id, r.created_at, r.id]
            );
        }

        if (created.wasApplied()) inserted++;
        else alreadyPresent++;
    }

    const total = (await client.execute(`SELECT COUNT(*) FROM ${table('shipments')}`)).first().count;
    console.log(`[Migration] Inserted: ${inserted}, already present: ${alreadyPresent}, conflicts: ${conflicts}`);
    console.log(`[Migration] Cassandra now holds ${total.toString()} shipments (SQLite had ${rows.length})`);
    await shutdown();
}

main().catch((err) => {
    console.error('[Migration] Failed:', err);
    process.exit(1);
});