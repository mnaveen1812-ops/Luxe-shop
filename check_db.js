require('dotenv').config({ path: __dirname + '/.env' });
const mysql = require('mysql2/promise');

async function check(){
  const pool = mysql.createPool({
    host: process.env.MYSQL_HOST || '127.0.0.1',
    port: process.env.MYSQL_PORT ? Number(process.env.MYSQL_PORT) : 3306,
    user: process.env.MYSQL_USER || 'root',
    password: process.env.MYSQL_PASSWORD || '',
    connectionLimit: 5,
  });

  const conn = await pool.getConnection();
  try{
    const [dbs] = await conn.query("SHOW DATABASES LIKE 'luxe';");
    console.log('Database luxe present:', dbs.length > 0);

    const [tables] = await conn.query("SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA='luxe';");
    console.log('Tables in luxe:', tables.map(r=>r.TABLE_NAME));

    const [p] = await conn.query('SELECT COUNT(*) as cnt FROM luxe.products');
    const [u] = await conn.query('SELECT COUNT(*) as cnt FROM luxe.users');
    const [o] = await conn.query('SELECT COUNT(*) as cnt FROM luxe.orders');
    console.log('Counts — products:', p[0].cnt, 'users:', u[0].cnt, 'orders:', o[0].cnt);
  }catch(e){ console.error('Check error:', e.message); }
  finally{ conn.release(); await pool.end(); }
}

check();
