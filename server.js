require('dotenv').config();
const crypto = require('crypto');
const path = require('path');
const express = require('express');
const cors = require('cors');
const mysql = require('mysql2/promise');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const Stripe = require('stripe');
const nodemailer = require('nodemailer');

const app = express();

const allowedOrigins = (process.env.FRONTEND_ORIGIN || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.length === 0 || allowedOrigins.includes(origin)) {
      return callback(null, true);
    }
    return callback(new Error('Not allowed by CORS'));
  },
}));

const PORT = process.env.PORT || 5001;
const JWT_SECRET = process.env.JWT_SECRET;
const stripeKey = process.env.STRIPE_SECRET_KEY;
const stripePublishableKey = process.env.STRIPE_PUBLISHABLE_KEY;
const stripeWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

// Admin notification / SMTP settings
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'mnaveenn850@gmail.com';
const SMTP_HOST = process.env.SMTP_HOST || 'smtp.gmail.com';
const SMTP_PORT = process.env.SMTP_PORT ? Number(process.env.SMTP_PORT) : 587;
const SMTP_USER = process.env.SMTP_USER || 'mnaveenn850@gmail.com';
const SMTP_PASS = process.env.SMTP_PASS;

let mailTransport = null;
if (SMTP_HOST) {
  mailTransport = nodemailer.createTransport({
    host: SMTP_HOST,
    port: SMTP_PORT,
    secure: SMTP_PORT === 465,
    auth: SMTP_USER ? { user: SMTP_USER, pass: SMTP_PASS } : undefined,
  });
}

function isConfiguredStripeKey(key, prefix) {
  return typeof key === 'string' && key.startsWith(prefix) && !key.includes('...');
}

const stripe = isConfiguredStripeKey(stripeKey, 'sk_') ? Stripe(stripeKey) : null;

