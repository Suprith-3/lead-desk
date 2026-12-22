import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, addUser } from './helpers.js';

function seedAccessScenario(db) {
  addUser(db, { id: 1, role: 'admin', team: 'sales' });
  addUser(db, { id: 2, role: 'manager', team: 'sales' });
  addUser(db, { id: 3, role: 'manager', team: 'accounts' });
  addUser(db, { id: 4, role: 'member', team: 'sales' });
  addUser(db, { id: 5, role: 'member', team: 'sales' });

  const insertLead = db.prepare(
    'INSERT INTO leads (id, name, email, message, team, owner_id) VALUES (?, ?, ?, ?, ?, ?)',
  );
  insertLead.run(10, 'Sales Owned By 4', 's4@mail.example', 'Quote', 'sales', 4);
  insertLead.run(11, 'Sales Owned By 5', 's5@mail.example', 'Call', 'sales', 5);
  insertLead.run(12, 'Sales Unassigned', 'su@mail.example', 'Hello', 'sales', null);
  insertLead.run(20, 'Accounts Lead', 'acc@mail.example', 'Invoice', 'accounts', 3);

  db.prepare('INSERT INTO notes (lead_id, author_id, body, content) VALUES (?, ?, ?, ?)').run(
    20,
    3,
    'Private billing note',
    'Private billing note',
  );
}

test('sales manager sees only sales leads in list, detail, and notes', async () => {
  const t = await startTestServer();
  seedAccessScenario(t.db);
  try {
    // List: sales manager sees all 3 sales leads, none from accounts
    const list = await t.request('/api/leads', { userId: 2 });
    assert.equal(list.status, 200);
    assert.deepEqual(
      list.body.map((l) => l.id).sort((a, b) => a - b),
      [10, 11, 12],
    );

    // Detail: allowed on own team's lead, refused on accounts lead
    const ownDetail = await t.request('/api/leads/10', { userId: 2 });
    assert.equal(ownDetail.status, 200);
    assert.equal(ownDetail.body.team, 'sales');

    const otherDetail = await t.request('/api/leads/20', { userId: 2 });
    assert.equal(otherDetail.status, 404);

    // Notes: allowed on own team's lead, refused on accounts lead (and nothing written)
    const ownNote = await t.request('/api/leads/10/notes', {
      method: 'POST',
      userId: 2,
      body: { text: 'Manager follow-up' },
    });
    assert.equal(ownNote.status, 201);

    const otherNote = await t.request('/api/leads/20/notes', {
      method: 'POST',
      userId: 2,
      body: { text: 'Should be blocked' },
    });
    assert.equal(otherNote.status, 404);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM notes WHERE lead_id = 20').get().n, 1);
  } finally {
    await t.close();
  }
});

test('accounts manager sees only accounts leads in list and detail', async () => {
  const t = await startTestServer();
  seedAccessScenario(t.db);
  try {
    const list = await t.request('/api/leads', { userId: 3 });
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.map((l) => l.id), [20]);

    assert.equal((await t.request('/api/leads/20', { userId: 3 })).status, 200);
    assert.equal((await t.request('/api/leads/10', { userId: 3 })).status, 404);
  } finally {
    await t.close();
  }
});

test('member cannot view or comment on other members or other team leads by ID', async () => {
  const t = await startTestServer();
  seedAccessScenario(t.db);
  try {
    const list = await t.request('/api/leads', { userId: 4 });
    assert.equal(list.status, 200);
    assert.deepEqual(
      list.body.map((l) => l.id).sort((a, b) => a - b),
      [10, 12],
    );

    assert.equal((await t.request('/api/leads/10', { userId: 4 })).status, 200);
    assert.equal((await t.request('/api/leads/12', { userId: 4 })).status, 200);
    assert.equal((await t.request('/api/leads/11', { userId: 4 })).status, 404);
    assert.equal((await t.request('/api/leads/20', { userId: 4 })).status, 404);

    assert.equal(
      (await t.request('/api/leads/20/notes', { method: 'POST', userId: 4, body: { text: 'Nope' } })).status,
      404,
    );
    assert.equal(
      (await t.request('/api/leads/11/notes', { method: 'POST', userId: 4, body: { text: 'Nope' } })).status,
      404,
    );
  } finally {
    await t.close();
  }
});

test('admin can still view and comment on leads from every team', async () => {
  const t = await startTestServer();
  seedAccessScenario(t.db);
  try {
    const list = await t.request('/api/leads', { userId: 1 });
    assert.equal(list.status, 200);
    assert.deepEqual(
      list.body.map((l) => l.id).sort((a, b) => a - b),
      [10, 11, 12, 20],
    );

    assert.equal((await t.request('/api/leads/20', { userId: 1 })).status, 200);
    assert.equal(
      (await t.request('/api/leads/20/notes', { method: 'POST', userId: 1, body: { text: 'Admin check' } })).status,
      201,
    );
  } finally {
    await t.close();
  }
});
