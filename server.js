// Ziggurat relay: lets players meet over the internet without opening anything on their routers. Every game
// connects OUT to this server with a WebSocket; the server passes messages between the players of a room.
// It knows nothing about any game: it only keeps rooms and forwards bytes.
//
//   node server.js              (PORT from the environment, else 8080)
//   free hosting: see README.md here (Render's free plan runs it as it is)
//
// Protocol. Text messages are JSON control messages:
//   game -> relay  {"op":"host","game":"plastic","max":2,"v":1}      open a room      -> {"op":"room","code":"K7QX","slot":0}
//                  {"op":"join","game":"plastic","code":"K7QX","v":1} join one        -> {"op":"joined","slot":1,"code":"K7QX"}
//                  {"op":"resume","code":"K7QX","token":"..."}   back after a dropped connection   -> {"op":"resumed","slot":1,...}
//                  {"op":"lock","on":true}       the host closes (or opens) the room to newcomers (a match has begun)
//                  {"op":"kick","slot":2}        the host sends someone away
//   relay -> game  {"op":"peer","slot":1,"on":true|false}   someone came or went (to everyone in the room)
//                  {"op":"away","slot":1} / {"op":"back","slot":1}   a connection dropped / came back: a dropped player's
//                  place is kept for HOLD seconds (room and joiners keep waiting, even for the host), then they are gone
//                  {"op":"closed","why":"..."}               the host left: the room is gone
//                  {"op":"error","msg":"..."}                a wrong code, a full room, another game...
// Binary messages: the first byte says who it is for (a slot; 255 = everyone else). The relay replaces that byte with
// the sender's slot and passes the rest on untouched. The host is slot 0.
"use strict";
const http = require("http");
const { WebSocketServer } = require("ws");

const PORT = Number(process.env.PORT || 8080);
const MAX_ROOMS = Number(process.env.MAX_ROOMS || 500);
const MAX_PLAYERS = 8;
const HOLD = 30;                                 // seconds a dropped player's place waits for them
const MAX_MESSAGE = 1 << 20;                     // 1 MB: a whole map's state fits, a flood does not
const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I: codes are read out loud and typed
const rooms = new Map();                         // code -> { game, max, locked, slots: [ws|null...] }
const started = Date.now();
let forwarded = 0;

function newCode() {
  for (let tries = 0; tries < 1000; tries++) {
    let c = "";
    for (let i = 0; i < 4; i++) c += LETTERS[Math.floor(Math.random() * LETTERS.length)];
    if (!rooms.has(c)) return c;
  }
  return null;
}
const crypto = require("crypto");
function token() { return crypto.randomBytes(12).toString("hex"); }
function send(ws, obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }
function everyone(room, obj, except) { for (const w of room.slots) if (w && !w.ghost && w !== except) send(w, obj); }
function live(w) { return w && !w.ghost && w.readyState === 1; }

// a dropped connection: keep the place, tell the others, and only give it up if nobody comes back in time
function drop(ws) {
  const room = ws.room && rooms.get(ws.room);
  if (!room || room.slots[ws.slot] !== ws) return;
  const slot = ws.slot;
  const ghost = { ghost: true, token: ws.token, code: ws.code, slot, room: ws.room };
  room.slots[slot] = ghost;
  everyone(room, { op: "away", slot }, ghost);
  ghost.timer = setTimeout(() => { if (room.slots[slot] === ghost) leave(ghost); }, HOLD * 1000);
}

function leave(ws) {
  const room = ws.room && rooms.get(ws.room);
  if (!room) return;
  const slot = ws.slot;
  if (room.slots[slot] !== ws) return;
  if (ws.timer) clearTimeout(ws.timer);
  room.slots[slot] = null;
  ws.room = null;
  if (slot === 0) {                              // the host went: the game is over for everyone
    for (const w of room.slots) if (w) { if (w.timer) clearTimeout(w.timer); if (w.ghost) continue; send(w, { op: "closed", why: "The host left" }); w.room = null; w.close(1000); }
    rooms.delete(ws.code);
  } else everyone(room, { op: "peer", slot, on: false });
}

const server = http.createServer((req, res) => {
  // a plain page: hosting services check it, and a visit wakes a sleeping free server up
  let players = 0;
  for (const r of rooms.values()) for (const w of r.slots) if (w && !w.ghost) players++;
  res.writeHead(200, { "content-type": "text/plain" });
  res.end(`ziggurat relay: ${rooms.size} rooms, ${players} players, up ${Math.round((Date.now() - started) / 60000)} min\n`);
});

