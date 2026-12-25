const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../bootstrap.js'), 'utf8').replace(/\r\n/g, '\n');
const plain = value => JSON.parse(JSON.stringify(value));
function discoveryHarness() {
  const items = new Map(), children = [], batches = [], errors = [];
  const owner = { id: 1978, key: 'TIBV3Z67', libraryID: 1, getNotes: () => [...children], loadDataType: async () => {} };
  items.set(owner.id, owner);
  const Zotero = { Items: { get: id => items.get(id), getAsync: async ids => ids.map(id => items.get(id)),
    loadDataTypes: async notes => { batches.push([...notes]); } }, logError: e => errors.push(e) };
  const ctx = vm.createContext({ Services: {}, IOUtils: {}, PathUtils: {}, Zotero, atob, btoa });
  vm.runInContext(source, ctx);
  const doc = { defaultView: { setTimeout }, createElementNS: () => ({}) };
  const note = (id = 1981, overrides = {}) => {
    const n = { id, key: 'MAP' + id, libraryID: 1, parentItemID: owner.id, parentKey: owner.key, parentItem: owner,
      isNote: () => true, getNote: () => '<!--ZOTERO_MINDMAP_NEXT_V1:' + btoa(JSON.stringify({ id: 'root', text: 'map', children: [] })) + '-->', ...overrides };
    items.set(id, n); children.push(id); return n;
  };
  return { ctx, Zotero, owner, note, doc, children, items, batches, errors,
    discover: (item = owner, valid) => ctx.discoverMindmapNotes(item, doc, valid) };
}

test('empty discovery is not reused after adding a map under the same paper', async () => {
  const h = discoveryHarness();
  h.Zotero.__mindmapNextRuntimeState = { mindmapNotesCache: new Map([['1:TIBV3Z67', []]]) };
  assert.equal((await h.discover()).length, 0);
  const note = h.note();
  assert.deepEqual([...(await h.discover())], [note]);
});

test('cancelled batched discovery cannot poison the next mount', async () => {
  const h = discoveryHarness();
  for (let i = 0; i < 17; i++) h.note(2000 + i);
  let valid = true;
  h.Zotero.Items.loadDataTypes = async notes => { assert.ok(notes.length <= 8); valid = false; };
  assert.equal((await h.discover(h.owner, () => valid)).length, 0);
  h.Zotero.Items.loadDataTypes = async notes => { assert.ok(notes.length <= 8); };
  assert.equal((await h.discover()).length, 17);
});

test('selected map resolves itself; an ordinary child note resolves sibling maps', async () => {
  const h = discoveryHarness(), map = h.note(), ordinary = h.note(1982, { getNote: () => '<p>ordinary note</p>' });
  assert.deepEqual([...(await h.discover(map))], [map]);
  assert.deepEqual([...(await h.discover(ordinary))], [map]);
  const second = h.note(1983);
  assert.deepEqual([...(await h.discover(map))], [map, second]);
  assert.deepEqual([...(await h.discover({ ...map, parentItem: null, parentKey: null, parentItemID: null }))].map(n => n.id), [map.id]);
});

test('discovery excludes deleted, reparented, cross-library and ordinary notes even with stale child IDs', async () => {
  const h = discoveryHarness(), map = h.note();
  h.note(2, { deleted: true });
  h.note(3, { parentItemID: 99, parentKey: 'OTHER' });
  h.note(4, { libraryID: 2 });
  h.note(5, { getNote: () => '<p>导图 - title alone is not a map</p>' });
  assert.deepEqual([...(await h.discover())], [map]);
  h.owner.deleted = true;
  assert.equal((await h.discover()).length, 0);
});

test('note moved while its content loads is not returned for the old paper', async () => {
  const h = discoveryHarness(), map = h.note();
  h.Zotero.Items.loadDataTypes = async () => { map.parentItemID = 99; map.parentKey = 'OTHER'; };
  assert.equal((await h.discover()).length, 0);
});

