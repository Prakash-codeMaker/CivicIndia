import express from 'express';
import rateLimit from 'express-rate-limit';

const app = express();
app.use(express.json({ limit: '50kb' }));

const limiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, slow down.' },
});
app.use(limiter);

const MAX_PROMPT_LENGTH = 16_000;
const MAX_AUTH_TOKEN_LENGTH = 4096;
const MAX_UPSTREAM_RESPONSE_BYTES = 1024 * 1024;
const BANNED = ['bomb', 'terror', 'kill', 'attack', 'illegal'];

const containsBanned = (text) => {
  if (typeof text !== 'string') return false;
  const lower = text.toLowerCase();
  return BANNED.some(word => lower.includes(word));
};

app.post('/llm', async (req, res) => {
  try {
    const authorization = req.get('authorization') || '';
    if (!authorization.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Missing or invalid Authorization header' });
    }

    const apiKey = authorization.slice('Bearer '.length).trim();
    if (!apiKey || apiKey.length > MAX_AUTH_TOKEN_LENGTH) {
      return res.status(401).json({ error: 'Missing or invalid Authorization token' });
    }

    const { model, prompt } = req.body || {};
    if (typeof prompt !== 'string' || !prompt.trim()) {
      return res.status(400).json({ error: 'A non-empty prompt is required' });
    }
    if (prompt.length > MAX_PROMPT_LENGTH) {
      return res.status(413).json({ error: 'Prompt is too long' });
    }
    if (model !== undefined && (typeof model !== 'string' || model.length > 100)) {
      return res.status(400).json({ error: 'Invalid model value' });
    }

    if (containsBanned(prompt)) {
      return res.status(400).json({ error: 'Prompt failed moderation' });
    }

    // If BACKEND_LLM_URL is configured, proxy to it. Otherwise return a safe mock.
    const backend = process.env.BACKEND_LLM_URL;
    if (!backend) {
      return res.json({ text: `Mock response for model=${model || 'unknown'}: ${prompt.slice(0, 200)}` });
    }

    let backendUrl;
    try {
      backendUrl = new URL(backend);
    } catch {
      return res.status(503).json({ error: 'LLM backend is not configured correctly' });
    }

    // BACKEND_LLM_URL is operator-controlled. Require HTTPS for remote backends;
    // permit HTTP only for local development endpoints.
    const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
    if (backendUrl.protocol !== 'https:' &&
        !(backendUrl.protocol === 'http:' && localHosts.has(backendUrl.hostname))) {
      return res.status(503).json({ error: 'Remote LLM backends must use HTTPS' });
    }

    const upstream = await fetch(backendUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ model, prompt }),
      signal: AbortSignal.timeout(15_000),
      redirect: 'error',
    });

    const declaredLength = Number(upstream.headers.get('content-length') || 0);
    if (declaredLength > MAX_UPSTREAM_RESPONSE_BYTES) {
      return res.status(502).json({ error: 'LLM backend response is too large' });
    }

    const responseText = await upstream.text();
    if (Buffer.byteLength(responseText, 'utf8') > MAX_UPSTREAM_RESPONSE_BYTES) {
      return res.status(502).json({ error: 'LLM backend response is too large' });
    }

    let data;
    try {
      data = JSON.parse(responseText);
    } catch {
      return res.status(502).json({ error: 'LLM backend returned invalid JSON' });
    }
    return res.status(upstream.status).json(data);
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      return res.status(504).json({ error: 'LLM backend timed out' });
    }
    console.error('Proxy error:', error?.name || 'unknown');
    return res.status(502).json({ error: 'LLM proxy request failed' });
  }
});

const port = process.env.PORT || 8081;
const host = process.env.SERVICE_HOST || '127.0.0.1';
app.listen(port, host, () => {
  console.log(`LLM proxy listening on http://${host}:${port}/llm`);
});

export default app;
