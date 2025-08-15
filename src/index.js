// backend/src/index.js
import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import path from 'path';
import authRoutes from './routes/auth.js';
import llmRoutes from './routes/llm.js';

import { errorHandler, notFound } from './middleware/error.js';
import './config/db.js';

dotenv.config();
const app = express();
app.use(cors());
app.use(express.json());
app.use('/uploads', express.static(path.join(process.cwd(), 'uploads')));

app.get('/', (req, res) => {
    res.json({ name: "AI Knowledge Backend" });
});
app.use('/api/auth', authRoutes);
app.use('/api/llm', llmRoutes);


// Error handlers
app.use(notFound);
app.use(errorHandler);

const port = process.env.PORT || 4000;
app.listen(port, () => console.log(`Server running on port ${port}`));

