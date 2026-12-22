import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, migrate } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createMailer } from '../server/lib/mailer.js';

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