function watcherHarness(refresh = async () => true) {
  const h = discoveryHarness(), tasks = new Map();
  let observer, seq = 0, unregistered = 0;
  h.Zotero.Notifier = { registerObserver: (o, types) => { observer = o; assert.deepEqual([...types], ['item']); return 42; },
    unregisterObserver: id => { assert.equal(id, 42); unregistered++; } };
  const win = { setTimeout: fn => { const id = ++seq; tasks.set(id, fn); return id; }, clearTimeout: id => tasks.delete(id) };
  const known = [];
  const cleanup = h.ctx.watchMindmapNoteChanges({ owner: h.owner, item: h.owner, notes: () => known, win, refresh });
  return { ...h, tasks, known, cleanup, unregistered: () => unregistered,
    notify: (ids, event = 'modify', type = 'item') => observer.notify(event, type, ids),
    tick: async () => { const [id, fn] = tasks.entries().next().value; tasks.delete(id); await fn(); } };
}

test('native item observer ignores unrelated changes and debounces relevant events', async () => {
  let calls = 0;
  const h = watcherHarness(async () => { calls++; return true; });
  h.notify([999]); h.notify([h.owner.id], 'modify', 'collection');
  assert.equal(h.tasks.size, 0);
  const map = h.note();
  h.notify([map.id], 'add'); h.notify([h.owner.id]); h.notify([map.id]);
  assert.equal(h.tasks.size, 1);
  await h.tick(); assert.equal(calls, 1); assert.equal(h.tasks.size, 0);
  h.cleanup();
});

test('observer follows deleted/moved known maps even when Items no longer has them', async () => {
  let calls = 0;
  const h = watcherHarness(async () => { calls++; return true; }), map = h.note();
  h.known.push(map); h.items.delete(map.id);
  h.notify([map.id], 'delete'); await h.tick();
  assert.equal(calls, 1); h.cleanup();
});

test('busy refresh retries without overlapping calls; cleanup cancels and unregisters', async () => {
  let calls = 0;
  const h = watcherHarness(async () => ++calls > 1);
  h.cleanup.refresh(); await h.tick(); assert.equal(h.tasks.size, 1);
  await h.tick(); assert.equal(calls, 2); assert.equal(h.tasks.size, 0);
  h.cleanup.refresh(); h.cleanup(); h.cleanup();
  h.notify([h.owner.id]); h.cleanup.refresh();
  assert.equal(h.tasks.size, 0); assert.equal(h.unregistered(), 1);
});

test('notifications during discovery trigger one follow-up; disposal stops pending work', async () => {
  let resolve, calls = 0;
  const h = watcherHarness(() => { calls++; return new Promise(r => { resolve = r; }); });
  h.cleanup.refresh(); const first = h.tick();
  h.notify([h.owner.id]); h.notify([h.owner.id]); assert.equal(h.tasks.size, 0);
  resolve(true); await first; assert.equal(h.tasks.size, 1);
  const second = h.tick(); h.cleanup(); resolve(false); await second;
  assert.equal(calls, 2); assert.equal(h.tasks.size, 0);
});

