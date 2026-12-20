// ===== PolyaChat server =====
const OWNER_PASSWORD = 'Owner2026'; // <-- смени админ-пароль до выкладки!
const express = require('express');
const http = require('http');
const crypto = require('crypto');
const path = require('path');
const app = express();
const server = http.createServer(app);
const { Server } = require('socket.io');
const io = new Server(server, { maxHttpBufferSize: 4e6 });

app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const DATA_FILE = path.join(__dirname, 'data.json');
let users = {};        // { login: {hash, salt} }
let bans = {};         // { login: {reason, until: ms|null} }
let channel = [];      // официальный канал
let chats = {};        // { id: {members:[], messages:[]} }
let nextId = 1;

try {
  if (require('fs').existsSync(DATA_FILE)) {
    const d = JSON.parse(require('fs').readFileSync(DATA_FILE));
    users = d.users || {}; bans = d.bans || {}; chats = d.chats || {}; channel = d.channel || [];
    nextId = d.nextId || 1;
  }
} catch(e) {}
function save() {
  try { require('fs').writeFileSync(DATA_FILE, JSON.stringify({users, bans, chats, channel, nextId})); } catch(e) {}
}

function hash(p, salt) { return crypto.scryptSync(p, salt, 32).toString('hex'); }

function isBanned(login) {
  const b = bans[login];
  if (!b) return null;
  if (b.until !== null) {
    if (Date.now() > b.until) { delete bans[login]; save(); return null; }
    return { reason: b.reason, until: b.until };
  }
  return { reason: b.reason, until: null };
}

const sessions = {}; // token -> login

app.post('/register', (req, res) => {
  const { login, password, adminPass } = req.body;
  if (!login || !password) return res.json({ok:false, error:'Заполни логин и пароль'});
  if (login === 'Owner' && adminPass !== OWNER_PASSWORD) return res.json({ok:false, error:'Неверный админ-пароль'});
  if (login !== 'Owner' && adminPass) return res.json({ok:false, error:'Админ-пароль нужен только для Owner'});
  if (users[login]) return res.json({ok:false, error:'Такой логин уже занят'});
  if (isBanned(login)) return res.json({ok:false, error:'Этот логин заблокирован'});
  const salt = crypto.randomBytes(8).toString('hex');
  users[login] = { hash: hash(password, salt), salt };
  save();
  const token = crypto.randomBytes(16).toString('hex');
  sessions[token] = login;
  res.json({ok:true, token, login});
});

app.post('/login', (req, res) => {
  const { login, password, adminPass } = req.body;
  if (!login || !password) return res.json({ok:false, error:'Заполни логин и пароль'});
  if (login === 'Owner' && adminPass !== OWNER_PASSWORD) return res.json({ok:false, error:'Неверный админ-пароль'});
  if (login !== 'Owner' && adminPass) return res.json({ok:false, error:'Админ-пароль нужен только для Owner'});
  const u = users[login];
  if (!u || u.hash !== hash(password, u.salt)) return res.json({ok:false, error:'Неверный логин или пароль'});
  const b = isBanned(login);
  if (b) {
    let untilText = b.until ? (' до ' + new Date(b.until).toLocaleString('ru-RU')) : ' навсегда';
    return res.json({ok:false, error:'Ты забанен: ' + (b.reason || 'без причины') + untilText});
  }
  const token = crypto.randomBytes(16).toString('hex');
  sessions[token] = login;
  res.json({ok:true, token, login});
});

io.use((socket, next) => {
  const token = socket.handshake.auth.token;
  if (sessions[token]) { socket.login = sessions[token]; next(); }
});