const wss = new WebSocketServer({ server, maxPayload: MAX_MESSAGE });
wss.on("connection", (ws) => {
  ws.alive = true;
  ws.on("pong", () => { ws.alive = true; });
  ws.on("message", (data, isBinary) => {
    ws.alive = true;
    if (isBinary) {
      const room = ws.room && rooms.get(ws.room);
      if (!room || data.length < 1) return;
      const to = data[0];
      data[0] = ws.slot;                         // now it says who it is from
      if (to === 255) { for (const w of room.slots) if (live(w) && w !== ws) { w.send(data, { binary: true }); forwarded++; } }
      else { const w = room.slots[to]; if (live(w) && w !== ws) { w.send(data, { binary: true }); forwarded++; } }
      return;
    }
    let m;
    try { m = JSON.parse(data.toString()); } catch (e) { return send(ws, { op: "error", msg: "Bad message" }); }
    if (m.op === "host") {
      if (ws.room) leave(ws);
      if (rooms.size >= MAX_ROOMS) return send(ws, { op: "error", msg: "The relay is full, try again later" });
      const code = newCode();
      if (!code) return send(ws, { op: "error", msg: "No free room codes" });
      const max = Math.max(2, Math.min(MAX_PLAYERS, Number(m.max) || 2));
      const room = { game: String(m.game || ""), v: m.v || 0, max, locked: false, slots: new Array(max).fill(null) };
      room.slots[0] = ws;
      rooms.set(code, room);
      ws.room = code; ws.code = code; ws.slot = 0; ws.token = token();
      send(ws, { op: "room", code, slot: 0, max, token: ws.token });
    } else if (m.op === "join") {
      if (ws.room) leave(ws);
      const code = String(m.code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      const room = rooms.get(code);
      if (!room) return send(ws, { op: "error", msg: `No game with the code ${code || "(empty)"}` });
      if (room.game !== String(m.game || "")) return send(ws, { op: "error", msg: `That code is for another game (${room.game})` });
      if ((room.v || 0) !== (m.v || 0)) return send(ws, { op: "error", msg: "The host has another version of the game" });
      if (room.locked) return send(ws, { op: "error", msg: "That game has already begun" });
      const slot = room.slots.indexOf(null);
      if (slot < 0) return send(ws, { op: "error", msg: "That game is full" });
      room.slots[slot] = ws;
      ws.room = code; ws.code = code; ws.slot = slot; ws.token = token();
      send(ws, { op: "joined", slot, code, max: room.max, token: ws.token });
      for (let s = 0; s < room.slots.length; s++) if (room.slots[s] && s !== slot) send(ws, { op: "peer", slot: s, on: true });
      everyone(room, { op: "peer", slot, on: true }, ws);
    } else if (m.op === "resume") {
      if (ws.room) leave(ws);
      const code = String(m.code || "").toUpperCase();
      const room = rooms.get(code);
      const slot = room ? room.slots.findIndex((w) => w && w.ghost && w.token === m.token) : -1;
      if (slot < 0) return send(ws, { op: "error", msg: "That game is gone" });
      const ghost = room.slots[slot];
      clearTimeout(ghost.timer);
      room.slots[slot] = ws;
      ws.room = code; ws.code = code; ws.slot = slot; ws.token = ghost.token;
      send(ws, { op: "resumed", slot, code, max: room.max, token: ws.token });
      everyone(room, { op: "back", slot }, ws);
    } else if (m.op === "lock") {
      const room = ws.room && rooms.get(ws.room);
      if (room && ws.slot === 0) room.locked = !!m.on;
    } else if (m.op === "kick") {
      const room = ws.room && rooms.get(ws.room);
      const w = room && ws.slot === 0 && room.slots[m.slot];
      if (w && w !== ws) { if (!w.ghost) send(w, { op: "closed", why: "The host sent you away" }); leave(w); if (!w.ghost) w.close(1000); }
    }
  });
  // a clean goodbye (code 1000, the game quitting or leaving) frees the place now; anything else may come back
  ws.on("close", (code) => { if (code === 1000) leave(ws); else drop(ws); });
  ws.on("error", () => drop(ws));
});

// connections that stopped answering (a closed laptop) are dropped, so their rooms free up
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    ws.ping();
  }
}, 30000);

server.listen(PORT, () => console.log(`ziggurat relay on port ${PORT}`));
