import { Router } from 'express';
import { smartAskStream } from '../controllers/llm.controller.js';

const router = Router();

router.post('/ask/stream', smartAskStream);

export default router;
