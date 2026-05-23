const fs = require('fs');
require('dotenv').config({ path: __dirname + '/.env' });
const mysql = require('mysql2/promise');

async function run() {
  try {
    const sqlPath = `${__dirname}/create_tables.sql`;
    if (!fs.existsSync(sqlPath)) throw new Error('create_tables.sql not found');
    const sql = fs.readFileSync(sqlPath, 'utf8');

    const cfg = {
      host: process.env.MYSQL_HOST || '127.0.0.1',
      port: process.env.MYSQL_PORT || 3306,
      user: process.env.MYSQL_USER || 'root',
      password: process.env.MYSQL_PASSWORD || '',
      multipleStatements: true,
    };

    console.log('Connecting to MySQL...', cfg.host, cfg.port, cfg.user);
    const conn = await mysql.createConnection(cfg);
    console.log('Connected. Running SQL script...');
    await conn.query(sql);
    console.log('SQL script executed successfully.');
    await conn.end();
    process.exit(0);
  } catch (err) {
    console.error('Migration error:', err.message || err);
    process.exit(1);
  }
}

run();
