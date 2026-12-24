const { duplicateOrderError } = require('../src/shippingRepository');

function createInMemoryRepository() {
    const rows = new Map();
    const copy = (row) => (row ? { ...row } : null);
    const newestFirst = (a, b) => String(b.created_at).localeCompare(String(a.created_at));

    return {
        async getAll(limit = 500) {
            return [...rows.values()].sort(newestFirst).slice(0, limit).map(copy);
        },

        async getByUser(userId, limit = 500) {
            return [...rows.values()].filter((r) => r.user_id === userId).sort(newestFirst).slice(0, limit).map(copy);
        },

        async getByOrder(orderId) {
            return copy([...rows.values()].find((r) => r.order_id === orderId));
        },

        async getById(id) {
            return copy(rows.get(id));
        },

        async insert(s) {
            if ([...rows.values()].some((r) => r.order_id === s.orderId)) throw duplicateOrderError(s.orderId);
            rows.set(s.id, {
                id: s.id, order_id: s.orderId, user_id: s.userId, recipient_name: s.recipientName,
                address: s.address, city: s.city, tracking_number: s.trackingNumber,
                status: 'PREPARING', created_at: s.now, updated_at: s.now
            });
            return { changes: 1 };
        },

        async updateUserIdIfMissing(id, userId) {
            const row = rows.get(id);
            if (!row || row.user_id) return { changes: 0 };
            row.user_id = userId;
            return { changes: 1 };
        },

        async compareAndSetStatus(id, newStatus, expectedPrevStatus, now) {
            const row = rows.get(id);
            if (!row || row.status !== expectedPrevStatus) return { changes: 0 };
            row.status = newStatus;
            row.updated_at = now;
            return { changes: 1 };
        }
    };
}

module.exports = { createInMemoryRepository };