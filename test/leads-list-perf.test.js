import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, migrate } from '../server/db.js';
import { createApp } from '../server/app.js';
import { addUser } from './helpers.js';

function instrumentQueryCount(db) {
  let count = 0;
  const origPrepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    const stmt = origPrepare(sql);
    for (const method of ['get', 'all', 'run']) {
      if (typeof stmt[method] === 'function') {
        const orig = stmt[method].bind(stmt);
        stmt[method] = (...args) => {
          count += 1;
          return orig(...args);
        };
      }
    }
    return stmt;
  };
  return {
    reset() {
      count = 0;
    },
    get count() {
      return count;
    },
  };
}

test('GET /api/leads avoids N+1 queries and returns the same lead fields', async () => {
  const db = openDb(':memory:');
  migrate(db);
  addUser(db, { id: 1, role: 'admin', team: 'sales' });
  addUser(db, { id: 2, role: 'member', team: 'sales' });

  const insertLead = db.prepare(
    'INSERT INTO leads (name, email, phone, message, team, owner_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  const insertNote = db.prepare(
    'INSERT INTO notes (lead_id, author_id, body, content, created_at) VALUES (?, ?, ?, ?, ?)',
  );

  const base = Date.UTC(2026, 11, 20, 10, 0, 0);
  const leadCount = 300;
  for (let i = 0; i < leadCount; i++) {
    const ownerId = i % 3 === 0 ? null : 2;
    const createdAt = new Date(base + i * 60_000).toISOString();
    const { lastInsertRowid } = insertLead.run(
      `Lead ${i}`,
      `lead${i}@mail.example`,
      `9800000${String(i).padStart(3, '0')}`,
      `Message ${i}`,
      i % 2 === 0 ? 'sales' : 'accounts',
      ownerId,
      createdAt,
    );
    for (let n = 0; n < i % 4; n++) {
      insertNote.run(lastInsertRowid, 1, `Note ${n}`, `Note ${n}`, createdAt);
    }
  }

  const counter = instrumentQueryCount(db);
  const app = createApp({ db });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const url = `http://127.0.0.1:${server.address().port}/api/leads`;

  try {
    counter.reset();
    const res = await fetch(url, { headers: { 'x-user-id': '1' } });
    const rows = await res.json();
    const queriesExecuted = counter.count;

    assert.equal(res.status, 200);
    assert.equal(rows.length, leadCount);

    // Deterministic check: 1 user lookup + 1 leads query (no N+1 per lead).
    assert.ok(queriesExecuted <= 2, `Expected <= 2 SQL queries for ${leadCount} leads, got ${queriesExecuted}`);

    // Verify ordering (newest first) and exact response fields including owner_name & notes_count.
    const newest = rows[0]; // i = 299 -> owner_id = 2, notes_count = 299 % 4 = 3
    assert.equal(newest.name, 'Lead 299');
    assert.equal(newest.owner_name, 'User 2');
    assert.equal(newest.notes_count, 3);
    assert.equal(newest.team, 'accounts');
    assert.equal(newest.phone, '9800000299');
    assert.equal(newest.message, 'Message 299');
    assert.equal(newest.source, 'website');

    const unassigned = rows.find((r) => r.name === 'Lead 297'); // i = 297 -> owner_id = null, notes_count = 297 % 4 = 1
    assert.equal(unassigned.owner_id, null);
    assert.equal(unassigned.owner_name, null);
    assert.equal(unassigned.notes_count, 1);

    const noNotes = rows.find((r) => r.name === 'Lead 296'); // i = 296 -> notes_count = 0
    assert.equal(noNotes.notes_count, 0);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
