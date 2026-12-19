const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const { assignChallenge, logEvent, getRanking, getActivePlayers } = require('../gameLogic');

function getRoomState(roomId) {
  const room = db.prepare('SELECT * FROM rooms WHERE id = ?').get(roomId);
  if (!room) return null;
  const players = db.prepare('SELECT id, name, skips_left, is_host FROM players WHERE room_id = ?').all(roomId);
  const { c: ndCount } = db.prepare(
    "SELECT COUNT(*) as c FROM challenges WHERE room_id = ? AND status = 'pending' AND denounceable = 0"
  ).get(roomId);
  return {
    code: room.code,
    status: room.status,
    config: JSON.parse(room.config_json),
    players: players.map(p => ({ id: p.id, name: p.name, skipsLeft: p.skips_left, isHost: !!p.is_host })),
    hasNonDenounceable: ndCount > 0,
  };
}

function findSocket(io, playerId) {
  return [...io.sockets.sockets.values()].find(s => s.data.playerId === playerId);
}

function registerHandlers(io, socket) {

  // --- JOIN ROOM ---
  socket.on('join_room', ({ code, name, token }) => {
    const room = db.prepare("SELECT * FROM rooms WHERE code = ? AND status = 'waiting'").get(code?.toUpperCase());
    if (!room) return socket.emit('error', { message: 'Sala no encontrada o ya iniciada' });

    let player = token ? db.prepare('SELECT * FROM players WHERE token = ?').get(token) : null;
    if (player && player.room_id !== room.id) player = null;

    if (!player) {
      const taken = db.prepare('SELECT id FROM players WHERE room_id = ? AND name = ?').get(room.id, name);
      if (taken) return socket.emit('error', { message: 'Ese nombre ya está en uso en esta sala' });

      const isFirstPlayer = db.prepare('SELECT COUNT(*) as c FROM players WHERE room_id = ?').get(room.id).c === 0;
      const newToken = uuidv4();
      const newId = uuidv4();
      db.prepare(
        'INSERT INTO players (id, room_id, name, socket_id, skips_left, token, is_host) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(newId, room.id, name, socket.id, 5, newToken, isFirstPlayer ? 1 : 0);
      player = db.prepare('SELECT * FROM players WHERE id = ?').get(newId);
    } else {
      db.prepare('UPDATE players SET socket_id = ? WHERE id = ?').run(socket.id, player.id);
    }

    socket.join(room.code);
    socket.data.playerId = player.id;
    socket.data.roomCode = room.code;
    socket.data.roomId = room.id;

    socket.emit('joined', { token: player.token, playerId: player.id, isHost: !!player.is_host });
    io.to(room.code).emit('room_state', getRoomState(room.id));
  });

  // --- RECONNECT ---
  socket.on('reconnect_player', ({ token }) => {
    const player = token ? db.prepare('SELECT * FROM players WHERE token = ?').get(token) : null;
    if (!player) return socket.emit('reconnect_failed', { reason: 'invalid_token' });

    const room = db.prepare('SELECT * FROM rooms WHERE id = ?').get(player.room_id);
    if (!room) return socket.emit('reconnect_failed', { reason: 'room_not_found' });

    db.prepare('UPDATE players SET socket_id = ? WHERE id = ?').run(socket.id, player.id);
    socket.join(room.code);
    socket.data.playerId = player.id;
    socket.data.roomCode = room.code;
    socket.data.roomId = room.id;

    socket.emit('joined', { token: player.token, playerId: player.id, isHost: !!player.is_host });
    socket.emit('room_state', getRoomState(room.id));

    if (room.status === 'playing') {
      const activeChallenge = db.prepare(
        "SELECT * FROM challenges WHERE executor_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 1"
      ).get(player.id);
      if (activeChallenge) {
        const target = activeChallenge.target_id
          ? db.prepare('SELECT name FROM players WHERE id = ?').get(activeChallenge.target_id)
          : null;
        socket.emit('new_challenge', { id: activeChallenge.id, text: activeChallenge.text, targetName: target?.name ?? null, denounceable: !!activeChallenge.denounceable });
      }
    } else if (room.status === 'ended') {
      socket.emit('game_ended', { ranking: getRanking(room.id) });
    }
  });

  // --- REJOIN (when token is gone but room still active) ---
  socket.on('rejoin_room', ({ code, name }) => {
    if (!code || !name) return socket.emit('error', { message: 'Código y nombre requeridos' });

    const room = db.prepare('SELECT * FROM rooms WHERE code = ?').get(code.toUpperCase());
    if (!room) return socket.emit('error', { message: 'Sala no encontrada' });

    const player = db.prepare('SELECT * FROM players WHERE room_id = ? AND name = ?').get(room.id, name.trim());
    if (!player) return socket.emit('error', { message: 'No hay ningún jugador con ese nombre en esta sala' });

    const newToken = require('uuid').v4();
    db.prepare('UPDATE players SET socket_id = ?, token = ? WHERE id = ?').run(socket.id, newToken, player.id);
    socket.join(room.code);
    socket.data.playerId = player.id;
    socket.data.roomCode = room.code;
    socket.data.roomId = room.id;

    socket.emit('joined', { token: newToken, playerId: player.id, isHost: !!player.is_host });
    socket.emit('room_state', getRoomState(room.id));

    if (room.status === 'playing') {
      const activeChallenge = db.prepare(
        "SELECT * FROM challenges WHERE executor_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 1"
      ).get(player.id);
      if (activeChallenge) {
        const target = activeChallenge.target_id
          ? db.prepare('SELECT name FROM players WHERE id = ?').get(activeChallenge.target_id)
          : null;
        socket.emit('new_challenge', { id: activeChallenge.id, text: activeChallenge.text, targetName: target?.name ?? null, denounceable: !!activeChallenge.denounceable });
      }
    } else if (room.status === 'ended') {
      socket.emit('game_ended', { ranking: getRanking(room.id) });
    }
  });

  // --- UPDATE CONFIG ---
  socket.on('update_config', ({ categories }) => {
    const { playerId, roomId, roomCode } = socket.data;
    if (!playerId) return;
    const player = db.prepare('SELECT * FROM players WHERE id = ?').get(playerId);
    if (!player?.is_host) return;
    const room = db.prepare('SELECT * FROM rooms WHERE id = ?').get(roomId);
    if (room.status !== 'waiting') return;

    const config = JSON.parse(room.config_json);
    if (categories) config.categories = categories;
    db.prepare('UPDATE rooms SET config_json = ? WHERE id = ?').run(JSON.stringify(config), roomId);
    io.to(roomCode).emit('room_state', getRoomState(roomId));
  });

  // --- START GAME ---
  socket.on('start_game', () => {
    const { playerId, roomId, roomCode } = socket.data;
    if (!playerId) return;
    const player = db.prepare('SELECT * FROM players WHERE id = ?').get(playerId);
    if (!player?.is_host) return socket.emit('error', { message: 'Solo el host puede iniciar la partida' });

    const room = db.prepare('SELECT * FROM rooms WHERE id = ?').get(roomId);
    if (room.status !== 'waiting') return;

    const players = getActivePlayers(roomId);
    if (players.length < 2) return socket.emit('error', { message: 'Se necesitan al menos 2 jugadores' });

    db.prepare("UPDATE rooms SET status = 'playing' WHERE id = ?").run(roomId);
    io.to(roomCode).emit('game_started');

    for (const p of players) {
      const challenge = assignChallenge(roomId, p.id);
      if (!challenge) continue;
      const ps = findSocket(io, p.id);
      if (ps) ps.emit('new_challenge', { id: challenge.id, text: challenge.text, targetName: challenge.targetName, denounceable: challenge.denounceable });
    }
  });

  // --- CHALLENGE DONE ---
  socket.on('challenge_done', ({ challengeId }) => {
    const { playerId, roomId, roomCode } = socket.data;
    if (!playerId) return;

    const challenge = db.prepare('SELECT * FROM challenges WHERE id = ? AND executor_id = ?').get(challengeId, playerId);
    if (!challenge || challenge.status !== 'pending') return socket.emit('error', { message: 'Reto no válido' });

    db.prepare("UPDATE challenges SET status = 'done' WHERE id = ?").run(challengeId);
    logEvent(roomId, 'challenge_done', { executorId: playerId, challengeId });

    // Executor name for the drink notification
    const executor = db.prepare('SELECT name FROM players WHERE id = ?').get(playerId);

    if (challenge.target_id) {
      // 1-on-1: target gets a drink notification with who did it
      logEvent(roomId, 'drink', { targetId: challenge.target_id, challengeId });
      const targetSocket = findSocket(io, challenge.target_id);
      if (targetSocket) targetSocket.emit('drink', { executorName: executor?.name });
    }
    // Group challenges: no drink sent — the challenge text itself describes what happens

    // Assign new challenge to executor
    const newChallenge = assignChallenge(roomId, playerId);
    if (newChallenge) {
      io.to(roomCode).emit('room_state', getRoomState(roomId));
      socket.emit('new_challenge', { id: newChallenge.id, text: newChallenge.text, targetName: newChallenge.targetName, denounceable: newChallenge.denounceable });
    } else {
      db.prepare("UPDATE rooms SET status = 'ended' WHERE id = ?").run(roomId);
      io.to(roomCode).emit('game_ended', { ranking: getRanking(roomId) });
    }
  });

  // --- DENOUNCE ---
  // Unlimited denounces. If the accused denies, the denouncer drinks instead.
  socket.on('denounce', ({ targetId }) => {
    const { playerId, roomId } = socket.data;
    if (!playerId) return;

    const denouncer = db.prepare('SELECT * FROM players WHERE id = ?').get(playerId);
    if (!denouncer) return;

    // Check denounceability before allowing
    const preCheck = db.prepare(
      "SELECT denounceable FROM challenges WHERE executor_id = ? AND target_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 1"
    ).get(targetId, playerId);
    if (preCheck && !preCheck.denounceable) {
      return socket.emit('error', { message: 'Ese reto no se puede denunciar' });
    }

    // Find active challenge from accused targeting denouncer (if any)
    const challenge = db.prepare(
      "SELECT * FROM challenges WHERE executor_id = ? AND target_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 1"
    ).get(targetId, playerId);

    if (challenge) {
      db.prepare("UPDATE challenges SET status = 'denounced' WHERE id = ?").run(challenge.id);
    }

    logEvent(roomId, 'denounce', { denouncerId: playerId, accusedId: targetId, challengeId: challenge?.id ?? null });

    const denounceEventId = uuidv4();
    db.prepare('INSERT INTO events (id, room_id, type, payload_json) VALUES (?, ?, ?, ?)').run(
      denounceEventId, roomId, 'denounce_pending',
      JSON.stringify({ denouncerId: playerId, accusedId: targetId, challengeId: challenge?.id ?? null })
    );

    const accusedSocket = findSocket(io, targetId);
    if (accusedSocket) {
      accusedSocket.emit('denounced', { denounceEventId, denouncerName: denouncer.name });
    }
    socket.emit('denounce_sent', { denounceEventId });
  });

  // --- ADMIT DENOUNCE ---
  socket.on('admit_denounce', ({ denounceEventId }) => {
    const { playerId, roomId } = socket.data;
    if (!playerId) return;

    const event = db.prepare("SELECT * FROM events WHERE id = ? AND type = 'denounce_pending'").get(denounceEventId);
    if (!event) return socket.emit('error', { message: 'Denuncia no encontrada' });

    const payload = JSON.parse(event.payload_json);
    if (payload.accusedId !== playerId) return socket.emit('error', { message: 'No autorizado' });

    db.prepare("UPDATE events SET type = 'denounce_resolved' WHERE id = ?").run(denounceEventId);
    logEvent(roomId, 'drink', { targetId: playerId, denounceEventId });
    logEvent(roomId, 'denounce_correct', { denouncerId: payload.denouncerId, accusedId: playerId });

    // Accused drinks
    socket.emit('drink', { executorName: null }); // anonymous drink on admit

    // Notify denouncer
    const denouncerSocket = findSocket(io, payload.denouncerId);
    const accusedPlayer = db.prepare('SELECT name FROM players WHERE id = ?').get(playerId);
    if (denouncerSocket) {
      denouncerSocket.emit('denounce_resolved', { result: 'admitted', accusedName: accusedPlayer?.name });
    }

    // Assign new challenge to accused
    const newChallenge = assignChallenge(roomId, playerId);
    if (newChallenge) {
      io.to(socket.data.roomCode).emit('room_state', getRoomState(roomId));
      socket.emit('new_challenge', { id: newChallenge.id, text: newChallenge.text, targetName: newChallenge.targetName, denounceable: newChallenge.denounceable });
    }
  });

  // --- DENY DENOUNCE (honor system — no mechanical consequence) ---
  socket.on('deny_denounce', ({ denounceEventId }) => {
    const { playerId, roomId } = socket.data;
    if (!playerId) return;

    const event = db.prepare("SELECT * FROM events WHERE id = ? AND type = 'denounce_pending'").get(denounceEventId);
    if (!event) return socket.emit('error', { message: 'Denuncia no encontrada' });

    const payload = JSON.parse(event.payload_json);
    if (payload.accusedId !== playerId) return socket.emit('error', { message: 'No autorizado' });

    db.prepare("UPDATE events SET type = 'denounce_resolved' WHERE id = ?").run(denounceEventId);

    // Restore challenge if it was paused by the denounce
    if (payload.challengeId) {
      db.prepare("UPDATE challenges SET status = 'pending' WHERE id = ?").run(payload.challengeId);
      const challenge = db.prepare('SELECT * FROM challenges WHERE id = ?').get(payload.challengeId);
      const target = challenge.target_id
        ? db.prepare('SELECT name FROM players WHERE id = ?').get(challenge.target_id)
        : null;
      socket.emit('new_challenge', { id: challenge.id, text: challenge.text, targetName: target?.name ?? null, denounceable: !!challenge.denounceable });
    }

    // Denouncer drinks as penalty for the failed denounce
    const denouncerSocket = findSocket(io, payload.denouncerId);
    const accusedPlayer = db.prepare('SELECT name FROM players WHERE id = ?').get(playerId);
    if (denouncerSocket) {
      logEvent(roomId, 'drink', { targetId: payload.denouncerId, denounceEventId });
      denouncerSocket.emit('denounce_resolved', { result: 'denied', accusedName: accusedPlayer?.name, mustDrink: true });
    }

    socket.emit('denounce_resolved', { result: 'denied_won' });
  });

  // --- SKIP CHALLENGE ---
  socket.on('skip_challenge', () => {
    const { playerId, roomId, roomCode } = socket.data;
    if (!playerId) return;

    const player = db.prepare('SELECT * FROM players WHERE id = ?').get(playerId);
    if (!player || player.skips_left <= 0) return socket.emit('error', { message: 'Sin pases disponibles' });

    const challenge = db.prepare(
      "SELECT * FROM challenges WHERE executor_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 1"
    ).get(playerId);
    if (!challenge) return socket.emit('error', { message: 'No tienes reto activo' });

    db.prepare("UPDATE challenges SET status = 'skipped' WHERE id = ?").run(challenge.id);
    db.prepare('UPDATE players SET skips_left = skips_left - 1 WHERE id = ?').run(playerId);

    const newChallenge = assignChallenge(roomId, playerId);
    if (newChallenge) {
      io.to(roomCode).emit('room_state', getRoomState(roomId));
      socket.emit('new_challenge', { id: newChallenge.id, text: newChallenge.text, targetName: newChallenge.targetName, denounceable: newChallenge.denounceable });
    }
  });

  // --- END GAME ---
  socket.on('end_game', () => {
    const { playerId, roomId, roomCode } = socket.data;
    if (!playerId) return;
    const player = db.prepare('SELECT * FROM players WHERE id = ?').get(playerId);
    if (!player?.is_host) return socket.emit('error', { message: 'Solo el host puede terminar la partida' });
    db.prepare("UPDATE rooms SET status = 'ended' WHERE id = ?").run(roomId);
    io.to(roomCode).emit('game_ended', { ranking: getRanking(roomId) });
  });

  // --- DISCONNECT ---
  socket.on('disconnect', () => {
    const { playerId } = socket.data;
    if (playerId) db.prepare('UPDATE players SET socket_id = NULL WHERE id = ?').run(playerId);
  });
}

module.exports = { registerHandlers };