app.post('/api/webhooks/stripe', express.raw({ type: 'application/json' }), async (req, res) => {
  if (!stripe || !stripeWebhookSecret) {
    return res.status(503).send('Stripe webhook is not configured');
  }

  const signature = req.headers['stripe-signature'];
  let event;

  try {
    event = stripe.webhooks.constructEvent(req.body, signature, stripeWebhookSecret);
  } catch (err) {
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  if (event.type === 'payment_intent.succeeded') {
    const intent = event.data.object;
    try {
      await markOrderPaid(intent.id, null, intent);
      console.log('Stripe payment succeeded and order marked paid:', intent.id);
    } catch (err) {
      console.error('Stripe webhook fulfillment error:', err.message || err);
      return res.status(err.statusCode || 500).json({ error: err.message || 'Fulfillment failed' });
    }
  }

  return res.json({ received: true });
});

app.use(express.json({ limit: '1mb' }));

const CURRENCY = 'inr';
const MAX_QTY = 20;
const SHIPPING_THRESHOLD = 2000;
const SHIPPING_AMOUNT = 199;
const COUPONS = {
  LUXE20: 20,
  SAVE10: 10,
  WELCOME15: 15,
};

let pool;
async function initDb() {
  pool = await mysql.createPool({
    host: process.env.MYSQL_HOST || '127.0.0.1',
    port: process.env.MYSQL_PORT ? Number(process.env.MYSQL_PORT) : 3306,
    user: process.env.MYSQL_USER || 'root',
    password: process.env.MYSQL_PASSWORD || 'naveen@2006',
    database: process.env.MYSQL_DATABASE || 'luxe',
    waitForConnections: true,
    connectionLimit: 10,
    namedPlaceholders: true,
  });
}

function httpError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function sanitizeText(value, maxLength = 255) {
  return String(value || '').trim().slice(0, maxLength);
}

function makeOrderId() {
  return `ORD-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

function countryCode(country) {
  const value = sanitizeText(country, 80).toLowerCase();
  if (!value || value === 'india' || value === 'in') return 'IN';
  return value.slice(0, 2).toUpperCase();
}

function stripeShipping(shipping) {
  return {
    name: shipping.name,
    phone: shipping.phone || undefined,
    address: {
      line1: shipping.address,
      city: shipping.city,
      state: shipping.state || undefined,
      postal_code: shipping.pin || undefined,
      country: countryCode(shipping.country),
    },
  };
}

function parseOrderPayload(value) {
  if (!value) return {};
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch (e) {
    return {};
  }
}

function ensureAuth(req, res, next) {
  const auth = req.headers.authorization || '';
  const m = auth.match(/^Bearer (.+)$/);
  if (!m) return res.status(401).json({ error: 'Missing token' });
  try {
    const payload = jwt.verify(m[1], JWT_SECRET);
    req.user = payload;
    next();
  } catch (e) {
    return res.status(401).json({ error: 'Invalid token' });
  }
}

function ensureAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') return res.status(403).json({ error: 'Admin required' });
  next();
}

function sanitizeShipping(input, requireFullAddress = false) {
  const src = input || {};
  const shipping = {
    name: sanitizeText(src.name, 120),
    email: sanitizeText(src.email, 160).toLowerCase(),
    phone: sanitizeText(src.phone, 40),
    address: sanitizeText(src.address, 255),
    city: sanitizeText(src.city, 120),
    state: sanitizeText(src.state, 120),
    pin: sanitizeText(src.pin, 20),
    country: sanitizeText(src.country || 'India', 120),
  };

  if (!shipping.name || !shipping.email) {
    throw httpError('Name and email are required');
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(shipping.email)) {
    throw httpError('Enter a valid email address');
  }
  if (requireFullAddress && (!shipping.address || !shipping.city || !shipping.country)) {
    throw httpError('Shipping address, city, and country are required');
  }

  return shipping;
}

function normalizeCartItems(rawItems) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw httpError('Cart is empty');
  }

  const qtyById = new Map();

  rawItems.forEach((item) => {
    const id = sanitizeText(item && item.id, 64);
    const qty = Number(item && (item.qty || item.quantity || 1));

    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
      throw httpError('Invalid cart item');
    }
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) {
      throw httpError(`Quantity must be between 1 and ${MAX_QTY}`);
    }

    const nextQty = (qtyById.get(id) || 0) + qty;
    if (nextQty > MAX_QTY) {
      throw httpError(`Quantity must be between 1 and ${MAX_QTY}`);
    }
    qtyById.set(id, nextQty);
  });

  return Array.from(qtyById.entries())
    .map(([id, qty]) => ({ id, qty }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

function parseImages(value) {
  try {
    const images = JSON.parse(value || '[]');
    return Array.isArray(images) ? images : [];
  } catch (e) {
    return [];
  }
}

async function buildOrderSummary(rawItems, couponValue) {
  const normalizedItems = normalizeCartItems(rawItems);
  const ids = normalizedItems.map((item) => item.id);
  const placeholders = ids.map(() => '?').join(',');

  const conn = await pool.getConnection();
  let rows;
  try {
    [rows] = await conn.execute(
      `SELECT id,name,description,price,category,images,stock,badge,rating FROM products WHERE id IN (${placeholders})`,
      ids
    );
  } finally {
    conn.release();
  }

  if (rows.length !== ids.length) {
    throw httpError('One or more cart items are no longer available');
  }

  const products = new Map(rows.map((row) => [row.id, row]));
  const items = normalizedItems.map(({ id, qty }) => {
    const product = products.get(id);
    const price = Number(product.price);
    const stock = Number(product.stock || 0);

    if (!Number.isSafeInteger(price) || price <= 0) {
      throw httpError('Invalid product price');
    }
    if (stock < qty) {
      throw httpError(`${product.name} has only ${stock} left in stock`);
    }

    const images = parseImages(product.images);
    return {
      id: product.id,
      name: product.name,
      description: product.description || '',
      category: product.category || '',
      image: images[0] || '',
      price,
      qty,
      lineTotal: price * qty,
    };
  });

  const subtotal = items.reduce((sum, item) => sum + item.lineTotal, 0);
  const couponCode = sanitizeText(couponValue, 32).toUpperCase();
  const discountPercent = couponCode ? COUPONS[couponCode] : 0;

  if (couponCode && !discountPercent) {
    throw httpError('Invalid coupon code');
  }

  const discount = discountPercent ? Math.round((subtotal * discountPercent) / 100) : 0;
  const shipping = subtotal > SHIPPING_THRESHOLD ? 0 : SHIPPING_AMOUNT;
  const total = Math.max(0, subtotal - discount + shipping);

  const hashInput = {
    items: items.map((item) => ({ id: item.id, qty: item.qty, price: item.price })),
    couponCode,
    subtotal,
    discount,
    shipping,
    total,
    currency: CURRENCY,
  };
  const cartHash = crypto.createHash('sha256').update(JSON.stringify(hashInput)).digest('hex');

  return {
    items,
    subtotal,
    discount,
    shipping,
    total,
    currency: CURRENCY,
    coupon: couponCode ? { code: couponCode, discountPercent } : null,
    cartHash,
  };
}

function publicOrderSummary(summary) {
  return {
    items: summary.items,
    subtotal: summary.subtotal,
    discount: summary.discount,
    shipping: summary.shipping,
    total: summary.total,
    currency: summary.currency,
    coupon: summary.coupon,
  };
}

function pendingOrderPayload(summary, shipping, intent) {
  return {
    status: 'pending',
    items: summary.items,
    coupon: summary.coupon,
    subtotal: summary.subtotal,
    discount: summary.discount,
    shipping: summary.shipping,
    shippingAddress: shipping,
    stripe: {
      paymentIntentId: intent.id,
      status: intent.status,
    },
    cartHash: summary.cartHash,
    createdAt: new Date().toISOString(),
  };
}

async function createPendingOrder({ orderId, userId, summary, shipping, intent }) {
  const payload = pendingOrderPayload(summary, shipping, intent);
  const conn = await pool.getConnection();
  try {
    await conn.execute(
      'INSERT INTO orders (id,user_id,total,currency,payment_intent_id,payload) VALUES (?,?,?,?,?,?)',
      [orderId, userId, summary.total, summary.currency.toUpperCase(), intent.id, JSON.stringify(payload)]
    );
  } finally {
    conn.release();
  }
}

async function sendAdminNotification(orderId, payload) {
  try {
    const items = (payload.items || []).map(i => `${i.name || i.id} x${i.qty}`).join('\n');
    const userEmail = payload.shippingAddress && payload.shippingAddress.email ? payload.shippingAddress.email : '[unknown]';
    const subject = `New order received — ${orderId}`;
    const text = `Order ID: ${orderId}\nTotal: ${payload.subtotal || payload.total} ${payload.currency || ''}\nCustomer: ${userEmail}\nItems:\n${items}`;

    if (mailTransport && ADMIN_EMAIL) {
      await mailTransport.sendMail({ from: SMTP_USER || 'no-reply@localhost', to: ADMIN_EMAIL, subject, text });
      console.log('Admin notification email sent for order', orderId);
    } else {
      console.log('Admin notification (console) for order', orderId, text);
    }
  } catch (e) {
    console.error('Failed to send admin notification', e.message || e);
  }
}

async function markOrderPaid(paymentIntentId, expectedUserId, intent) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [rows] = await conn.execute(
      'SELECT id,user_id,total,currency,payment_intent_id,payload FROM orders WHERE payment_intent_id = ? LIMIT 1 FOR UPDATE',
      [paymentIntentId]
    );

    if (!rows.length) {
      throw httpError('Order was not found for this payment', 404);
    }

    const order = rows[0];
    if (expectedUserId && order.user_id !== expectedUserId) {
      throw httpError('Payment does not belong to this user', 403);
    }

    const payload = parseOrderPayload(order.payload);
    if (intent) {
      if (Number(order.total) !== Number(intent.amount) || String(order.currency).toLowerCase() !== String(intent.currency).toLowerCase()) {
        throw httpError('Payment amount does not match order total');
      }
      if (payload.cartHash && intent.metadata.cartHash !== payload.cartHash) {
        throw httpError('Payment does not match this order');
      }
    }

    if (payload.status === 'paid') {
      await conn.commit();
      return { ...order, payload };
    }

    payload.status = 'paid';
    payload.paidAt = new Date().toISOString();
    if (!payload.stripe) payload.stripe = {};
    payload.stripe.status = 'succeeded';

    await conn.execute(
      'UPDATE orders SET payload = ? WHERE id = ?',
      [JSON.stringify(payload), order.id]
    );

    await conn.commit();

    // notify admin
    sendAdminNotification(order.id, payload).catch(()=>{});

    return { ...order, payload };
  } catch (e) {
    try {
      await conn.rollback();
    } catch (rollbackError) {}
    throw e;
  } finally {
    conn.release();
  }
}

app.get('/api/payment-config', (req, res) => {
  return res.json({
    publishableKey: isConfiguredStripeKey(stripePublishableKey, 'pk_') ? stripePublishableKey : '',
  });
});

app.post('/api/register', async (req, res) => {
  const { name, email, password } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'Missing fields' });
  try {
    const conn = await pool.getConnection();
    const [rows] = await conn.execute('SELECT id FROM users WHERE email = ?', [email]);
    if (rows.length) {
      conn.release();
      return res.status(400).json({ error: 'Email exists' });
    }
    const hash = await bcrypt.hash(password, 10);
    const id = 'u_' + Date.now();
    await conn.execute('INSERT INTO users (id,name,email,password_hash,role) VALUES (?, ?, ?, ?, ?)', [
      id,
      name || email.split('@')[0],
      email,
      hash,
      'user',
    ]);
    conn.release();
    const token = jwt.sign({ id, email, name, role: 'user' }, JWT_SECRET, { expiresIn: '7d' });
    return res.json({ token, user: { id, email, name, role: 'user' } });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Server error' });
  }
});

app.post('/api/login', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'Missing fields' });
  try {
    const conn = await pool.getConnection();
    const [rows] = await conn.execute('SELECT id,name,email,password_hash,role FROM users WHERE email = ?', [email]);
    conn.release();
    if (!rows.length) return res.status(400).json({ error: 'Invalid credentials' });
    const u = rows[0];
    const ok = await bcrypt.compare(password, u.password_hash);
    if (!ok) return res.status(400).json({ error: 'Invalid credentials' });
    const token = jwt.sign({ id: u.id, email: u.email, name: u.name, role: u.role }, JWT_SECRET, { expiresIn: '7d' });
    return res.json({ token, user: { id: u.id, email: u.email, name: u.name, role: u.role } });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Server error' });
  }
});

app.get('/api/me', ensureAuth, async (req, res) => {
  return res.json({ user: req.user });
});

app.post('/api/create-payment-intent', ensureAuth, async (req, res) => {
  if (!stripe) return res.status(503).json({ error: 'Stripe secret key is not configured' });

  try {
    const shipping = sanitizeShipping(req.body.shipping, true);
    const summary = await buildOrderSummary(req.body.items, req.body.coupon);
    const orderId = makeOrderId();

    const intent = await stripe.paymentIntents.create({
      amount: summary.total,
      currency: summary.currency,
      payment_method_types: ['card'],
      receipt_email: shipping.email,
      shipping: stripeShipping(shipping),
      metadata: {
        orderId,
        userId: req.user.id,
        cartHash: summary.cartHash,
      },
    });

    await createPendingOrder({
      orderId,
      userId: req.user.id,
      summary,
      shipping,
      intent,
    });

    return res.json({
      clientSecret: intent.client_secret,
      id: intent.id,
      orderId,
      summary: publicOrderSummary(summary),
    });
  } catch (e) {
    console.error(e);
    return res.status(e.statusCode || 500).json({ error: e.message || 'Stripe error' });
  }
});

app.post('/api/orders', ensureAuth, async (req, res) => {
  if (!stripe) return res.status(503).json({ error: 'Stripe secret key is not configured' });

  const paymentIntentId = sanitizeText(req.body.paymentIntentId, 128);
  if (!paymentIntentId) return res.status(400).json({ error: 'Payment intent is required' });

  try {
    const intent = await stripe.paymentIntents.retrieve(paymentIntentId);

    if (intent.status !== 'succeeded') {
      throw httpError('Payment has not completed');
    }
    if (intent.metadata.userId !== req.user.id) {
      throw httpError('Payment does not belong to this user', 403);
    }
    const order = await markOrderPaid(intent.id, req.user.id, intent);

    return res.json({
      ok: true,
      order: {
        id: order.id,
        total: order.total,
        currency: String(order.currency).toLowerCase(),
        paymentIntentId: intent.id,
        payload: order.payload,
      },
    });
  } catch (e) {
    console.error(e);
    return res.status(e.statusCode || 500).json({ error: e.message || 'Server error' });
  }
});

app.get('/api/products', async (req, res) => {
  try {
    const conn = await pool.getConnection();
    const [rows] = await conn.execute('SELECT id,name,description,price,original_price,category,images,stock,badge,rating FROM products ORDER BY created_at DESC');
    conn.release();
    return res.json({ products: rows });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Server error' });
  }
});

// Admin product management (requires admin)
app.get('/api/admin/products', ensureAuth, ensureAdmin, async (req, res) => {
  try {
    const conn = await pool.getConnection();
    const [rows] = await conn.execute('SELECT id,name,description,price,original_price,category,images,stock,badge,rating FROM products ORDER BY created_at DESC');
    conn.release();
    return res.json({ products: rows });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Server error' });
  }
});

app.post('/api/admin/products', ensureAuth, ensureAdmin, async (req, res) => {
  const p = req.body || {};
  const id = p.id || 'p_' + Date.now();
  const images = typeof p.images === 'string' ? p.images : JSON.stringify(p.images || []);
  try {
    const conn = await pool.getConnection();
    await conn.execute(
      'INSERT INTO products (id,name,description,price,original_price,category,images,stock,badge,rating) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [id, p.name || '', p.description || '', Number(p.price) || 0, p.original_price || null, p.category || '', images, Number(p.stock) || 0, p.badge || '', Number(p.rating) || 0]
    );
    conn.release();
    return res.json({ ok: true, id });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Server error' });
  }
});

app.put('/api/admin/products/:id', ensureAuth, ensureAdmin, async (req, res) => {
  const id = req.params.id;
  const p = req.body || {};
  const images = typeof p.images === 'string' ? p.images : JSON.stringify(p.images || []);
  try {
    const conn = await pool.getConnection();
    await conn.execute(
      'UPDATE products SET name=?,description=?,price=?,original_price=?,category=?,images=?,stock=?,badge=?,rating=? WHERE id=?',
      [p.name || '', p.description || '', Number(p.price) || 0, p.original_price || null, p.category || '', images, Number(p.stock) || 0, p.badge || '', Number(p.rating) || 0, id]
    );
    conn.release();
    return res.json({ ok: true });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Server error' });
  }
});

app.delete('/api/admin/products/:id', ensureAuth, ensureAdmin, async (req, res) => {
  const id = req.params.id;
  try {
    const conn = await pool.getConnection();
    await conn.execute('DELETE FROM products WHERE id = ?', [id]);
    conn.release();
    return res.json({ ok: true });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Server error' });
  }
});

if (process.env.SERVE_STATIC !== 'false') {
  const publicRoot = path.resolve(__dirname, '..');
  const htmlPages = new Set([
    'index.html',
    'about.html',
    'admin.html',
    'cart.html',
    'checkout.html',
    'login.html',
    'orders.html',
    'product.html',
    'register.html',
    'shop.html',
  ]);
  const assetFiles = new Set(['main.css', 'main.js', 'favicon.ico']);

  app.use('/js', express.static(path.join(publicRoot, 'js')));

  app.get('/', (req, res) => {
    res.sendFile(path.join(publicRoot, 'index.html'));
  });

  app.get('/:file', (req, res, next) => {
    const file = path.basename(req.params.file);
    if (!htmlPages.has(file) && !assetFiles.has(file)) return next();
    return res.sendFile(path.join(publicRoot, file));
  });
}

async function start() {
  try {
    await initDb();
    app.listen(PORT, () => console.log('Server listening on', PORT));
  } catch (e) {
    console.error('Failed to start', e);
  }
}

if (require.main === module) {
  start();
}

module.exports = app;
