'use strict';
// LAIKGEMS backend server — pure Node.js (http), no external dependencies.
// Runs on win32 and any VPS. Usage: node server.js   (default port 3000)
// Config via env: PORT, HOST.

const http = require('http');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const db = require('./db');

const HOST = process.env.HOST || '0.0.0.0';
const PORT = parseInt(process.env.PORT || '3000', 10);

db.load();

const MIME = {
  '.js': 'text/javascript; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

// Minimal .env loader (no external deps). Reads server/.env if present.
(function loadEnv(){
  try{
    const envPath = path.join(__dirname, '.env');
    if (!fs.existsSync(envPath)) return;
    fs.readFileSync(envPath, 'utf8').split(/\r?\n/).forEach(line=>{
      line=line.trim(); if(!line||line.startsWith('#'))return;
      const i=line.indexOf('='); if(i<=0)return;
      const k=line.slice(0,i).trim(); const v=line.slice(i+1).trim();
      if(k&&process.env[k]===undefined) process.env[k]=v.replace(/^["']|["']$/g,'');
    });
  }catch(e){}
})();

const TEXTBEE_API_KEY = process.env.TEXTBEE_API_KEY || '';
const TEXTBEE_BASE = process.env.TEXTBEE_BASE || 'https://api.textbee.dev/api/v1';
const OTP_TTL_MS = 10*60*1000; // 10 minutes
const OTP_COOLDOWN_MS = 60*1000; // 1 minute between sends to same number

// OTP store: phone -> { code, expiresAt, lastSentAt }
const otpStore = new Map();

async function sendSmsTextbee(phone, message){
  if(!TEXTBEE_API_KEY){ throw new Error('TEXTBEE_API_KEY не задан на сервере'); }
  const res = await fetch(TEXTBEE_BASE+'/gateway/send-sms', {
    method:'POST',
    headers:{ 'Content-Type':'application/json', 'x-api-key':TEXTBEE_API_KEY },
    body: JSON.stringify({ recipients:[phone], message })
  });
  const txt = await res.text();
  if(!res.ok) throw new Error('TextBee ' + res.status + ': ' + txt.slice(0,200));
  return txt;
}
function makeOtp(){ return String(crypto.randomInt(100000,1000000)); } // 6 digits

// ===== WebRTC call signaling (no websockets; simple polling queues) =====
// message stores per (from,to): array of {type,payload,ts}
const callMsgs = new Map(); // key 'from__to' -> array
function callKey(a,b){ return [String(a).toLowerCase(), String(b).toLowerCase()].sort().join('__'); }
function callPush(from,to,msg){
  const k=callKey(from,to);
  if(!callMsgs.has(k)) callMsgs.set(k,[]);
  callMsgs.get(k).push(Object.assign({from:String(from).toLowerCase(),to:String(to).toLowerCase(),ts:Date.now()},msg));
  // cap queue
  const arr=callMsgs.get(k); while(arr.length>200) arr.shift();
  return arr.length-1;
}
function callPoll(me,peer){
  const k=callKey(me,peer);
  const arr=callMsgs.get(k)||[];
  const mine=arr.filter(m=>m.to===String(me).toLowerCase());
  return mine.slice(-50);
}
function callConfirm(from,to,idx){
  const k=callKey(from,to);
  const arr=callMsgs.get(k);
  if(!arr)return;
  const target=arr[idx];
  if(target && target.to===String(from).toLowerCase()){
    // deliver to recipient: mark as read by removing (simple: move to delivered set)
  }
}

// ---------- security ----------
function hashPass(password, salt) {
  const s = salt || crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(String(password || ''), s, 64).toString('hex');
  return { salt: s, hash: h };
}

function verifyPass(password, salt, hash) {
  const h = crypto.scryptSync(String(password || ''), salt, 64).toString('hex');
  try { return crypto.timingSafeEqual(Buffer.from(h, 'hex'), Buffer.from(hash, 'hex')); }
  catch (e) { return false; }
}

// Sessions: token -> email (in-memory). Persist tokens across restarts in memory only;
// clients re-login if 401.
const sessions = new Map();

function makeToken() {
  return crypto.randomBytes(32).toString('hex');
}

// ---------- body ----------
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 5 * 1024 * 1024) { reject(new Error('payload too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS' });
  res.end(body);
}

function authToken(req) {
  const h = req.headers['authorization'] || '';
  const m = h.match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  return sessions.get(m[1]) || null;
}

// ---------- static app serving ----------
// Serve the messenger single-file app from ../messenger_v2.html when it exists.
const APP_HTML = path.join(__dirname, '..', 'messenger_v2.html');

function serveStatic(res, urlPath) {
  if (!fs.existsSync(APP_HTML)) return false;
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(fs.readFileSync(APP_HTML));
  return true;
}

// ---------- routes ----------
async function handle(req, res) {
  const url = new URL(req.url, 'http://' + req.headers.host);
  const p = url.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS' });
    return res.end();
  }

  // REST API
  if (p === '/api/register' && req.method === 'POST') {
    const b = JSON.parse(await readBody(req) || '{}');
    const email = String(b.email || '').toLowerCase();
    const pass = String(b.password || '');
    const name = String(b.name || '').trim() || email.split('@')[0];
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(res, 400, { error: 'Некорректный email' });
    if (pass.length < 4) return json(res, 400, { error: 'Пароль минимум 4 символа' });
    if (db.findUser(email)) return json(res, 409, { error: 'Такой пользователь уже зарегистрирован' });
    const { salt, hash } = hashPass(pass);
    const rec = db.upsertUser({ email, name, user: String(b.user || ''), bio: String(b.bio || ''), pic: String(b.pic || ''), status: 'online', passHash: hash, salt, created: Date.now() });
    await db.persist();
    const token = makeToken(); sessions.set(token, email);
    return json(res, 201, { token, user: db.publicUser(rec) });
  }

  if (p === '/api/login' && req.method === 'POST') {
    const b = JSON.parse(await readBody(req) || '{}');
    const email = String(b.email || '').toLowerCase();
    const u = db.findUser(email);
    if (!u || !verifyPass(b.password, u.salt, u.passHash)) return json(res, 401, { error: 'Неверный email или пароль' });
    const token = makeToken(); sessions.set(token, email);
    return json(res, 200, { token, user: db.publicUser(u) });
  }

  if (p === '/api/otp/request' && req.method === 'POST') {
    const b = JSON.parse(await readBody(req) || '{}');
    const phone = String(b.phone || '').replace(/[^\d+]/g, '');
    if (!/^\+?\d{8,15}$/.test(phone)) return json(res, 400, { error: 'Некорректный номер телефона' });
    const now = Date.now();
    const rec = otpStore.get(phone);
    if (rec && now - rec.lastSentAt < OTP_COOLDOWN_MS) {
      return json(res, 429, { error: 'Подождите минуту перед повторной отправкой' });
    }
    const code = makeOtp();
    otpStore.set(phone, { code, expiresAt: now + OTP_TTL_MS, lastSentAt: now });
    try {
      await sendSmsTextbee(phone, 'Ваш код входа в LAIKGEMS: ' + code + '. Действует 10 минут.');
      // optionally keep an eye on rate limits
      return json(res, 200, { ok: true, debug: TEXTBEE_API_KEY ? undefined : 'no-textbee-key' });
    } catch (e) {
      return json(res, 502, { error: 'SMS не отправлено: ' + e.message });
    }
  }

  if (p === '/api/otp/verify' && req.method === 'POST') {
    const b = JSON.parse(await readBody(req) || '{}');
    const phone = String(b.phone || '').replace(/[^\d+]/g, '');
    const code = String(b.code || '').trim();
    const rec = otpStore.get(phone);
    if (!rec) return json(res, 400, { error: 'Код не запрашивался. Нажмите «Отправить код»' });
    if (Date.now() > rec.expiresAt) return json(res, 400, { error: 'Код истёк. Запросите новый' });
    if (rec.code !== code) return json(res, 401, { error: 'Неверный код' });
    otpStore.delete(phone);
    // find existing user by phone or create one
    let u = db.findUserByPhone(phone);
    if (!u) {
      u = db.upsertUser({ name: 'Гость '+phone, phone: phone, created: Date.now() });
    }
    const token = makeToken(); sessions.set(token, u.phone || u.email);
    return json(res, 200, { token, user: db.publicUser(u) });
  }

  // ===== WebRTC call signaling endpoints =====
  if (p === '/api/call/send' && req.method === 'POST') {
    const me = authToken(req) || '';
    const b = JSON.parse(await readBody(req) || '{}');
    const peer = String(b.to || '').toLowerCase();
    const type = String(b.type || '');  // offer|answer|ice|hangup|ring
    if(!me) return json(res,401,{error:'no token'});
    const payload = b.payload || {};
    const idx = callPush(me, peer, { type, payload });
    return json(res, 200, { ok:true, idx });
  }

  if (p === '/api/call/poll' && req.method === 'GET') {
    const me = authToken(req) || '';
    const peer = String((url.searchParams.get('with')||'')).toLowerCase();
    if(!me) return json(res,401,{error:'no token'});
    const since = parseInt(url.searchParams.get('since')||'0',10);
    const arr = (callMsgs.get(callKey(me,peer))||[]).filter(m=>m.to===me && m.ts>since);
    return json(res, 200, { messages: arr, now: Date.now() });
  }

  if (p === '/api/logout' && req.method === 'POST') {
    const h = req.headers['authorization'] || '';
    const m = h.match(/^Bearer\s+(.+)$/i);
    if (m) sessions.delete(m[1]);
    return json(res, 200, { ok: true });
  }

  // authenticated below
  const email = authToken(req);
  if (p === '/api/users' && req.method === 'GET') {
    if (!email) return json(res, 401, { error: 'no token' });
    return json(res, 200, { users: db.allPublicUsers() });
  }

  if (p === '/api/me' && req.method === 'GET') {
    const u = db.findUser(email);
    if (!u) return json(res, 401, { error: 'no user' });
    return json(res, 200, { user: db.publicUser(u) });
  }

  if (p === '/api/update' && req.method === 'POST') {
    const u = db.findUser(email);
    if (!u) return json(res, 401, { error: 'no user' });
    const b = JSON.parse(await readBody(req) || '{}');
    u.name = String(b.name || u.name).trim() || u.name;
    u.user = String(b.user || u.user || '').trim();
    u.bio = String(b.bio || u.bio || '').trim();
    u.pic = String(b.pic || u.pic || '').trim();
    u.status = String(b.status || u.status || 'online').trim();
    const rec = db.upsertUser(u);
    await db.persist();
    return json(res, 200, { user: db.publicUser(rec) });
  }

  if (p === '/api/contacts' && req.method === 'GET') {
    if (!email) return json(res, 401, { error: 'no token' });
    const list = db.getContacts(email).map(([em, nm]) => {
      const u = db.findUser(em);
      return { email: em, name: u ? u.name : nm, user: u ? (u.user || '') : '', pic: u ? (u.pic || '') : '', status: u ? (u.status || 'online') : 'online' };
    });
    return json(res, 200, { contacts: list });
  }

  if (p === '/api/contacts' && req.method === 'POST') {
    const b = JSON.parse(await readBody(req) || '{}');
    const ce = String(b.email || '').toLowerCase();
    if (!db.findUser(ce)) return json(res, 404, { error: 'Пользователь не найден' });
    const list = db.addContact(email, ce, b.name);
    await db.persist();
    return json(res, 200, { contacts: list.map(([em, nm]) => { const u = db.findUser(em); return { email: em, name: u ? u.name : nm, user: u ? (u.user || '') : '', pic: u ? (u.pic || '') : '', status: u ? (u.status || 'online') : 'online' }; }) });
  }

  if (p === '/api/contacts' && req.method === 'DELETE') {
    const want = url.searchParams.get('email');
    const list = db.removeContact(email, want);
    await db.persist();
    return json(res, 200, { contacts: list.map(([em, nm]) => { const u = db.findUser(em); return { email: em, name: u ? u.name : nm, user: u ? (u.user || '') : '', pic: u ? (u.pic || '') : '', status: u ? (u.status || 'online') : 'online' }; }) });
  }

  if (p === '/api/chat' && req.method === 'GET') {
    const partner = url.searchParams.get('with') || '';
    const msgs = db.getChat(email, partner).slice(-200);
    return json(res, 200, { messages: msgs });
  }

  if (p === '/api/message' && req.method === 'POST') {
    const b = JSON.parse(await readBody(req) || '{}');
    const to = String(b.to || '').toLowerCase();
    if (!db.findUser(to)) return json(res, 404, { error: 'Получатель не найден' });
    const rec = db.appendMessage(email, to, { who: uName(email), to, text: String(b.text || '').slice(0, 5000), type: 'text' });
    await db.persist();
    return json(res, 201, { message: rec });
  }

  // static app
  if (serveStatic(res, p)) return;
  json(res, 404, { error: 'not found' });
}

function uName(email) {
  const u = db.findUser(email);
  return u ? u.name : email;
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    try { json(res, 500, { error: e.message }); }
    catch (_) { res.end('500'); }
  });
});

server.listen(PORT, HOST, () => {
  // eslint-disable-next-line no-console
  console.log('LAIKGEMS server running at http://' + (HOST === '0.0.0.0' ? 'localhost' : HOST) + ':' + PORT);
});