function refreshHarness(options = {}) {
  const h = discoveryHarness(), map = h.note();
  map.getNoteTitle = () => 'Existing map'; map.tree = { id: 'root', text: 'existing content', children: [] };
  const pending = new Map();
  const s = { disposed: false, isCurrent: () => true, dirty: false, saving: null, changingMap: false,
    activeEditor: null, nodeDrag: null, panStart: null, selectionDrag: null, cancelNodeResize: null,
    endpointDrag: null, connectionDrag: false, pasteBusy: false, nativePastePending: false, aiRequest: null,
    refreshMapsButton: {}, discoveryOwner: h.owner, parentItem: h.owner, doc: h.doc,
    discoverMindmapNotes: async () => [map], isMindmapSource: () => true, readMindmapNote: n => n.getNote(),
    getMindmapRuntimeState: () => ({ pendingMindmapNotes: pending }), pendingOwnerKey: '1:TIBV3Z67',
    mapNotes: [], mindmapNote: null, data: { id: 'draft', text: 'untouched' }, noteTitle: 'draft', renameInput: {},
    selected: null, selectedNodes: new Set(), selectedRelation: null, selectedLines: new Map(),
    noteData: n => n.tree, makeRoot: () => ({ id: 'root', text: 'paper', children: [] }),
    aiUndoState: null, aiUndo: {}, mapOptionsSignature: '', mapSelect: {}, pasteStatus: {},
    flushSave: async () => {}, refreshMapOptions: () => {}, redraw: () => {}, fitMap: () => {}, Zotero: h.Zotero,
    ...options };
  s.setChangingMap = value => { s.changingMap = value; };
  const start = source.indexOf('        const loadMapNote =');
  const end = source.indexOf('        let stopWatchingMaps =', start);
  const refresh = vm.runInNewContext('(() => { ' + source.slice(start, end) + '; return refreshMapList; })()', s);
  return { s, map, pending, refresh };
}

test('refresh of an empty sidebar selects existing map and preserves its content', async () => {
  const h = refreshHarness();
  assert.equal(await h.refresh(), true);
  assert.equal(h.s.mindmapNote, h.map); assert.equal(h.s.data, h.map.tree);
  assert.equal(h.s.mapNotes.length, 1); assert.equal(h.s.noteTitle, 'Existing map');
  assert.equal(h.s.refreshMapsButton.disabled, false);
});

test('refresh never replaces a dirty draft or an active edit/paste/drag', async () => {
  for (const busy of ['dirty', 'saving', 'changingMap', 'activeEditor', 'nodeDrag', 'panStart', 'selectionDrag', 'cancelNodeResize', 'endpointDrag', 'connectionDrag', 'pasteBusy', 'nativePastePending', 'aiRequest']) {
    let discovered = false;
    const h = refreshHarness({ [busy]: true, discoverMindmapNotes: async () => { discovered = true; return []; } });
    assert.equal(await h.refresh(), false, busy); assert.equal(discovered, false, busy);
    assert.equal(h.s.data.text, 'untouched', busy);
  }
});

test('async discovery cannot apply after a paper switch or an edit starts', async () => {
  for (const change of [s => { s.isCurrent = () => false; }, s => { s.dirty = true; }, s => { s.activeEditor = {}; }]) {
    const h = refreshHarness();
    h.s.discoverMindmapNotes = async () => { change(h.s); return [h.map]; };
    await h.refresh(); assert.equal(h.s.mindmapNote, null); assert.equal(h.s.mapNotes.length, 0);
    assert.equal(h.s.data.text, 'untouched');
  }
});

test('paper switch while flushing cannot load old map into the new view', async () => {
  const h = refreshHarness();
  h.s.flushSave = async () => { h.s.isCurrent = () => false; };
  await h.refresh(); assert.equal(h.s.mindmapNote, null); assert.equal(h.s.data.text, 'untouched');
});

test('unchanged current map keeps canvas identity and does not redraw on save notifications', async () => {
  let redraws = 0;
  const h = refreshHarness({ redraw: () => { redraws++; } });
  h.s.mindmapNote = h.map; const original = h.s.data;
  await h.refresh(); assert.equal(h.s.data, original); assert.equal(redraws, 0);
  assert.equal(h.s.noteTitle, 'Existing map');
});

test('removed map leaves a fresh unsaved canvas without writing or inserting null notes', async () => {
  const h = refreshHarness({ discoverMindmapNotes: async () => [] });
  await h.refresh(); assert.equal(h.s.mapNotes.length, 0); assert.equal(h.s.data.text, 'untouched');
  h.s.mindmapNote = h.map; h.map.deleted = true;
  await h.refresh(); assert.equal(h.s.mindmapNote, null); assert.equal(h.s.mapNotes.length, 0);
  assert.equal(h.s.data.text, 'paper');
});
