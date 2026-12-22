import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, migrate } from '../server/db.js';
import { createApp } from '../server/app.js';
import { addUser } from './helpers.js';

function applyUpTo(db, files) {
  const dir = mkdtempSync(join(tmpdir(), 'lead-desk-mig-'));
  try {
    for (const file of files) {
      copyFileSync(join('server', 'migrations', file), join(dir, file));
    }
    return migrate(db, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('latest migration recovers pre-migration note text without overwriting newer notes', async () => {
  const db = openDb(':memory:');

  // Simulate production state before 003: apply 001 and 002, then create notes.
  applyUpTo(db, ['001_init.sql', '002_notes.sql']);
  addUser(db, { id: 1, role: 'admin', team: 'sales' });
  db.prepare("INSERT INTO leads (id, name, email, message, team) VALUES (1, 'Asha Client', 'a@mail.example', 'Hi', 'sales')").run();
  db.prepare("INSERT INTO notes (id, lead_id, author_id, body, created_at) VALUES (1, 1, 1, 'Original pre-migration note', '2026-12-01T10:00:00.000Z')").run();
  db.prepare("INSERT INTO notes (id, lead_id, author_id, body, created_at) VALUES (2, 1, 1, 'Second old note', '2026-12-02T10:00:00.000Z')").run();

  // Apply 003 (already applied in production — must not be edited).
  applyUpTo(db, ['001_init.sql', '002_notes.sql', '003_notes_content.sql']);

  // Confirm 003 left existing notes' content NULL while keeping body intact.
  const before = db.prepare('SELECT id, body, content FROM notes ORDER BY id').all();
  assert.equal(before[0].body, 'Original pre-migration note');
  assert.equal(before[0].content, null);

  // Add a newer note after 003 whose content differs from body.
  db.prepare(
    "INSERT INTO notes (id, lead_id, author_id, body, content, created_at) VALUES (3, 1, 1, 'Legacy body', 'Newer content value', '2026-12-03T10:00:00.000Z')",
  ).run();

  // Now run all pending migrations from server/migrations/.
  const ran = migrate(db);
  assert.ok(ran.includes('004_backfill_notes_content.sql'), `Expected 004 migration to run, ran: ${JSON.stringify(ran)}`);

  // Verify via GET /api/leads/1 that old notes are recovered and newer content is preserved.
  const server = await new Promise((resolve) => {
    const s = createApp({ db }).listen(0, () => resolve(s));
  });
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/leads/1`, {
      headers: { 'x-user-id': '1' },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(
      body.notes.map((n) => n.text),
      ['Original pre-migration note', 'Second old note', 'Newer content value'],
    );
  } finally {
    await new Promise((r) => server.close(r));
  }

  // Idempotent on re-run.
  assert.deepEqual(migrate(db), []);
});
