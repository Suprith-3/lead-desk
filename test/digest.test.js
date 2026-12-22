import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

test('digest includes late-night IST leads (00:00–05:29 IST) when server runs in UTC', () => {
  const script = `
    import { openDb, migrate } from './server/db.js';
    import { runDigest } from './server/lib/digest.js';
    import { createMailer } from './server/lib/mailer.js';

    const db = openDb(':memory:');
    migrate(db);

    const insert = db.prepare(
      'INSERT INTO leads (name, email, message, team, created_at) VALUES (?, ?, ?, ?, ?)',
    );
    // Boundary: one ms before Dec 21 IST (should be excluded)
    insert.run('Before Window', 'before@mail.example', 'Hi', 'sales', '2026-12-20T18:29:59.999Z');
    // Dec 21 00:00:00 IST (late night, should be included)
    insert.run('Midnight IST', 'midnight@mail.example', 'Hi', 'sales', '2026-12-20T18:30:00.000Z');
    // Dec 21 02:15:00 IST (late night, should be included)
    insert.run('Late Night IST', 'latenight@mail.example', 'Hi', 'sales', '2026-12-20T20:45:00.000Z');
    // Dec 21 23:59:59.999 IST (should be included)
    insert.run('End Of Day IST', 'eod@mail.example', 'Hi', 'sales', '2026-12-21T18:29:59.999Z');
    // Boundary: Dec 22 00:00:00 IST (should be excluded)
    insert.run('Next Day IST', 'nextday@mail.example', 'Hi', 'sales', '2026-12-21T18:30:00.000Z');

    // Run digest at 9:00 AM IST on Dec 22, 2026
    const result = await runDigest(db, createMailer(db, { delayMs: 0 }), new Date('2026-12-22T09:00:00+05:30'));
    console.log(JSON.stringify({ date: result.date, count: result.count, names: result.leads.map((l) => l.name) }));
  `;

  const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, TZ: 'UTC' },
    encoding: 'utf8',
  });
  const result = JSON.parse(output.trim());

  assert.equal(result.date, '2026-12-21');
  assert.deepEqual(result.names, ['Midnight IST', 'Late Night IST', 'End Of Day IST']);
  assert.equal(result.count, 3);
});
