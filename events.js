const express = require('express');
const router = express.Router();
const db = require('../config/db');
const { authMiddleware, requireRole } = require('../middleware/auth');

// GET /api/events - Public: list all published events
router.get('/', async (req, res) => {
    try {
        const { category, city, search, page = 1, limit = 12 } = req.query;
        const offset = (page - 1) * limit;

        let query = `
            SELECT e.*, u.name as organizer_name,
                   (SELECT COUNT(*) FROM reviews r WHERE r.event_id = e.id) as review_count,
                   (SELECT AVG(rating) FROM reviews r WHERE r.event_id = e.id) as avg_rating
            FROM events e
            JOIN users u ON e.organizer_id = u.id
            WHERE e.status = 'published'
        `;
        const params = [];

        if (category && category !== 'all') {
            query += ' AND e.category = ?';
            params.push(category);
        }
        if (city) {
            query += ' AND e.city LIKE ?';
            params.push(`%${city}%`);
        }
        if (search) {
            query += ' AND (e.title LIKE ? OR e.description LIKE ? OR e.venue LIKE ?)';
            params.push(`%${search}%`, `%${search}%`, `%${search}%`);
        }

        query += ' ORDER BY e.event_date ASC LIMIT ? OFFSET ?';
        params.push(parseInt(limit), parseInt(offset));

        const [events] = await db.query(query, params);

        // Count total
        let countQuery = `SELECT COUNT(*) as total FROM events e WHERE e.status = 'published'`;
        const countParams = [];
        if (category && category !== 'all') { countQuery += ' AND e.category = ?'; countParams.push(category); }
        if (city) { countQuery += ' AND e.city LIKE ?'; countParams.push(`%${city}%`); }
        if (search) { countQuery += ' AND (e.title LIKE ? OR e.description LIKE ? OR e.venue LIKE ?)'; countParams.push(`%${search}%`, `%${search}%`, `%${search}%`); }

        const [countResult] = await db.query(countQuery, countParams);

        res.json({
            success: true,
            events,
            pagination: { total: countResult[0].total, page: parseInt(page), limit: parseInt(limit) }
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ success: false, message: 'Error fetching events.' });
    }
});

// GET /api/events/:id - Single event details
router.get('/:id', async (req, res) => {
    try {
        const [events] = await db.query(`
            SELECT e.*, u.name as organizer_name, u.email as organizer_email,
                   (SELECT COUNT(*) FROM tickets t WHERE t.event_id = e.id AND t.status = 'confirmed') as confirmed_bookings,
                   (SELECT AVG(rating) FROM reviews r WHERE r.event_id = e.id) as avg_rating,
                   (SELECT COUNT(*) FROM reviews r WHERE r.event_id = e.id) as review_count
            FROM events e JOIN users u ON e.organizer_id = u.id
            WHERE e.id = ?
        `, [req.params.id]);

        if (events.length === 0) return res.status(404).json({ success: false, message: 'Event not found.' });

        // Get reviews
        const [reviews] = await db.query(`
            SELECT r.*, u.name as reviewer_name FROM reviews r
            JOIN users u ON r.user_id = u.id WHERE r.event_id = ? ORDER BY r.created_at DESC
        `, [req.params.id]);

        res.json({ success: true, event: events[0], reviews });
    } catch (err) {
        console.error(err);
        res.status(500).json({ success: false, message: 'Error fetching event.' });
    }
});

// POST /api/events - Create event (organizer/admin only)
router.post('/', authMiddleware, requireRole('organizer', 'admin'), async (req, res) => {
    try {
        const { title, description, category, venue, address, city, event_date, start_time, end_time,
                total_capacity, ticket_price, vip_price, vip_capacity, status } = req.body;

        if (!title || !event_date || !start_time || !venue) {
            return res.status(400).json({ success: false, message: 'Title, date, time and venue are required.' });
        }

        const vipCap = vip_capacity || 0;
        const [result] = await db.query(`
            INSERT INTO events (organizer_id, title, description, category, venue, address, city,
                event_date, start_time, end_time, total_capacity, available_tickets,
                ticket_price, vip_price, vip_capacity, vip_available, status)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [req.user.id, title, description, category || 'other', venue, address, city,
            event_date, start_time, end_time, total_capacity || 100, total_capacity || 100,
            ticket_price || 0, vip_price || 0, vipCap, vipCap, status || 'draft']);

        res.status(201).json({ success: true, message: 'Event created!', eventId: result.insertId });
    } catch (err) {
        console.error(err);
        res.status(500).json({ success: false, message: 'Error creating event.' });
    }
});

// PUT /api/events/:id - Update event
router.put('/:id', authMiddleware, requireRole('organizer', 'admin'), async (req, res) => {
    try {
        const [events] = await db.query('SELECT * FROM events WHERE id = ?', [req.params.id]);
        if (events.length === 0) return res.status(404).json({ success: false, message: 'Event not found.' });

        if (req.user.role !== 'admin' && events[0].organizer_id !== req.user.id) {
            return res.status(403).json({ success: false, message: 'Not authorized to edit this event.' });
        }

        const { title, description, category, venue, address, city, event_date, start_time, end_time,
                total_capacity, ticket_price, vip_price, vip_capacity, status } = req.body;

        await db.query(`
            UPDATE events SET title=?, description=?, category=?, venue=?, address=?, city=?,
            event_date=?, start_time=?, end_time=?, total_capacity=?, ticket_price=?,
            vip_price=?, vip_capacity=?, status=? WHERE id=?
        `, [title, description, category, venue, address, city, event_date, start_time, end_time,
            total_capacity, ticket_price, vip_price, vip_capacity || 0, status, req.params.id]);

        res.json({ success: true, message: 'Event updated successfully!' });
    } catch (err) {
        console.error(err);
        res.status(500).json({ success: false, message: 'Error updating event.' });
    }
});

// DELETE /api/events/:id
router.delete('/:id', authMiddleware, requireRole('organizer', 'admin'), async (req, res) => {
    try {
        const [events] = await db.query('SELECT * FROM events WHERE id = ?', [req.params.id]);
        if (events.length === 0) return res.status(404).json({ success: false, message: 'Event not found.' });

        if (req.user.role !== 'admin' && events[0].organizer_id !== req.user.id) {
            return res.status(403).json({ success: false, message: 'Not authorized.' });
        }

        await db.query('DELETE FROM events WHERE id = ?', [req.params.id]);
        res.json({ success: true, message: 'Event deleted.' });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Error deleting event.' });
    }
});

// GET /api/events/organizer/my - Get organizer's events
router.get('/organizer/my', authMiddleware, requireRole('organizer', 'admin'), async (req, res) => {
    try {
        const orgId = req.user.role === 'admin' ? null : req.user.id;
        let query = `
            SELECT e.*,
                (SELECT COUNT(*) FROM tickets t WHERE t.event_id = e.id AND t.status='confirmed') as tickets_sold,
                (SELECT SUM(total_amount) FROM tickets t WHERE t.event_id = e.id AND t.payment_status='paid') as revenue
            FROM events e WHERE 1=1
        `;
        const params = [];
        if (orgId) { query += ' AND e.organizer_id = ?'; params.push(orgId); }
        query += ' ORDER BY e.created_at DESC';

        const [events] = await db.query(query, params);
        res.json({ success: true, events });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Error fetching events.' });
    }
});

module.exports = router;
