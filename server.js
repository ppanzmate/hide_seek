const path = require('path');
const express = require('express');
const { createServer } = require('http');
const { Server } = require('socket.io');

const SEEKER_PIN = process.env.SEEKER_PIN || '1234';
const PORT = process.env.PORT || 3000;

const app = express();
app.use(express.static(path.join(__dirname, 'public')));
app.use('/werewolf', express.static(path.join(__dirname, 'werewolf')));

const httpServer = createServer(app);
const io = new Server(httpServer);

// zoneId -> { id, lat, lng, radius, open }
const zones = new Map();
// socket.id -> { lat, lng, zoneId, isSeeker }
const players = new Map();

let zoneCounter = 1;

function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function zoneForPoint(lat, lng) {
  for (const zone of zones.values()) {
    if (haversineMeters(lat, lng, zone.lat, zone.lng) <= zone.radius) {
      return zone.id;
    }
  }
  return null;
}

function isFiniteNumber(n) {
  return typeof n === 'number' && Number.isFinite(n);
}

function recomputePlayerZones() {
  for (const p of players.values()) {
    if (isFiniteNumber(p.lat) && isFiniteNumber(p.lng)) {
      p.zoneId = zoneForPoint(p.lat, p.lng);
    }
  }
}

function broadcastState() {
  const counts = new Map();
  for (const player of players.values()) {
    if (player.zoneId != null) {
      counts.set(player.zoneId, (counts.get(player.zoneId) || 0) + 1);
    }
  }

  const zonesOut = Array.from(zones.values()).map((z) => ({
    id: z.id,
    lat: z.lat,
    lng: z.lng,
    radius: z.radius,
    open: z.open,
    count: counts.get(z.id) || 0,
  }));

  const totalPlayers = Array.from(players.values()).filter((p) => !p.isSeeker).length;

  io.emit('state', { zones: zonesOut, totalPlayers });
}

io.on('connection', (socket) => {
  players.set(socket.id, { lat: null, lng: null, zoneId: null, isSeeker: false });
  broadcastState();

  socket.on('seeker:claim', (pin, ack) => {
    const ok = typeof pin === 'string' && pin === SEEKER_PIN;
    if (ok) {
      const player = players.get(socket.id);
      if (player) player.isSeeker = true;
    }
    if (typeof ack === 'function') ack({ ok });
    broadcastState();
  });

  socket.on('location:update', (data) => {
    if (!data || !isFiniteNumber(data.lat) || !isFiniteNumber(data.lng)) return;
    const player = players.get(socket.id);
    if (!player) return;
    player.lat = data.lat;
    player.lng = data.lng;
    player.zoneId = zoneForPoint(data.lat, data.lng);
    broadcastState();
  });

  socket.on('zone:create', (data) => {
    const player = players.get(socket.id);
    if (!player || !player.isSeeker) return;
    if (!data || !isFiniteNumber(data.lat) || !isFiniteNumber(data.lng) || !isFiniteNumber(data.radius)) return;
    if (data.radius <= 0 || data.radius > 5000) return;
    const id = `z${zoneCounter++}`;
    zones.set(id, { id, lat: data.lat, lng: data.lng, radius: data.radius, open: true });
    recomputePlayerZones();
    broadcastState();
  });

  socket.on('zone:resize', (data) => {
    const player = players.get(socket.id);
    if (!player || !player.isSeeker) return;
    if (!data || typeof data.zoneId !== 'string' || !isFiniteNumber(data.radius)) return;
    if (data.radius <= 0 || data.radius > 5000) return;
    const zone = zones.get(data.zoneId);
    if (!zone) return;
    zone.radius = data.radius;
    recomputePlayerZones();
    broadcastState();
  });

  socket.on('zone:toggle', (zoneId) => {
    const player = players.get(socket.id);
    if (!player || !player.isSeeker) return;
    const zone = zones.get(zoneId);
    if (!zone) return;
    zone.open = !zone.open;
    broadcastState();
  });

  socket.on('zone:delete', (zoneId) => {
    const player = players.get(socket.id);
    if (!player || !player.isSeeker) return;
    zones.delete(zoneId);
    recomputePlayerZones();
    broadcastState();
  });

  socket.on('disconnect', () => {
    players.delete(socket.id);
    broadcastState();
  });
});

httpServer.listen(PORT, () => {
  console.log(`Hide and seek map running on http://localhost:${PORT}`);
  console.log(`Seeker PIN: ${SEEKER_PIN}`);
});
