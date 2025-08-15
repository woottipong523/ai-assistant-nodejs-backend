import { Readable } from 'node:stream';

// ========= CONFIG =========
const OLLAMA = process.env.OLLAMA_URL || 'http://localhost:11434';
const GOOGLE_KEY = process.env.GOOGLE_CSE_KEY;
const GOOGLE_CX = process.env.GOOGLE_CSE_CX;
const ROUTER_MODEL = process.env.ROUTER_MODEL || 'llama3.1:latest';

// ========= Utils =========
const timeoutSignal = (ms) => AbortSignal.timeout(ms);

function setStreamHeaders(res) {
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.(); // สำคัญ: ให้ฝั่งเบราว์เซอร์เริ่มอ่านสตรีมได้เลย
}

async function pipeUpstreamToClient(upstream, req, res) {
    if (!upstream.ok || !upstream.body) {
        const text = await upstream.text().catch(() => '');
        res.status(upstream.status || 502).end(text || 'Upstream error');
        return;
    }
    const nodeStream = Readable.fromWeb(upstream.body);
    let closed = false;
    req.on('close', () => { closed = true; nodeStream.destroy(); });

    nodeStream.on('data', (chunk) => {
        res.write(chunk); // NDJSON จาก Ollama ไหลตรง ๆ
    });
    nodeStream.on('end', () => res.end());
    nodeStream.on('error', (err) => {
        if (!res.headersSent) res.status(502);
        res.end(JSON.stringify({ error: err.message || 'Upstream stream error' }) + '\n');
    });
}

// ========= Web search (Google CSE) =========
function stripHtml(html) {
    return html
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

async function googleSearch(query) {

    console.log(`Google search: ${query}`);

    const url = new URL('https://www.googleapis.com/customsearch/v1?key=AIzaSyCrTPF_SE-Xcef3N9v8ZIM6LZqRUzmnSHY&cx=13e126c502be44f21&q=' + encodeURIComponent(query));
    const rs = await fetch(url, { signal: timeoutSignal(15000) });

    if (!rs.ok) throw new Error(`CSE error ${rs.status}`);

    const json = await rs.json();
    const items = (json.items || []).slice(0, 3);
    return items
        .map((it) => ({ url: it.link, title: it.title, snippet: it.snippet }))
        .filter((v) => v.url);
}

async function fetchPageText(url) {
    try {
        const rs = await fetch(url, { signal: timeoutSignal(15000) });
        const html = await rs.text();
        return stripHtml(html).slice(0, 12000);
    } catch {
        return '';
    }
}

// ========= Router (ตัดสินใจก่อนจะค้นเว็บไหม) =========
function isGreetingOrChitchat(s) {
    const t = (s || '').trim();
    return t.length <= 12 || /(สวัสดี|หวัดดี|hello|hi|hey)\b/i.test(t);
}

function needsSearchHeuristic(qRaw) {
    const q = (qRaw || '').toLowerCase();
    if (isGreetingOrChitchat(q)) return false;
    if (/(คืออะไร|อธิบาย|สรุป|อย่างไร|ทำไม|ตัวอย่างโค้ด|แก้บัค|วิธี)/i.test(q)) return false;

    const timeWords = /(วันนี้|ล่าสุด|เมื่อวาน|เมื่อคืน|สด|อัปเดต|update|ปล่อย|ประกาศ|release)/i;
    const liveTopics = /(ราคาทอง|ทองคำ|หุ้น|btc|คริปโต|เรต|exchange rate|ผลบอล|คะแนน|ข่าว|สภาพอากาศ|เรท|หวย|ดัชนี)/i;

    if (timeWords.test(q) && liveTopics.test(q)) return true;
    return null; // ไม่ชัด → ให้โมเดลตัดสิน
}

async function shouldSearch(prompt) {
    // ใช้ heuristic อย่างเดียว
    return needsSearchHeuristic(prompt) ?? false;
}

// ========= Controller: /api/llm/ask/stream =========
export async function smartAskStream(req, res) {
    const { prompt } = req.body || {};
    if (!prompt) return res.status(400).json({ error: 'prompt is required' });

    setStreamHeaders(res);

    try {
        const needSearch = await shouldSearch(prompt);

        // A) ไม่ต้องค้นเว็บ → สตรีมจากโมเดลตรง
        if (!needSearch) {
            const upstream = await fetch(`${OLLAMA}/api/chat`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    model: 'llama3.1:latest',
                    stream: true,
                    messages: [
                        { role: 'system', content: 'ตอบกระชับ ชัดเจน เป็นภาษาไทย' },
                        { role: 'user', content: prompt }
                    ],
                    options: { temperature: 0.2 }
                }),
                signal: timeoutSignal(1000 * 60 * 5)
            });
            return pipeUpstreamToClient(upstream, req, res);
        }

        // B) ต้องค้นเว็บ → เตรียม context ก่อน แล้วค่อยสรุปด้วยโมเดล (สตรีมเฉพาะคำตอบ)
        const hits = await googleSearch(prompt);

        // ถ้าไม่พบผลลัพธ์จากเว็บ → fallback เป็นตอบจากโมเดลตรง
        if (hits.length === 0) {
            console.log("fallback");
            const upstream = await fetch(`${OLLAMA}/api/chat`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    model: 'llama3.1:latest',
                    stream: true,
                    messages: [
                        { role: 'system', content: 'ตอบกระชับ ชัดเจน เป็นภาษาไทย' },
                        { role: 'user', content: prompt }
                    ],
                    options: { temperature: 0.2 }
                }),
                signal: timeoutSignal(1000 * 60 * 5)
            });
            return pipeUpstreamToClient(upstream, req, res);
        }

        const pages = await Promise.all(hits.map(h => fetchPageText(h.url)));
        const sourcesBlock = hits.map((h, i) => `(${i + 1}) ${h.title || ''}\n${h.url}`).join('\n');
        const contextBlock = hits.map((h, i) =>
            `# Source ${i + 1}: ${h.url}\n${pages[i] || h.snippet || ''}`
        ).join('\n\n');


        const message = [
            { role: 'system', content: 'สรุปข้อมูลจากเว็บอย่างถูกต้อง กระชับ และแนบลิงก์ท้ายคำตอบ' },
            {
                role: 'user', content:
                    `คำถาม: ${prompt}
แหล่งข้อมูล:
${sourcesBlock}
เนื้อหาที่ดึงมา (อาจไม่ครบถ้วน):
${contextBlock}
โปรดสรุปเป็นภาษาไทย และแนบลิงก์ท้ายคำตอบเป็นข้อ ๆ`
            }
        ];

        console.log(message);

        const upstream = await fetch(`${OLLAMA}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: 'llama3.1:latest',
                stream: true,
                messages: message,
                options: { temperature: 0.2, num_predict: 512 }
            }),
            signal: timeoutSignal(1000 * 60 * 5)
        });

        return pipeUpstreamToClient(upstream, req, res);
    } catch (e) {
        if (!res.headersSent) res.status(500);
        res.end(JSON.stringify({ error: e?.message || 'smartAskStream failed' }) + '\n');
    }
}
