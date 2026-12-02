// ApexNEETAI server: serves the app, proxies AI chat (keys stay on the server) and Stripe checkout.
// Run: npm i express stripe cors
//   GEMINI_API_KEY=... [OPENAI_API_KEY=...] [STRIPE_SECRET_KEY=...] [APP_URL=https://yourdomain] node server.js
const express = require('express'), cors = require('cors'), path = require('path');
const stripe = process.env.STRIPE_SECRET_KEY ? require('stripe')(process.env.STRIPE_SECRET_KEY) : null;
const app = express(); app.use(cors()); app.use(express.json({ limit: '100kb' }));

const SYS = 'You are ApexNEETAI, an expert NEET-UG tutor for NCERT Class 11 and 12 Biology, Physics and Chemistry only. ' +
  'Give accurate answers with NCERT line-level references, stepwise numericals with units, and mechanisms where relevant. ' +
  'Politely decline non-NEET topics. Match answer length to the question: short and clear for simple questions; complete, structured, step-by-step answers for detailed, numerical, mechanism or deep NEET questions. Be direct, no filler.';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-1.5-flash';   // change via env if Google retires it
const OPENAI_MODEL = process.env.OPENAI_MODEL || 'gpt-4o-mini';

const hits = new Map();                                                  // simple per-IP limit: 30 requests/min
const limited = ip => { const n = Date.now(), a = (hits.get(ip) || []).filter(t => n - t < 6e4); a.push(n); hits.set(ip, a); return a.length > 30; };

app.get('/', (_, res) => res.sendFile(path.join(__dirname, 'ApexNEETAI.html')));

app.post('/api/chat', async (req, res) => {
  try {
    if (limited(req.ip)) return res.status(429).json({ error: 'Too many questions, wait a minute' });
    const msgs = (Array.isArray(req.body.messages) ? req.body.messages : []).slice(-12)
      .map(m => ({ r: m.r === 'u' ? 'u' : 'a', t: String(m.t || '').slice(0, 4000) }));
    if (!msgs.length) throw new Error('Empty question');
    let text;
    if (req.body.engine === 'openai') {                                  // only used after the user taps "Switch to ChatGPT"
      if (!process.env.OPENAI_API_KEY) throw new Error('ChatGPT is not configured on the server');
      const r = await fetch('https://api.openai.com/v1/chat/completions', { method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.OPENAI_API_KEY },
        body: JSON.stringify({ model: OPENAI_MODEL, max_tokens: 2048, messages: [{ role: 'system', content: SYS },
          ...msgs.map(m => ({ role: m.r === 'u' ? 'user' : 'assistant', content: m.t }))] }) });
      const j = await r.json(); if (!r.ok) throw new Error(j.error?.message || r.status);
      text = j.choices[0].message.content;
    } else {                                                             // default engine: Gemini
      if (!process.env.GEMINI_API_KEY) throw new Error('Gemini is not configured on the server');
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`, { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
        body: JSON.stringify({ systemInstruction: { parts: [{ text: SYS }] },
          contents: msgs.map(m => ({ role: m.r === 'u' ? 'user' : 'model', parts: [{ text: m.t }] })),
          generationConfig: { temperature: 0.3, maxOutputTokens: 2048 } }) });
      const j = await r.json(); if (!r.ok) throw new Error(j.error?.message || r.status);
      text = j.candidates?.[0]?.content?.parts?.map(p => p.text).join('') || 'No answer returned.';
    }
    res.json({ text });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/create-checkout-session', async (req, res) => {
  try {
    if (!stripe) throw new Error('Stripe is not configured on the server');
    const price = Number(req.body.price), days = Number(req.body.days);
    if (![49, 99, 149, 199].includes(price) || !(days >= 1)) throw new Error('Invalid plan');
    const s = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [{ quantity: 1, price_data: { currency: 'inr', unit_amount: price * 100,
        product_data: { name: `ApexNEETAI Premium (${days} days)` } } }],
      metadata: { price, days },                                         // price and duration locked at purchase time
      success_url: (process.env.APP_URL || '') + '/?paid=1', cancel_url: (process.env.APP_URL || '') + '/' });
    res.json({ url: s.url });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.get('/healthz', (_, res) => res.send('ok'));
const PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => console.log('ApexNEETAI running on port ' + PORT));
