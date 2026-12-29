// Browser end-to-end check of the canonical read path against a local worker + PWA.
//
//   npm run dev                      # worker :8787 and PWA :5173
//   node scripts/e2e-canonical.mjs   # needs `playwright` resolvable (PLAYWRIGHT_MODULE=/path to override)
//
// It only talks to the local dev stack with the dev token and creates its own tasks.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const API = process.env.E2E_API ?? 'http://127.0.0.1:8787';
const APP = process.env.E2E_APP ?? 'http://127.0.0.1:5173';
const TOKEN = 'dev-token-change-me';
// Goes into task titles, so only letters that quick-add cannot read as a time or a day ("7pm91" became 7 PM).
const run = Array.from({ length: 5 }, () => 'bcfgkqvwxz'[Math.floor(Math.random() * 10)]).join('');
const name = label => `e2e-${run} ${label}`;
const uid = prefix => `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

const v2 = async (method, path, body) => {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`v2 ${method} ${path} failed (${res.status}): ${JSON.stringify(data)}`);
  return data;
};
const snapshot = () => v2('GET', '/api/v2/sync/snapshot');
const serverTasks = async () => (await snapshot()).entities
  .filter(e => e.entity === 'task' && e.row !== null && e.row.title.startsWith(`e2e-${run}`))
  .map(e => e.row);
const serverDuties = async () => (await snapshot()).entities.filter(e => e.entity === 'duty' && e.row).map(e => e.row);
const getTask = async id => (await v2('POST', '/api/v2/entity', { entity: 'task', id })).row;
const createTask = async title => {
  const snap = await snapshot();
  const res = await v2('POST', '/api/v2/changes', {
    contractVersion: 2,
    commandId: uid('c'),
    actor: 'user',
    commands: [{
      kind: 'task.create',
      id: uid('t'),
      expectedRevision: null,
      expectedStructuralRevision: snap.structuralRevision,
      values: { title, notes: null, kickoffNote: null, taskType: 'action', project: null },
    }],
  });
  return res.changes[0].after.row;
};
const renameTask = async (id, title) => {
  const ent = await v2('POST', '/api/v2/entity', { entity: 'task', id });
  await v2('POST', '/api/v2/changes', {
    contractVersion: 2,
    commandId: uid('c'),
    actor: 'user',
    commands: [{
      kind: 'task.content.set',
      id,
      expectedRevision: ent.version.revision,
      values: { title, notes: ent.row.notes, kickoffNote: ent.row.kickoff_note, sessionLog: ent.row.session_log },
    }],
  });
};
const setParent = async (id, parentId, position) => {
  const snap = await snapshot();
  const child = await v2('POST', '/api/v2/entity', { entity: 'task', id });
  const parent = await v2('POST', '/api/v2/entity', { entity: 'task', id: parentId });
  await v2('POST', '/api/v2/changes', {
    contractVersion: 2,
    commandId: uid('c'),
    actor: 'user',
    commands: [{
      kind: 'task.parent.set',
      id,
      expectedRevision: child.version.revision,
      expectedStructuralRevision: snap.structuralRevision,
      parent: { id: parentId, expectedRevision: parent.version.revision },
      position,
    }],
  });
};
const deleteTask = async id => {
  const ent = await v2('POST', '/api/v2/entity', { entity: 'task', id });
  if (!ent.row || !ent.version) return;
  await v2('POST', '/api/v2/changes', {
    contractVersion: 2,
    commandId: uid('c'),
    actor: 'user',
    commands: [{
      kind: 'task.delete',
      id,
      expectedRevision: ent.version.revision,
      expectedStructuralRevision: ent.structuralRevision,
    }],
  });
};

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? undefined });
const ctx = await browser.newContext();
const page = await ctx.newPage();
const warnings = [];
page.on('console', m => { if (m.type() === 'warning' || m.type() === 'error') warnings.push(m.text()); });
await page.addInitScript(([api, token]) => { localStorage.setItem('alongside_api', api); localStorage.setItem('alongside_token', token); }, [API, TOKEN]);

// "Offline" blocks only the API origin: the dev server has no service worker to serve the app shell offline.
const setOffline = async off => { await page.unroute(`${API}/**`).catch(() => {}); if (off) await page.route(`${API}/**`, route => route.abort('internetdisconnected')); };
const open = async () => { await page.goto(APP); await page.getByRole('button', { name: 'Menu', exact: true }).waitFor(); await page.waitForTimeout(1500); };
const seen = async text => (await page.locator('body').innerText()).toLowerCase().includes(text.toLowerCase());
const waitFor = async (what, fn, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return; await page.waitForTimeout(150); }
  throw new Error(`timed out waiting for ${what}`);
};
const add = async title => { await page.getByPlaceholder('Add a task...').first().fill(title); await page.keyboard.press('Enter'); };
const step = label => console.log(`ok - ${label}`);

try {
  // 0. The protocol gate: a browser-origin write with no (old PWA) or too-old announcement is refused;
  //    a current announcement and a header-less script are not. Reads are never gated.
  const gateEnvelope = async () => {
    const snap = await snapshot();
    return JSON.stringify({
      contractVersion: 2,
      commandId: uid('c'),
      actor: 'user',
      commands: [{
        kind: 'task.create',
        id: uid('t'),
        expectedRevision: null,
        expectedStructuralRevision: snap.structuralRevision,
        values: { title: name('gate probe'), notes: null, kickoffNote: null, taskType: 'action', project: null },
      }],
    });
  };
  const probe = async (headers, method = 'POST') => fetch(`${API}${method === 'GET' ? '/api/v2/capabilities' : '/api/v2/changes'}`, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', ...headers },
    body: method === 'GET' ? undefined : await gateEnvelope(),
  });
  const old = await probe({ Origin: 'https://old.example' });
  assert.equal(old.status, 426);
  assert.equal((await old.json()).error, 'upgrade_required');
  assert.equal((await probe({ Origin: 'https://old.example', 'X-Alongside-Client': 'pwa/1' })).status, 426);
  const capProbe = await probe({ Origin: 'https://old.example' }, 'GET');
  assert.equal(capProbe.status, 200);
  const capBody = await capProbe.json();
  assert.equal(capBody.limits.atomicStatements, null, 'expected atomicStatements=null');
  const { minimumWrite } = capBody.clientProtocol;
  assert.equal((await probe({ Origin: 'https://old.example', 'X-Alongside-Client': `pwa/${minimumWrite - 1}` })).status, 426);
  assert.equal((await probe({ Origin: 'https://new.example', 'X-Alongside-Client': `pwa/${minimumWrite}` })).status, 200);
  assert.equal((await probe({})).status, 200);
  step('old browser writes get 426; current clients, scripts and reads pass');

  // 1. A task created elsewhere (v2 commands) arrives through the canonical pull.
  const remote = await createTask(name('from server'));
  await open();
  await waitFor('server task on screen', () => seen(remote.title));
  step('server-created task appears via canonical pull');

  // 2. Online add reaches the server exactly once and survives a reload.
  await add(name('online add'));
  await waitFor('online add on screen', () => seen(name('online add')));
  await waitFor('online add on server', async () => (await serverTasks()).some(t => t.title === name('online add')));
  await open();
  await waitFor('online add after reload', () => seen(name('online add')));
  assert.equal((await serverTasks()).filter(t => t.title === name('online add')).length, 1);
  step('online add persists, once');

  // 3. Offline add + reload while offline keeps the task; reconnecting flushes it without duplicates.
  await setOffline(true);
  await add(name('offline add'));
  await waitFor('offline add on screen', () => seen(name('offline add')));
  await page.reload();
  await page.getByRole('button', { name: 'Menu', exact: true }).waitFor();
  await waitFor('offline add after offline reload', () => seen(name('offline add')));
  assert.equal((await serverTasks()).filter(t => t.title === name('offline add')).length, 0);
  await setOffline(false);
  await open();
  await waitFor('offline add flushed', async () => (await serverTasks()).filter(t => t.title === name('offline add')).length === 1);
  await waitFor('offline add still on screen', () => seen(name('offline add')));
  assert.equal((await page.locator('body').innerText()).split(name('offline add')).length - 1 >= 1, true);
  step('offline add survives reload and flushes exactly once');

  // 4. An offline command the server then refuses is retained for review instead of vanishing.
  const victim = (await serverTasks()).find(t => t.title === name('online add'));
  const victimEntity = await v2('POST', '/api/v2/entity', { entity: 'task', id: victim.id });
  await page.evaluate(async ({ id, revision, commandId }) => {
    const open = indexedDB.open('alongside');
    const db = await new Promise((res, rej) => { open.onsuccess = () => res(open.result); open.onerror = () => rej(open.error); });
    await new Promise((res, rej) => {
      const tx = db.transaction('pending_ops', 'readwrite');
      tx.objectStore('pending_ops').put({
        op: 'command',
        commandId,
        intent: { kind: 'task.reopen', id },
        base: revision,
        created_at: new Date().toISOString(),
        attempts: 0,
      });
      tx.oncomplete = res; tx.onerror = () => rej(tx.error);
    });
    db.close();
  }, { id: victim.id, revision: victimEntity.version.revision, commandId: uid('c') });
  await open();
  await waitFor('needs attention list', () => seen('Needs attention (1)'));
  assert.ok(await seen('Reopen a task'));
  assert.ok(await seen(name('online add')), 'task keeps its server title after the refusal');
  await page.getByText('Discard').first().click();
  await waitFor('list cleared', async () => !(await seen('Needs attention')));
  step('refused edit is retained, shown, and discardable; task rolls back to server truth');

  // 4b. Completing a task offline is queued (not lost across a reload) and reaches the server on reconnect.
  const doomed = (await serverTasks()).find(t => t.title === name('online add'));
  await open();
  await page.getByText(name('online add')).first().click();
  await setOffline(true);
  await page.getByRole('button', { name: 'Mark done', exact: true }).click();
  await page.waitForTimeout(500);
  await page.reload();
  await page.getByRole('button', { name: 'Menu', exact: true }).waitFor();
  await page.waitForTimeout(1500);
  assert.equal((await getTask(doomed.id)).status, 'pending');
  await setOffline(false);
  await open();
  await waitFor('completion flushed', async () => (await getTask(doomed.id)).status === 'done');
  step('offline completion survives a reload, then flushes');

  // 4c. A create whose response is lost after the server applied it is replayed, not duplicated.
  await page.route(`${API}/api/v2/changes`, async route => { await route.fetch(); await route.abort('connectionreset'); }, { times: 1 });
  await add(name('lost response'));
  await waitFor('create reached the server', async () => (await serverTasks()).some(t => t.title === name('lost response')));
  await page.waitForTimeout(500);
  await open(); // the retry resends the identical command; the server replays its receipt
  await waitFor('lost-response create still on screen', () => seen(name('lost response')));
  await page.waitForTimeout(1500);
  assert.equal((await serverTasks()).filter(t => t.title === name('lost response')).length, 1);
  step('a create whose response was lost is replayed, not duplicated');

  // 4d. A change made elsewhere while this device was offline is a conflict to review, never a silent overwrite.
  const contested = await createTask(name('contested'));
  await open();
  await page.getByText(name('contested')).first().click();
  await setOffline(true);
  await page.getByRole('button', { name: 'Focus', exact: true }).click();
  await page.waitForTimeout(500);
  await renameTask(contested.id, name('contested elsewhere'));
  await setOffline(false);
  await open();
  await waitFor('conflict retained', () => seen('Needs attention (1)'));
  assert.ok(await seen('Focus a task'));
  assert.equal((await getTask(contested.id)).focused_until, null);
  await page.getByText('Retry', { exact: true }).first().click();
  await waitFor('rebased focus applied', async () => (await getTask(contested.id)).focused_until !== null);
  assert.equal((await getTask(contested.id)).title, name('contested elsewhere'));
  step('an offline edit that raced another device is retained as a conflict; retry rebases it');

  // 5. A task deleted on the server disappears on the next refresh.
  await deleteTask(remote.id);
  await open();
  await waitFor('deleted task gone', async () => !(await seen(remote.title)));
  step('server-side delete propagates');


  // 6. Keyboard shortcuts: bare keys act on the selected task, a modal owns the keyboard, typing is safe.
  const keyed = await createTask(name('keyed'));
  const stepsParent = await createTask(name('steps parent'));
  const stepOne = await createTask(name('first step'));
  const stepTwo = await createTask(name('second step'));
  await setParent(stepOne.id, stepsParent.id, 1);
  await setParent(stepTwo.id, stepsParent.id, 2);
  await open();
  await page.keyboard.press('g');
  await page.keyboard.press('o');
  await page.getByRole('button', { name: 'New routine' }).waitFor();
  await page.keyboard.press('g');
  await page.keyboard.press('t');
  await page.locator('.outline').waitFor();
  step('g o / g t navigate between Routines and Tasks');

  // The same tasks in every layout; the choice survives a reload.
  await page.keyboard.press('v');
  await page.locator('.columns').getByText(name('keyed')).first().waitFor();
  await page.reload();
  await page.locator('.columns').getByText(name('keyed')).first().waitFor();
  await page.locator('.task-row', { hasText: name('keyed') }).dragTo(page.getByRole('group', { name: 'Tomorrow' }));
  const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
  await waitFor('dropping a card on Tomorrow sets its date', async () => {
    const due = (await getTask(keyed.id)).due_date;
    return due && new Date(due).toDateString() === tomorrow.toDateString();
  });
  await page.locator('.task-row', { hasText: name('keyed') }).dragTo(page.getByRole('group', { name: 'Open' }));
  await waitFor('dropping a card on No date clears it', async () => (await getTask(keyed.id)).due_date === null);
  await page.keyboard.press('v');
  await page.locator('.timeline').waitFor();
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('dialog', { name: 'Menu' }).getByRole('button', { name: /^Outline/ }).click();
  await page.locator('.outline').getByText(name('keyed')).first().waitFor();
  // Back undoes one visible step at a time, and choosing a layout leaves the editor.
  await page.locator('.outline').getByText(name('keyed')).first().click();
  await page.keyboard.press('Escape');
  await page.locator('.task-row.cursor', { hasText: name('keyed') }).waitFor();
  await page.keyboard.press('e');
  await page.locator('.edit-form').waitFor();
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('dialog', { name: 'Menu' }).getByRole('button', { name: /^Outline/ }).click();
  await page.locator('.outline').waitFor();
  await page.goBack();
  await page.locator('.edit-form').waitFor();
  await page.goBack();
  await page.locator('.outline').waitFor();
  step('Back retraces the editor and the list one step at a time');

  step('v and the menu switch layouts; a card dragged to a day gets that date, and to No date loses it');

  // Projects made in the app reach the server as a tree, and what is typed inside one is filed there.
  const projectRow = async label => (await snapshot()).entities.find(e => e.entity === 'project' && e.row?.title === name(label))?.row;
  const createProject = async label => {
    await page.getByLabel('Name', { exact: true }).fill(name(label));
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await page.getByRole('heading', { level: 1, name: name(label) }).waitFor();
  };
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('button', { name: 'New project' }).click();
  await createProject('house');
  await page.getByRole('button', { name: 'Add subproject' }).click();
  await createProject('yard');
  await page.getByLabel('Add a task').fill(name('fence'));
  await page.keyboard.press('Enter');
  await page.locator('.outline .row-title', { hasText: name('fence') }).click();
  await page.locator('.task-detail').getByLabel('Add a step').fill(name('posts'));
  await page.keyboard.press('Enter');
  await waitFor('the subproject, its task and the step to sync', async () => {
    const [house, yard, tasks] = [await projectRow('house'), await projectRow('yard'), await serverTasks()];
    const fence = tasks.find(t => t.title === name('fence'));
    const posts = tasks.find(t => t.title === name('posts'));
    return house && yard?.parent_id === house.id && fence?.project_id === yard.id && posts?.parent_id === fence.id && posts.project_id === yard.id;
  });
  await page.keyboard.press('Escape'); // leave the step box
  await page.keyboard.press('v');
  await page.getByRole('button', { name: 'By project' }).click();
  await page.getByRole('navigation', { name: 'Project path' }).getByRole('button', { name: name('house') }).click();
  await page.locator('.task-row', { hasText: name('fence') }).dragTo(page.getByRole('region', { name: name('house') }).getByRole('group'));
  await waitFor('a dropped card to change project with its step', async () => {
    const house = await projectRow('house');
    const moved = (await serverTasks()).filter(t => t.title === name('fence') || t.title === name('posts'));
    return moved.length === 2 && moved.every(t => t.project_id === house.id);
  });
  await page.getByRole('button', { name: `Edit project ${name('house')}` }).click();
  await page.getByRole('button', { name: 'Archive...' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Archive', exact: true }).click();
  await waitFor('the project to be archived', async () => (await projectRow('house')).status === 'archived');
  await page.getByRole('button', { name: 'All', exact: true }).click();
  assert.equal(await page.locator('.task-row', { hasText: name('fence') }).count(), 0);
  await page.getByRole('button', { name: 'By project' }).click();
  await page.keyboard.press('v');
  await page.keyboard.press('v');
  await page.locator('.outline').waitFor();
  step('projects: a tree, tasks and steps filed inside, a card dragged between them, and archiving');

  await page.getByText(name('keyed')).first().click();
  await page.keyboard.press('?');
  const help = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await help.waitFor();
  await page.keyboard.press('x'); // must not complete the task underneath the sheet
  await page.keyboard.press('c'); // nor jump to a search box behind it
  await page.waitForTimeout(700);
  assert.equal((await getTask(keyed.id)).status, 'pending');
  await page.keyboard.press('Escape');
  await help.waitFor({ state: 'detached' });
  step('the help sheet owns the keyboard while open');

  await page.keyboard.press('Escape'); // close the opened task
  await page.keyboard.press('/');
  assert.equal(await page.evaluate(() => document.activeElement?.className ?? ''), 'filter-input');
  await page.keyboard.type('qqx'); // typing never fires shortcuts
  await page.waitForTimeout(500);
  assert.equal((await getTask(keyed.id)).status, 'pending');
  await page.locator('input.filter-input').fill('');
  await page.keyboard.press('Escape');
  step('/ focuses the filter; typing in it fires no shortcuts');

  // Opening a task shows its details; the bare keys then act on that task.
  const toTasks = async () => {
    await open();
    await page.keyboard.press('Escape');
    await page.keyboard.press('g');
    await page.keyboard.press('t');
    await page.locator('.outline').waitFor();
  };
  await toTasks();
  await page.getByText(name('keyed')).first().click();
  await page.keyboard.press('f');
  await waitFor('f focuses the selected task', async () => (await getTask(keyed.id)).focused_until !== null);
  await page.keyboard.press('e');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await toTasks();
  await page.getByText(name('keyed')).first().click();
  await page.keyboard.press('x');
  await waitFor('x completes the selected task', async () => (await getTask(keyed.id)).status === 'done');
  step('f focuses, e opens the editor, x completes the selected task');

  // The current step owns the check: x completes steps in order, then the task itself.
  await toTasks();
  await page.getByText(name('steps parent')).first().click();
  await page.keyboard.press('x');
  await waitFor('first step done', async () => (await getTask(stepOne.id)).status === 'done');
  assert.equal((await getTask(stepsParent.id)).status, 'pending');
  assert.equal((await getTask(stepTwo.id)).status, 'pending');
  await page.keyboard.press('x');
  await waitFor('second step done', async () => (await getTask(stepTwo.id)).status === 'done');
  assert.equal((await getTask(stepsParent.id)).status, 'pending');
  await page.keyboard.press('x');
  await waitFor('task done once its steps are', async () => (await getTask(stepsParent.id)).status === 'done');
  step('x completes the current step, then the task once every step is done');

  // 7. Quick-add reads the date and time out of what is typed (the shared TypeScript parser in shared/quickadd/parser.ts).
  //    The local worker has no AI binding, so the parser's reading is the whole result. A repeat makes a routine unless it is kept as a task.
  await open();
  await add(`${name('capture')} tomorrow at 5pm`);
  await waitFor('captured task with its due time on the server', async () => (await serverTasks()).some(t => t.title === name('capture') && t.due_date));
  const captured = (await serverTasks()).find(t => t.title === name('capture'));
  const tomorrowFivePm = new Date(); tomorrowFivePm.setDate(tomorrowFivePm.getDate() + 1); tomorrowFivePm.setHours(17, 0, 0, 0);
  assert.equal(captured.due_all_day, false);
  assert.equal(new Date(captured.due_date).getTime(), tomorrowFivePm.getTime());
  await add(`${name('watering')} every sunday`);
  await waitFor('routine from the capture box', async () => (await serverDuties()).some(d => d.title === name('watering') && d.rrule === 'FREQ=WEEKLY;BYDAY=SU' && d.timezone === null));
  await page.getByPlaceholder('Add a task...').first().fill(`${name('repeater')} every sunday`);
  await page.getByRole('button', { name: 'Keep as a task' }).click();
  await page.getByPlaceholder('Add a task...').first().press('Enter');
  await waitFor('repeat kept in the title', async () => (await serverTasks()).some(t => t.title === `${name('repeater')} every sunday`));
  assert.equal((await serverTasks()).find(t => t.title === `${name('repeater')} every sunday`).due_date, null);
  step('quick-add lifts the date and time out of the title; a repeat makes a routine, or stays in the title of a task');

  // The editor's fields that are not text: a deadline with a time, a start date and the kind.
  await page.locator('.task-row', { hasText: name('capture') }).first().click();
  await page.keyboard.press('e');
  await page.getByLabel('Kind').selectOption('plan');
  await page.locator('#edit-start').fill('2027-03-01');
  await page.locator('#edit-deadline').fill('2027-03-05');
  await page.locator('#edit-deadline-time').fill('09:30');
  await page.getByRole('button', { name: 'Save' }).click();
  await waitFor('dates and kind on the server', async () => { const t = await getTask(captured.id); return t.deadline && t.available_from && t.task_type === 'plan'; });
  const dated = await getTask(captured.id);
  assert.equal(JSON.parse(dated.available_from).date, '2027-03-01');
  assert.equal(new Date(JSON.parse(dated.deadline).at).getTime(), new Date(2027, 2, 5, 9, 30).getTime());
  assert.equal(dated.due_date, captured.due_date);
  step('the editor sets the kind, a start date and a timed deadline, and leaves the due date alone');

  // 8. Routines: start one from the PWA, pause it, then change its schedule (ends it and starts a new one).
  //    Reload first: the capture box keeps focus after step 7, and typing in it fires no shortcuts.
  await open();
  await page.keyboard.press('Escape');
  await page.keyboard.press('g');
  await page.keyboard.press('o');
  await page.getByRole('button', { name: 'New routine' }).click();
  await page.getByLabel('What repeats').fill(name('routine'));
  await page.getByLabel('Repeats', { exact: true }).selectOption('weekdays');
  await page.getByRole('button', { name: 'Start routine' }).click();
  await waitFor('routine on server', async () => (await serverDuties()).some(d => d.title === name('routine') && d.rrule === 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR' && d.timezone === null));
  await page.getByRole('button', { name: 'Pause' }).click();
  await waitFor('routine paused', async () => (await serverDuties()).some(d => d.title === name('routine') && d.status === 'paused'));
  await page.getByRole('button', { name: 'Change schedule' }).click();
  await page.getByLabel('Repeats', { exact: true }).selectOption('daily');
  await page.getByRole('button', { name: 'End this and start the new schedule' }).click();
  await waitFor('old routine ended, new one daily', async () => {
    const mine = (await serverDuties()).filter(d => d.title === name('routine'));
    return mine.length === 2 && mine.some(d => d.status === 'ended') && mine.some(d => d.status === 'active' && d.rrule === 'FREQ=DAILY');
  });
  step('g o opens Routines; start, pause and change a routine schedule');

  // The next occurrence: skip it, take that back, make its task early, then skip that open task.
  const daily = async () => (await serverDuties()).find(d => d.title === name('routine') && d.status === 'active');
  const nextWas = (await daily()).next_occurrence_at;
  await page.getByRole('button', { name: 'Skip this one' }).click();
  await waitFor('next occurrence skipped', async () => (await daily()).next_occurrence_at > nextWas);
  await page.getByRole('button', { name: 'Undo' }).click();
  await waitFor('skip taken back', async () => (await daily()).next_occurrence_at === nextWas);
  await page.getByRole('button', { name: 'Do it early' }).click();
  const made = async () => (await serverTasks()).filter(t => t.duty_id !== null && t.title === name('routine') && t.due_date === nextWas);
  await waitFor('task made early', async () => (await made()).length === 1 && (await daily()).next_occurrence_at > nextWas);
  await page.keyboard.press('Escape');
  await page.keyboard.press('g');
  await page.keyboard.press('t');
  // By id: from 12:00 UTC, when all-day routines come due, both routines have also made a task for today with this title.
  await page.locator(`.task-row[data-task-id="${(await made())[0].id}"]`).click();
  await page.getByRole('button', { name: 'Skip this one' }).click();
  await page.getByRole('button', { name: 'Delete and skip' }).click();
  await waitFor('open task skipped', async () => (await made()).length === 0);
  assert.equal((await daily()).status, 'active');
  step('a routine can be skipped, unskipped and started early, and its open task skipped');

  // Sets: a routine whose task comes with dated steps, early enough for the first; its steps changed from the task; and a task made to repeat.
  const dayFrom = days => { const d = new Date(); d.setDate(d.getDate() + days); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const duty = async label => (await serverDuties()).find(d => d.title === name(label));
  await open();
  await page.keyboard.press('Escape');
  await page.keyboard.press('g');
  await page.keyboard.press('o');
  await page.getByRole('button', { name: 'New routine' }).click();
  await page.getByLabel('What repeats').fill(name('meeting'));
  await page.getByLabel('Starting').fill(dayFrom(2));
  await page.getByRole('button', { name: 'Add a step' }).click();
  await page.getByLabel('Step 1', { exact: true }).fill(name('Agenda'));
  await page.getByLabel(`When ${name('Agenda')} is due`).selectOption('before');
  await page.getByLabel(`Days for ${name('Agenda')}`).fill('4');
  await page.getByRole('button', { name: 'Add a step' }).click();
  await page.getByLabel('Step 2', { exact: true }).fill(name('Minutes'));
  await page.getByLabel(`When ${name('Minutes')} is due`).selectOption('after');
  await page.getByLabel('Repeats', { exact: true }).selectOption('yearly');
  await page.getByRole('button', { name: 'Start routine' }).click();
  const meeting = async () => (await serverTasks()).filter(t => t.duty_id !== null && t.title === name('meeting'));
  const stepsOfMeeting = async () => { const [task] = await meeting(); return task ? (await serverTasks()).filter(t => t.parent_id === task.id).sort((a, b) => a.position - b.position) : []; };
  await waitFor('set made early', async () => (await stepsOfMeeting()).length === 2);
  assert.equal((await meeting()).length, 1);
  assert.equal((await meeting())[0].due_date, `${dayFrom(3)}T12:00:00Z`);
  assert.deepEqual((await stepsOfMeeting()).map(t => [t.title, t.due_date]), [[name('Agenda'), `${dayFrom(-2)}T12:00:00Z`], [name('Minutes'), `${dayFrom(3)}T12:00:00Z`]]);
  await open();
  await page.locator(`.task-row[data-task-id="${(await meeting())[0].id}"]`).click();
  await page.getByLabel('Add a step').fill(name('Tidy up'));
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Use these steps from now on' }).click();
  await waitFor('steps kept by the routine', async () => JSON.parse((await duty('meeting')).steps).map(s => s.dayOffset).join('/') === '-4/1/');
  await page.getByRole('button', { name: 'Use these steps from now on' }).waitFor({ state: 'detached' });
  await open();
  await add(`${name('club')} tomorrow`);
  await waitFor('task to repeat', async () => (await serverTasks()).some(t => t.title === name('club')));
  await open();
  await page.locator(`.task-row[data-task-id="${(await serverTasks()).find(t => t.title === name('club')).id}"]`).click();
  await page.getByRole('button', { name: 'Make this repeat' }).click();
  await page.getByRole('button', { name: 'Start routine' }).click();
  await waitFor('routine from a task', async () => (await duty('club'))?.next_occurrence_at === `${dayFrom(8)}T12:00:00Z`);
  assert.equal((await serverTasks()).filter(t => t.title === name('club')).length, 1);
  step('a routine makes its task with dated steps, takes steps back from it, and can start from a task');

  // 9. Reminders: an all-day due date needs a workspace time zone first; the worker must accept each edit.
  const serverReminders = async taskId => (await snapshot()).entities.filter(e => e.entity === 'reminder' && e.row?.task_id === taskId).map(e => e.row);
  await open();
  await add(`${name('remind')} tomorrow`);
  await waitFor('task to remind about', async () => (await serverTasks()).some(t => t.title === name('remind') && t.due_all_day));
  const remindId = (await serverTasks()).find(t => t.title === name('remind')).id;
  await open();
  await page.locator('.task-row', { hasText: name('remind') }).first().click();
  await page.getByRole('button', { name: 'Remind me', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: `Remind me about ${name('remind')}` });
  await dialog.getByLabel(/^When/).selectOption('target');
  const adoptZone = dialog.getByRole('button', { name: /^Use / });
  await adoptZone.click();
  await adoptZone.waitFor({ state: 'detached' });
  await dialog.getByRole('button', { name: 'Set reminder' }).click();
  await waitFor('reminder on server', async () => (await serverReminders(remindId)).some(r => r.trigger_json.includes('"role":"target"')));
  await waitFor('time zone on server', async () => (await v2('GET', '/api/v2/capabilities')).setupRequired === false);
  await page.getByRole('button', { name: /^Change reminder: Tomorrow at/ }).click();
  await page.getByLabel(/^Message/).fill('Reworded');
  await page.getByLabel(/^When/).selectOption('at');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await waitFor('reminder reworded and moved', async () => (await serverReminders(remindId)).some(r => r.title === 'Reworded' && r.trigger_json.startsWith('{"kind":"at"')));
  await page.getByRole('button', { name: /^Change reminder: / }).click();
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await waitFor('reminder removed', async () => (await serverReminders(remindId)).every(r => r.status === 'cancelled'));
  step('Remind me sets, changes and removes a reminder on the server');

  const noisy = warnings.filter(w => /diverge|canonical|Sync error|could not apply/i.test(w));
  assert.deepEqual(noisy, [], `unexpected sync warnings: ${noisy.join(' | ')}`);
  step('no sync warnings');
  console.log('PASS');
} catch (error) {
  await page.screenshot({ path: process.env.E2E_SHOT ?? 'e2e-failure.png' }).catch(() => {});
  console.error('FAIL', error);
  console.error('server tasks:', (await serverTasks().catch(() => [])).map(t => t.title));
  console.error('browser warnings:', warnings.slice(-10));
  console.error('page:', JSON.stringify(await page.evaluate(() => ({ url: location.href, active: document.activeElement?.tagName, text: document.body.innerText.slice(0, 600) })).catch(() => null)));
  console.error('queues:', JSON.stringify(await page.evaluate(async () => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('alongside'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const all = name => new Promise(res => { const q = db.transaction(name).objectStore(name).getAll(); q.onsuccess = () => res(q.result); });
    const out = { pending: await all('pending_ops'), retained: await all('retained_ops') };
    db.close();
    return out;
  }).catch(e => String(e))));
  process.exitCode = 1;
} finally {
  await browser.close();
  // Steps before the tasks that own them: a parent with subtasks can't be deleted.
  for (const d of await serverDuties().catch(() => [])) {
    if (!d.title.startsWith(`e2e-${run}`) || d.status === 'ended') continue;
    const ent = await v2('POST', '/api/v2/entity', { entity: 'duty', id: d.id }).catch(() => null);
    if (ent) await v2('POST', '/api/v2/changes', { contractVersion: 2, commandId: uid('c'), actor: 'user', commands: [{ kind: 'duty.status.set', id: d.id, expectedRevision: ent.version.revision, status: 'ended' }] }).catch(() => {});
  }
  const leftovers = await serverTasks();
  for (const t of [...leftovers.filter(t => t.parent_id), ...leftovers.filter(t => !t.parent_id)]) await deleteTask(t.id).catch(() => {});
}
