import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { pool } from '../config/db.js';

export const register = async (req, res) => {
  const { email, password, name } = req.body;
  const [rows] = await pool.query('SELECT id FROM users WHERE email = ?', [email]);
  if (rows.length) return res.status(400).json({ message: 'Email exists' });
  const hash = await bcrypt.hash(password, 10);
  const [result] = await pool.query(
    'INSERT INTO users (email,password_hash,name,role_id) VALUES (?,?,?,3)',
    [email, hash, name]
  );
  res.json({ id: result.insertId, email, name });
};

export const login = async (req, res) => {
  const { email, password } = req.body;
  const [rows] = await pool.query('SELECT id,password_hash,name,role_id FROM users WHERE email = ?', [email]);
  if (!rows.length) return res.status(401).json({ message: 'Invalid login' });
  const user = rows[0];

  const ok = await bcrypt.compare(password, user.password_hash);
  if (!ok) return res.status(401).json({ message: 'Invalid login' });
  const token = jwt.sign({ id: user.id, email, role_id: user.role_id }, process.env.JWT_SECRET, { expiresIn: '8h' });
  res.json({ token, user: { id: user.id, email, name: user.name } });
};
