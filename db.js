'use strict';
// LAIKGEMS backend — simple JSON file database.
// Data survives restarts; single write lock to avoid concurrent writes.

const fs = require('fs');
const path = require('path');

const DB_PATH = path.join(__dirname, 'data.json');

const DEFAULT = {
  users: {},        // email -> {email,name,user,bio,pic,status,passHash,salt,created}
  contacts: {},     // ownerEmail -> [ [contactEmail, name], ... ]
  messages: {},     // {ownerA<->ownerB} key -> [ {who,to,text,type,time}, ... ]
};

let data = null;
let writeLock = Promise.resolve();

function load() {
  if (data) return data;
  try {
    const raw = fs.readFileSync(DB_PATH, 'utf8');
    data = mergeDefaults(JSON.parse(raw));
  } catch (e) {
    data = clone(DEFAULT);
  }
  return data;
}

function mergeDefaults(d) {
  const out = clone(DEFAULT);
  if (d.users) out.users = d.users;
  if (d.contacts) out.contacts = d.contacts;
  if (d.messages) out.messages = d.messages;
  return out;
}

function clone(o) {
  return JSON.parse(JSON.stringify(o));
}

function persist() {
  // chain writes so they never interleave
  writeLock = writeLock.then(() => {
    return new Promise((resolve, reject) => {
      fs.writeFile(DB_PATH, JSON.stringify(data, null, 2), 'utf8', (err) => {
        if (err) return reject(err);
        resolve();
      });
    });
  });
  return writeLock;
}

// ---- user helpers ----
function findUser(email) {
  const e = String(email || '').toLowerCase();
  return data.users[e] || null;
}

function normPhone(p){ return String(p||'').replace(/[^\d+]/g,''); }
function phoneKey(p){ return 'phone:' + normPhone(p); }

function findUserByPhone(phone) {
  const k = phoneKey(phone);
  return data.users[k] || null;
}

function upsertUser(rec) {
  if (rec.phone) {
    const k = phoneKey(rec.phone);
    data.users[k] = Object.assign({}, rec, { phone: normPhone(rec.phone) });
    return data.users[k];
  }
  const e = String(rec.email || '').toLowerCase();
  data.users[e] = Object.assign({}, rec, { email: e });
  return data.users[e];
}

function publicUser(u) {
  return {
    email: u.email || (u.phone ? ('phone:'+u.phone) : ''),
    phone: u.phone || '',
    name: u.name || u.email || (u.phone ? u.phone : ''),
    user: u.user || '',
    bio: u.bio || '',
    pic: u.pic || '',
    status: u.status || 'online',
    created: u.created || 0,
  };
}

function allPublicUsers() {
  return Object.keys(data.users).map((k) => publicUser(data.users[k]));
}

// ---- contacts ----
function getContacts(ownerEmail) {
  const o = String(ownerEmail || '').toLowerCase();
  return (data.contacts[o] || []).map((x) => x && x.slice ? x.slice() : x);
}

function addContact(ownerEmail, contactEmail, name) {
  const o = String(ownerEmail || '').toLowerCase();
  const c = String(contactEmail || '').toLowerCase();
  if (!o || !c || o === c) return getContacts(o);
  if (!data.contacts[o]) data.contacts[o] = [];
  if (!data.contacts[o].some((x) => x[0] === c)) {
    data.contacts[o].push([c, name || c]);
  }
  return getContacts(o);
}

function removeContact(ownerEmail, contactEmail) {
  const o = String(ownerEmail || '').toLowerCase();
  const c = String(contactEmail || '').toLowerCase();
  if (data.contacts[o]) {
    data.contacts[o] = data.contacts[o].filter((x) => x[0] !== c);
  }
  return getContacts(o);
}

// ---- messages ----
function chatKey(a, b) {
  const x = String(a || '').toLowerCase();
  const y = String(b || '').toLowerCase();
  return [x, y].sort().join('__');
}

function getChat(a, b) {
  return (data.messages[chatKey(a, b)] || []).slice();
}

function appendMessage(from, to, msg) {
  const k = chatKey(from, to);
  if (!data.messages[k]) data.messages[k] = [];
  msg.time = msg.time || new Date().toISOString();
  msg.from = String(from || '').toLowerCase();
  data.messages[k].push(msg);
  return msg;
}

function resetAll() {
  data = clone(DEFAULT);
  return persist();
}

module.exports = {
  load,
  persist,
  findUser,
  findUserByPhone,
  upsertUser,
  publicUser,
  allPublicUsers,
  getContacts,
  addContact,
  removeContact,
  getChat,
  appendMessage,
  resetAll,
};