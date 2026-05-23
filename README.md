LUXE Backend — Quick Start

1) Copy `.env.example` to `.env` and fill:

- MYSQL_HOST, MYSQL_PORT, MYSQL_USER, MYSQL_PASSWORD, MYSQL_DATABASE
- JWT_SECRET (long random string)
- STRIPE_SECRET_KEY (server-side secret key)
- STRIPE_PUBLISHABLE_KEY (browser publishable key)
- STRIPE_WEBHOOK_SECRET (optional, for verified Stripe webhooks)

2) Create DB tables:

```sql
mysql -u root -p < create_tables.sql
```

3) Install and run:

```bash
cd backend
npm install
npm start
```

Docker / Compose

- Build and run the full stack (MySQL + backend + Adminer GUI):

```bash
docker-compose up --build -d
```

This also runs the database migration and demo seed scripts before the backend starts.

- Visit Adminer at `http://localhost:8080` and connect using:
	- System: MySQL
	- Server: db
	- Username: root
	- Password: (value of `MYSQL_PASSWORD` in `backend/.env`, default `naveen@2006`)
	- Database: luxe

- To stop:

```bash
docker-compose down
```

4) Configure frontend: set `window.BACKEND_URL` and `window.STRIPE_PUBLISHABLE_KEY` in `js/backend-config.js`.

Payments:
- The backend calculates order totals from the products table. Do not accept totals from the browser.
- The checkout page creates a pending order and PaymentIntent through `/api/create-payment-intent`, confirms it with Stripe.js, then saves the order through `/api/orders` after the backend verifies the paid PaymentIntent.
- Stripe webhooks can mark pending orders paid even if the customer closes the browser after payment.
- Configure a Stripe webhook to `/api/webhooks/stripe` when deploying.

Security:
- Use HTTPS in production.
- Use a strong `JWT_SECRET` and secure database credentials.
- This backend is a minimal example; consider production hardening.
