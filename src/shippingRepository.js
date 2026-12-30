function duplicateOrderError(orderId) {
    const err = new Error(`A shipment already exists for order ${orderId}`);
    err.code = 'DUPLICATE_ORDER';
    return err;
}

function createShippingRepository({ client, keyspace }, { events = null } = {}) {
    const table = (name) => `${keyspace}.${name}`;

    const one = async (query, params) => (await client.execute(query, params)).first() || null;

    const publish = (type, row, extra) => {
        if (events && row) events.publish(type, row, extra);
    };

    async function getById(id) {
        return one(`SELECT * FROM ${table('shipments')} WHERE id = ?`, [id]);
    }

    return {
        async getAll(limit = 500) {
            const rows = [];
            const result = await client.execute(`SELECT * FROM ${table('shipments')}`, [], { fetchSize: 1000 });
            for await (const row of result) rows.push(row);
            rows.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
            return rows.slice(0, limit);
        },

        async getByUser(userId, limit = 500) {
            const result = await client.execute(
                `SELECT shipment_id FROM ${table('shipments_by_user')} WHERE user_id = ? LIMIT ?`,
                [userId, limit]
            );
            const rows = await Promise.all(result.rows.map((r) => getById(r.shipment_id)));
            return rows.filter(Boolean);
        },

        async getByOrder(orderId) {
            const link = await one(
                `SELECT shipment_id FROM ${table('shipments_by_order')} WHERE order_id = ?`,
                [orderId]
            );
            return link ? getById(link.shipment_id) : null;
        },

        getById,

        async insert(shipment) {
            const claim = await client.execute(
                `INSERT INTO ${table('shipments_by_order')} (order_id, shipment_id) VALUES (?, ?) IF NOT EXISTS`,
                [shipment.orderId, shipment.id]
            );
            if (!claim.wasApplied()) throw duplicateOrderError(shipment.orderId);

            try {
                const created = await client.execute(
                    `INSERT INTO ${table('shipments')}
                        (id, order_id, user_id, recipient_name, address, city, tracking_number, status, created_at, updated_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, 'PREPARING', ?, ?) IF NOT EXISTS`,
                    [shipment.id, shipment.orderId, shipment.userId, shipment.recipientName, shipment.address,
                        shipment.city, shipment.trackingNumber, shipment.now, shipment.now]
                );
                if (!created.wasApplied()) throw new Error(`Shipment id ${shipment.id} already exists`);

                if (shipment.userId) {
                    await client.execute(
                        `INSERT INTO ${table('shipments_by_user')} (user_id, created_at, shipment_id) VALUES (?, ?, ?)`,
                        [shipment.userId, shipment.now, shipment.id]
                    );
                }
            } catch (err) {
                await client.execute(`DELETE FROM ${table('shipments')} WHERE id = ? IF EXISTS`, [shipment.id]).catch(() => {});
                await client.execute(
                    `DELETE FROM ${table('shipments_by_order')} WHERE order_id = ? IF shipment_id = ?`,
                    [shipment.orderId, shipment.id]
                ).catch(() => {});
                throw err;
            }

            publish('ShipmentCreated', await getById(shipment.id));
            return { changes: 1 };
        },

        async updateUserIdIfMissing(id, userId) {
            try {
                const row = await getById(id);
                if (!row || row.user_id) return { changes: 0 };

                const result = await client.execute(
                    `UPDATE ${table('shipments')} SET user_id = ? WHERE id = ? IF user_id = null`,
                    [userId, id]
                );
                if (!result.wasApplied()) return { changes: 0 };

                await client.execute(
                    `INSERT INTO ${table('shipments_by_user')} (user_id, created_at, shipment_id) VALUES (?, ?, ?)`,
                    [userId, row.created_at, id]
                );
                publish('ShipmentUpdated', await getById(id));
                return { changes: 1 };
            } catch (_) {
                return { changes: 0 };
            }
        },

        async compareAndSetStatus(id, newStatus, expectedPrevStatus, now) {
            const result = await client.execute(
                `UPDATE ${table('shipments')} SET status = ?, updated_at = ? WHERE id = ? IF status = ?`,
                [newStatus, now, id, expectedPrevStatus]
            );
            if (!result.wasApplied()) return { changes: 0 };

            publish('ShipmentStatusChanged', await getById(id), { previousStatus: expectedPrevStatus });
            return { changes: 1 };
        }
    };
}

module.exports = { createShippingRepository, duplicateOrderError };