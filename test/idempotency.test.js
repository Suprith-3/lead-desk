import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, migrate } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createMailer } from '../server/lib/mailer.js';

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

async function listen(app) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    async postLead(body) {
      const res = await fetch(`${base}/api/leads`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: await res.json().catch(() => null) };
    },
    close: () => new Promise((r) => server.close(r)),
  };
}

test('repeated submission with same submission_id creates one lead and one email', async () => {
  const db = openDb(':memory:');
  migrate(db);
  const mailer = createMailer(db, { delayMs: 25 });
  const app = await listen(createApp({ db, mailer }));
  try {
    const payload = {
      name: 'Priya Nair',
      email: 'priya@mail.example',
      message: 'Need a website redesign',
      submission_id: 'sub-repeat-1',
    };

    const first = await app.postLead(payload);
    const second = await app.postLead(payload);

    assert.equal(first.status, 201);
    assert.equal(second.status, 200);
    assert.equal(second.body.id, first.body.id);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);
  } finally {
    await app.close();
  }
});

test('simultaneous duplicate requests across two server copies create one lead and one email', async () => {
  const db = openDb(':memory:');
  migrate(db);
  const mailer = createMailer(db, { delayMs: 50 });
  const instanceA = await listen(createApp({ db, mailer }));
  const instanceB = await listen(createApp({ db, mailer }));
  try {
    const payload = {
      name: 'Vikram Joshi',
      email: 'vikram@mail.example',
      message: 'Call me back',
      submission_id: 'sub-concurrent-1',
    };

    const [a, b] = await Promise.all([instanceA.postLead(payload), instanceB.postLead(payload)]);

    const statuses = [a.status, b.status].sort((x, y) => x - y);
    assert.deepEqual(statuses, [200, 201]);
    assert.equal(a.body.id, b.body.id);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);
  } finally {
    await instanceA.close();
    await instanceB.close();
  }
});

test('genuine new enquiry from the same person with a new submission_id is accepted', async () => {
  const db = openDb(':memory:');
  migrate(db);
  const mailer = createMailer(db, { delayMs: 5 });
  const app = await listen(createApp({ db, mailer }));
  try {
    const first = await app.postLead({
      name: 'Priya Nair',
      email: 'priya@mail.example',
      message: 'First enquiry',
      submission_id: 'sub-new-1',
    });
    const second = await app.postLead({
      name: 'Priya Nair',
      email: 'priya@mail.example',
      message: 'Second enquiry later',
      submission_id: 'sub-new-2',
    });

    assert.equal(first.status, 201);
    assert.equal(second.status, 201);
    assert.notEqual(second.body.id, first.body.id);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 2);
  } finally {
    await app.close();
  }
});

test('requests without submission_id do not collide with each other', async () => {
  const db = openDb(':memory:');
  migrate(db);
  const mailer = createMailer(db, { delayMs: 5 });
  const app = await listen(createApp({ db, mailer }));
  try {
    const first = await app.postLead({ name: 'A', email: 'a@mail.example', message: 'One' });
    const second = await app.postLead({ name: 'B', email: 'b@mail.example', message: 'Two', submission_id: '  ' });

    assert.equal(first.status, 201);
    assert.equal(second.status, 201);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 2);
  } finally {
    await app.close();
  }
});

test('migration 005 succeeds on a DB with duplicate submission_ids without deleting any lead', () => {
  const db = openDb(':memory:');
  applyUpTo(db, [
    '001_init.sql',
    '002_notes.sql',
    '003_notes_content.sql',
    '004_backfill_notes_content.sql',
  ]);

  const insert = db.prepare(
    'INSERT INTO leads (id, name, email, message, team, submission_id) VALUES (?, ?, ?, ?, ?, ?)',
  );
  insert.run(1, 'First Dup', 'dup@mail.example', 'Hello', 'sales', 'dup-sub-1');
  insert.run(2, 'Second Dup', 'dup@mail.example', 'Hello again', 'sales', 'dup-sub-1');
  insert.run(3, 'Unique Lead', 'u@mail.example', 'Hi', 'accounts', 'uniq-sub-1');
  insert.run(4, 'No Sub ID', 'n@mail.example', 'Hi', 'sales', null);

  const ran = migrate(db);
  assert.deepEqual(ran, ['005_unique_submission_id.sql']);

  // Every single existing lead is preserved.
  const rows = db.prepare('SELECT id, name, submission_id FROM leads ORDER BY id').all();
  assert.equal(rows.length, 4);
  assert.equal(rows[0].submission_id, 'dup-sub-1');
  assert.equal(rows[1].submission_id, null);
  assert.equal(rows[2].submission_id, 'uniq-sub-1');
  assert.equal(rows[3].submission_id, null);

  // Future duplicate non-NULL submission_id is still blocked by the unique index.
  assert.throws(() => {
    insert.run(5, 'Third Dup', 'dup@mail.example', 'Retry', 'sales', 'dup-sub-1');
  });
});

test('retry after mailer.send failure keeps one lead and sends the email exactly once', async () => {
  const db = openDb(':memory:');
  migrate(db);
  let attempts = 0;
  const flakyMailer = {
    async send({ to, subject, body }) {
      attempts += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (attempts === 1) throw new Error('SMTP temporarily unavailable');
      db.prepare('INSERT INTO outbox (to_addr, subject, body) VALUES (?, ?, ?)').run(to, subject, body);
    },
  };
  const instanceA = await listen(createApp({ db, mailer: flakyMailer }));
  const instanceB = await listen(createApp({ db, mailer: flakyMailer }));
  try {
    const payload = {
      name: 'Meera Client',
      email: 'meera.client@mail.example',
      message: 'Need a quote',
      submission_id: 'sub-flaky-mail-1',
    };

    // First attempt saves the lead but mailer fails.
    const first = await instanceA.postLead(payload);
    assert.equal(first.status, 500);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 0);

    // Two concurrent retries across two server copies: still 1 lead and exactly 1 email.
    const [retryA, retryB] = await Promise.all([instanceA.postLead(payload), instanceB.postLead(payload)]);
    assert.equal(retryA.status, 200);
    assert.equal(retryB.status, 200);
    assert.equal(retryA.body.id, retryB.body.id);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);

    // One more retry after success must not send a second email.
    const retryC = await instanceA.postLead(payload);
    assert.equal(retryC.status, 200);
    assert.equal(retryC.body.id, retryA.body.id);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);
    assert.equal(attempts, 2);
  } finally {
    await instanceA.close();
    await instanceB.close();
  }
});
