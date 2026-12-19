const { v4: uuidv4 } = require('uuid');

jest.mock('../db', () => {
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE rooms (
      id TEXT PRIMARY KEY, code TEXT UNIQUE NOT NULL, status TEXT NOT NULL DEFAULT 'waiting',
      config_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE players (
      id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms(id), name TEXT NOT NULL,
      socket_id TEXT, skips_left INTEGER NOT NULL DEFAULT 5,
      token TEXT UNIQUE NOT NULL, is_host INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE challenges (
      id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms(id),
      executor_id TEXT NOT NULL REFERENCES players(id), target_id TEXT REFERENCES players(id),
      text TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
      denounceable INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE events (
      id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms(id),
      type TEXT NOT NULL, payload_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  return db;
});

const db = require('../db');
const { assignChallenge, getRanking } = require('../gameLogic');

// ─── helpers ──────────────────────────────────────────────────────────────────

function makeRoom(config = {}) {
  const id = uuidv4();
  const code = Math.random().toString(36).slice(2, 6).toUpperCase();
  db.prepare('INSERT INTO rooms (id, code, config_json) VALUES (?, ?, ?)').run(
    id, code, JSON.stringify({ categories: ['conversation', 'innocent'], ...config })
  );
  return id;
}

function makePlayer(roomId, name) {
  const id = uuidv4();
  db.prepare('INSERT INTO players (id, room_id, name, token) VALUES (?, ?, ?, ?)').run(
    id, roomId, name, uuidv4()
  );
  return id;
}

function logEvent(roomId, type, payload) {
  db.prepare('INSERT INTO events (id, room_id, type, payload_json) VALUES (?, ?, ?, ?)').run(
    uuidv4(), roomId, type, JSON.stringify(payload)
  );
}

// ─── assignChallenge ──────────────────────────────────────────────────────────

describe('assignChallenge', () => {
  test('returns a challenge with required fields', () => {
    const room = makeRoom();
    const p1 = makePlayer(room, 'Ana');
    makePlayer(room, 'Bob');

    const ch = assignChallenge(room, p1);
    expect(ch).not.toBeNull();
    expect(ch).toHaveProperty('id');
    expect(ch).toHaveProperty('text');
    expect(typeof ch.denounceable).toBe('boolean');
  });

  test('target is never the executor for non-group challenges', () => {
    const room = makeRoom();
    const p1 = makePlayer(room, 'Ana');
    makePlayer(room, 'Bob');

    for (let i = 0; i < 10; i++) {
      const ch = assignChallenge(room, p1);
      if (ch && !ch.isGroup) {
        expect(ch.targetId).not.toBe(p1);
      }
    }
  });

  test('group challenges have no targetId', () => {
    const room = makeRoom({ categories: ['group'] });
    const p1 = makePlayer(room, 'Ana');
    makePlayer(room, 'Bob');

    const ch = assignChallenge(room, p1);
    expect(ch).not.toBeNull();
    expect(ch.isGroup).toBe(true);
    expect(ch.targetId).toBeNull();
  });

  test('does not repeat challenge texts within the same room', () => {
    const room = makeRoom();
    const p1 = makePlayer(room, 'Ana');
    makePlayer(room, 'Bob');

    const seen = new Set();
    for (let i = 0; i < 20; i++) {
      const ch = assignChallenge(room, p1);
      if (!ch) break;
      const template = ch.text.replace(/\b(Ana|Bob)\b/g, '{target}');
      expect(seen.has(template)).toBe(false);
      seen.add(template);
    }
  });

  test('returns null when pool is exhausted', () => {
    const room = makeRoom({ categories: ['group'] });
    const p1 = makePlayer(room, 'Ana');
    makePlayer(room, 'Bob');

    let ch;
    for (let i = 0; i < 100; i++) {
      ch = assignChallenge(room, p1);
      if (!ch) break;
    }
    expect(ch).toBeNull();
  });

  test('skipped challenges are not reused', () => {
    const room = makeRoom();
    const p1 = makePlayer(room, 'Ana');
    makePlayer(room, 'Bob');

    const ch1 = assignChallenge(room, p1);
    expect(ch1).not.toBeNull();
    db.prepare("UPDATE challenges SET status = 'skipped' WHERE id = ?").run(ch1.id);

    const ch2 = assignChallenge(room, p1);
    expect(ch2).not.toBeNull();
    expect(ch2.text).not.toBe(ch1.text);
  });

  test('conversation challenge is denounceable by default', () => {
    const room = makeRoom({ categories: ['conversation'] });
    const p1 = makePlayer(room, 'Ana');
    makePlayer(room, 'Bob');

    const ch = assignChallenge(room, p1);
    expect(ch).not.toBeNull();
    const row = db.prepare('SELECT denounceable FROM challenges WHERE id = ?').get(ch.id);
    expect(row.denounceable).toBe(1);
  });
});

// ─── getRanking ───────────────────────────────────────────────────────────────

describe('getRanking', () => {
  test('tracks completed challenges per player', () => {
    const room = makeRoom();
    const p1 = makePlayer(room, 'Ana');
    makePlayer(room, 'Bob');

    logEvent(room, 'challenge_done', { executorId: p1 });
    logEvent(room, 'challenge_done', { executorId: p1 });

    const ranking = getRanking(room);
    expect(ranking.find(p => p.name === 'Ana').completed).toBe(2);
  });

  test('tracks drinks per player', () => {
    const room = makeRoom();
    const p1 = makePlayer(room, 'Ana');
    const p2 = makePlayer(room, 'Bob');

    logEvent(room, 'drink', { targetId: p2 });
    logEvent(room, 'drink', { targetId: p2 });
    logEvent(room, 'drink', { targetId: p1 });

    const ranking = getRanking(room);
    expect(ranking.find(p => p.name === 'Bob').drinks).toBe(2);
    expect(ranking.find(p => p.name === 'Ana').drinks).toBe(1);
  });

  test('failed denounce (drink with denounceEventId) counts as denouncesFailed', () => {
    const room = makeRoom();
    const p1 = makePlayer(room, 'Ana');
    makePlayer(room, 'Bob');

    logEvent(room, 'drink', { targetId: p1, denounceEventId: uuidv4() });

    const ranking = getRanking(room);
    const ana = ranking.find(p => p.name === 'Ana');
    expect(ana.drinks).toBe(1);
    expect(ana.denouncesFailed).toBe(1);
  });

  test('regular drinks do not increment denouncesFailed', () => {
    const room = makeRoom();
    const p1 = makePlayer(room, 'Ana');
    makePlayer(room, 'Bob');

    logEvent(room, 'drink', { targetId: p1 }); // no denounceEventId

    const ranking = getRanking(room);
    expect(ranking.find(p => p.name === 'Ana').denouncesFailed).toBe(0);
  });

  test('tracks correct denounces', () => {
    const room = makeRoom();
    const p1 = makePlayer(room, 'Ana');
    makePlayer(room, 'Bob');

    logEvent(room, 'denounce_correct', { denouncerId: p1, accusedId: uuidv4() });
    logEvent(room, 'denounce_correct', { denouncerId: p1, accusedId: uuidv4() });

    const ranking = getRanking(room);
    expect(ranking.find(p => p.name === 'Ana').denouncesCorrect).toBe(2);
  });

  test('tracks denounces made', () => {
    const room = makeRoom();
    const p1 = makePlayer(room, 'Ana');
    const p2 = makePlayer(room, 'Bob');

    logEvent(room, 'denounce', { denouncerId: p1, accusedId: p2 });
    logEvent(room, 'denounce', { denouncerId: p1, accusedId: p2 });
    logEvent(room, 'denounce', { denouncerId: p2, accusedId: p1 });

    const ranking = getRanking(room);
    expect(ranking.find(p => p.name === 'Ana').denouncesMade).toBe(2);
    expect(ranking.find(p => p.name === 'Bob').denouncesMade).toBe(1);
  });

  test('tracks challenges received from completed challenges', () => {
    const room = makeRoom();
    const p1 = makePlayer(room, 'Ana');
    const p2 = makePlayer(room, 'Bob');

    for (let i = 0; i < 3; i++) {
      db.prepare(
        "INSERT INTO challenges (id, room_id, executor_id, target_id, text, status) VALUES (?, ?, ?, ?, ?, 'done')"
      ).run(uuidv4(), room, p1, p2, `Reto ${i}`);
    }

    const ranking = getRanking(room);
    expect(ranking.find(p => p.name === 'Bob').challengesReceived).toBe(3);
    expect(ranking.find(p => p.name === 'Ana').challengesReceived).toBe(0);
  });

  test('sorts by completed challenges descending', () => {
    const room = makeRoom();
    const p1 = makePlayer(room, 'Ana');
    const p2 = makePlayer(room, 'Bob');
    const p3 = makePlayer(room, 'Carlos');

    logEvent(room, 'challenge_done', { executorId: p3 });
    logEvent(room, 'challenge_done', { executorId: p3 });
    logEvent(room, 'challenge_done', { executorId: p3 });
    logEvent(room, 'challenge_done', { executorId: p1 });

    const ranking = getRanking(room);
    expect(ranking[0].name).toBe('Carlos');
    expect(ranking[1].name).toBe('Ana');
  });

  test('all stats start at zero for new player', () => {
    const room = makeRoom();
    makePlayer(room, 'Silencioso');

    const ranking = getRanking(room);
    const p = ranking[0];
    expect(p.completed).toBe(0);
    expect(p.drinks).toBe(0);
    expect(p.challengesReceived).toBe(0);
    expect(p.denouncesMade).toBe(0);
    expect(p.denouncesCorrect).toBe(0);
    expect(p.denouncesFailed).toBe(0);
  });
});

// ─── skips ────────────────────────────────────────────────────────────────────

describe('skip logic', () => {
  test('player starts with 5 skips', () => {
    const room = makeRoom();
    const p1 = makePlayer(room, 'Ana');
    const player = db.prepare('SELECT skips_left FROM players WHERE id = ?').get(p1);
    expect(player.skips_left).toBe(5);
  });

  test('skipped challenge text is not reused', () => {
    const room = makeRoom();
    const p1 = makePlayer(room, 'Ana');
    makePlayer(room, 'Bob');

    const ch1 = assignChallenge(room, p1);
    expect(ch1).not.toBeNull();
    db.prepare("UPDATE challenges SET status = 'skipped' WHERE id = ?").run(ch1.id);
    db.prepare('UPDATE players SET skips_left = skips_left - 1 WHERE id = ?').run(p1);

    for (let i = 0; i < 5; i++) {
      const ch = assignChallenge(room, p1);
      if (!ch) break;
      expect(ch.text).not.toBe(ch1.text);
      db.prepare("UPDATE challenges SET status = 'done' WHERE id = ?").run(ch.id);
    }
  });
});
