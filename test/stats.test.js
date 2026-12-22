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
    async request(path, { method = 'GET', body } = {}) {
      const res = await fetch(base + path, {
        method,
        headers: { 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, body: await res.json().catch(() => null) };
    },
    close: () => new Promise((r) => server.close(r)),
  };
}

test('leadsToday persists across separate app instances sharing the same DB (Lambda cold start / scaling)', async () => {
  const db = openDb(':memory:');
  migrate(db);
  const mailer = createMailer(db, { delayMs: 0 });

  const instanceA = await listen(createApp({ db, mailer }));
  const instanceB = await listen(createApp({ db, mailer }));
  try {
    const created = await instanceA.request('/api/leads', {
      method: 'POST',
      body: { name: 'Ria Verma', email: 'ria@mail.example', message: 'Need a quote' },
    });
    assert.equal(created.status, 201);

    const stats = await instanceB.request('/api/stats');
    assert.equal(stats.status, 200);
    assert.equal(stats.body.leadsToday, 1);
  } finally {
    await instanceA.close();
    await instanceB.close();
  }
});

test('leadsToday counts only leads created today in IST', async () => {
  const db = openDb(':memory:');
  migrate(db);
  const insert = db.prepare(
    'INSERT INTO leads (name, email, message, team, created_at) VALUES (?, ?, ?, ?, ?)',
  );
  // 2026-12-21 23:59:59.999 IST (yesterday)
  insert.run('Yesterday', 'y@mail.example', 'Hi', 'sales', '2026-12-21T18:29:59.999Z');
  // 2026-12-22 00:00:00.000 IST (today, late night)
  insert.run('Midnight', 'm@mail.example', 'Hi', 'sales', '2026-12-21T18:30:00.000Z');
  // 2026-12-22 02:30:00.000 IST (today, early morning)
  insert.run('Early', 'e@mail.example', 'Hi', 'sales', '2026-12-21T21:00:00.000Z');

  const now = new Date('2026-12-22T09:00:00+05:30');
  const app = await listen(createApp({ db, clock: () => now }));
  try {
    const stats = await app.request('/api/stats');
    assert.equal(stats.status, 200);
    assert.equal(stats.body.leadsToday, 2);
  } finally {
    await app.close();
  }
});
