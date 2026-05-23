require('dotenv').config({ path: __dirname + '/.env' });
const mysql = require('mysql2/promise');
const bcrypt = require('bcrypt');

const demoProducts = [
  { id: 'p_1', name: 'Luxe Leather Tote', description: 'Premium full-grain leather tote for everyday carry.', price: 12999, original_price: 19999, category: 'Bags', images: JSON.stringify(['images/tote.jpg']), stock: 12, badge: 'Bestseller', rating: 4.7 },
  { id: 'p_2', name: 'Silk Scarf', description: 'Handmade silk scarf with seasonal prints.', price: 2999, original_price: 4999, category: 'Accessories', images: JSON.stringify(['images/scarf.jpg']), stock: 30, badge: '', rating: 4.3 },
  { id: 'p_3', name: 'Minimal Wallet', description: 'Slim wallet in fine calfskin leather.', price: 3499, original_price: 0, category: 'Accessories', images: JSON.stringify(['images/wallet.jpg']), stock: 20, badge: 'New', rating: 4.5 }
];

async function run(){
  const pool = mysql.createPool({
    host: process.env.MYSQL_HOST || '127.0.0.1',
    port: process.env.MYSQL_PORT ? Number(process.env.MYSQL_PORT) : 3306,
    user: process.env.MYSQL_USER || 'root',
    password: process.env.MYSQL_PASSWORD || '',
    database: process.env.MYSQL_DATABASE || 'luxe',
    connectionLimit: 5,
    namedPlaceholders: true,
  });

  const conn = await pool.getConnection();
  try{
    // Insert products if not exist
    for(const p of demoProducts){
      const [rows] = await conn.execute('SELECT id FROM products WHERE id=?', [p.id]);
      if (!rows.length){
        await conn.execute('INSERT INTO products (id,name,description,price,original_price,category,images,stock,badge,rating) VALUES (?,?,?,?,?,?,?,?,?,?)', [p.id,p.name,p.description,p.price,p.original_price,p.category,p.images,p.stock,p.badge,p.rating]);
        console.log('Inserted product', p.id);
      } else console.log('Product exists', p.id);
    }

    // Create admin user
    const adminEmail = 'admin@luxe.test';
    const [urows] = await conn.execute('SELECT id FROM users WHERE email=?', [adminEmail]);
    if (!urows.length){
      const pw = 'admin123';
      const hash = await bcrypt.hash(pw, 10);
      const id = 'u_admin';
      await conn.execute('INSERT INTO users (id,name,email,password_hash,role) VALUES (?,?,?,?,?)', [id, 'Admin', adminEmail, hash, 'admin']);
      console.log('Inserted admin user', adminEmail, 'password=admin123');
    } else console.log('Admin exists');

    console.log('Done.');
  }catch(e){ console.error('Seed error', e); }
  finally{ conn.release(); await pool.end(); }
}

run();