io.on('connection', (socket) => {
  const me = socket.login;
  socket.emit('init', { channel, login: me });

  socket.on('getChats', () => {
    const list = Object.values(chats).filter(c => c.members.includes(me))
      .map(c => ({ id: c.id, members: c.members }));
    socket.emit('chats', list);
  });

  socket.on('createChat', (membersStr, cb) => {
    let members = (membersStr || '').split(',').map(s => s.trim()).filter(Boolean);
    if (!members.includes(me)) members.push(me);
    members = [...new Set(members)];
    if (members.some(m => !users[m])) return cb && cb({ok:false, error:'Такого логина нет: ' + members.find(m => !users[m])});
    if (members.length > 25) return cb && cb({ok:false, error:'Максимум 25 человек'});
    const id = 'c' + (nextId++);
    chats[id] = { id, members, messages: [] };
    save();
    cb && cb({ok:true, id});
    io.emit('chatsChanged');
  });

  socket.on('openChat', (id) => {
    const c = chats[id];
    if (c && c.members.includes(me)) socket.join(id);
  });

  socket.on('message', ({target, text}) => {
    text = (text || '').slice(0, 2000);
    if (!text) return;
    if (isBanned(me)) { socket.emit('banned'); return; }
    let msg;
    if (target === 'channel') {
      if (me !== 'Owner') return;
      msg = { id: Date.now(), from: me, text, time: new Date().toLocaleTimeString('ru-RU', {hour:'2-digit',minute:'2-digit'}) };
      channel.push(msg); if (channel.length > 200) channel = channel.slice(-200);
      io.emit('msg', {target:'channel', msg});
    } else {
      const c = chats[target];
      if (!c || !c.members.includes(me)) return;
      msg = { id: Date.now(), from: me, text, time: new Date().toLocaleTimeString('ru-RU', {hour:'2-digit',minute:'2-digit'}) };
      c.messages.push(msg); if (c.messages.length > 200) c.messages = c.messages.slice(-200);
      io.to(target).emit('msg', {target, msg});
    }
    save();
  });

  socket.on('photo', ({target, data}) => {
    if (isBanned(me)) { socket.emit('banned'); return; }
    if (typeof data !== 'string' || data.length > 4_000_000) return;
    let msg;
    if (target === 'channel') {
      if (me !== 'Owner') return;
      msg = { id: Date.now(), from: me, photo: data, time: new Date().toLocaleTimeString('ru-RU', {hour:'2-digit',minute:'2-digit'}) };
      channel.push(msg); if (channel.length > 200) channel = channel.slice(-200);
      io.emit('msg', {target:'channel', msg});
    } else {
      const c = chats[target];
      if (!c || !c.members.includes(me)) return;
      msg = { id: Date.now(), from: me, photo: data, time: new Date().toLocaleTimeString('ru-RU', {hour:'2-digit',minute:'2-digit'}) };
      c.messages.push(msg); if (c.messages.length > 200) c.messages = c.messages.slice(-200);
      io.to(target).emit('msg', {target, msg});
    }
    save();
  });

  socket.on('deleteMsg', ({target, id}) => {
    const arr = target === 'channel' ? channel : (chats[target] ? chats[target].messages : null);
    if (!arr) return;
    const i = arr.findIndex(m => m.id === id);
    if (i < 0) return;
    if (me !== 'Owner' && arr[i].from !== me) return; // удалять может Owner и автор
    arr.splice(i, 1); save();
    if (target === 'channel') io.emit('msgDeleted', {target, id});
    else io.to(target).emit('msgDeleted', {target, id});
  });

  // ===== Панель PC (только Owner) =====
  socket.on('pcBan', ({login, reason, minutes}) => {
    if (me !== 'Owner' || !login) return;
    if (login === 'Owner') return;
    const m = parseInt(minutes, 10);
    bans[login] = { reason: (reason || 'без причины').slice(0, 300), until: isNaN(m) ? null : Date.now() + m*60000 };
    save();
  });

  socket.on('pcUnban', ({login}) => {
    if (me !== 'Owner' || !login) return;
    delete bans[login]; save();
  });

  socket.on('pcUsers', (cb) => {
    if (me !== 'Owner') return;
    cb && cb({ok:true, count: Object.keys(users).length});
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('PolyaChat running on port ' + PORT));
