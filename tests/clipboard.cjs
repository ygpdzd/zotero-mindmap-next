const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../bootstrap.js'), 'utf8').replace(/\r\n/g, '\n');
const ctx = vm.createContext({ Services: {}, IOUtils: {}, PathUtils: {} });
vm.runInContext(source, ctx);
const plain = value => JSON.parse(JSON.stringify(value));
const clipboard = (values = {}, files = [], items = []) => ({ files, items, getData: type => values[type] || '' });
const image = { kind: 'image', name: '截图.png', mime: 'image/png', size: 3, data: 'data:image/png;base64,YWJj' };

test('text, links and markup paste as inert content', () => {
  assert.equal(ctx.snapshotMindmapClipboard(clipboard({ 'text/plain': '第一行\n第二行' })).payload.text, '第一行\n第二行');
  for (const link of ['https://example.org/a', 'mailto:a@example.org', 'zotero://select/library/items/ABC123']) {
    assert.equal(ctx.snapshotMindmapClipboard(clipboard({ 'text/plain': link })).payload.ref, link);
  }
  for (const value of ['https://example.org/ some words', 'javascript:alert(1)']) {
    assert.equal(ctx.snapshotMindmapClipboard(clipboard({ 'text/plain': value })).payload.type, 'text');
  }
  assert.equal(ctx.snapshotMindmapClipboard(clipboard({ 'text/html': '<script>alert(1)</script><b>A&amp;B</b>' })).payload.text, 'A&B');
  assert.equal(ctx.snapshotMindmapClipboard(clipboard({ 'text/uri-list': '# comment\nhttps://example.org' })).payload.ref, 'https://example.org');
});

test('all clipboard files captured synchronously with items fallback', () => {
  const files = [{ name: 'one.pdf' }, { name: 'two.png' }];
  assert.deepEqual(plain(ctx.snapshotMindmapClipboard(clipboard({}, files)).files), files);
  assert.equal(ctx.snapshotMindmapClipboard(clipboard({}, [], [{ kind: 'file', getAsFile: () => files[0] }])).files[0], files[0]);
  assert.equal(ctx.snapshotMindmapClipboard(null).payload, null);
});

test('asset validation preserves previews while rejecting active or oversize content', () => {
  assert.deepEqual(plain(ctx.normalizeMindmapAsset(image)), image);
  assert.equal(ctx.normalizeMindmapAsset({ ...image, data: 'data:image/svg+xml;base64,YWJj' }).data, undefined);
  assert.equal(ctx.normalizeMindmapAsset({ ...image, data: 'data:image/png;base64,' + 'A'.repeat(2_000_000) }).data, undefined);
  assert.equal(ctx.normalizeMindmapAsset([]), null);
  assert.equal(ctx.normalizeMindmapAsset({ ...image, name: '' }), null);
});

test('image layout and HTML export retain image and avoid overlap', () => {
  const root = { id: 'root', text: 'Root', children: [
    { id: 'a', text: 'Image', asset: image, side: 1, children: [] },
    { id: 'b', text: 'Text', side: 1, children: [] }
  ] };
  const layout = ctx.computeMindmapLayout(root, ['#3478c8']);
  const a = layout.positions.get(root.children[0]), b = layout.positions.get(root.children[1]);
  assert.equal(a.height, 124);
  assert.equal(b.height, 72);
  assert.ok(Math.abs(a.y - b.y) >= (a.height + b.height) / 2 + 24);
  const escape = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  assert.ok(ctx.renderMindmapNoteHTML(root, 'Map', escape).includes(image.data));
  assert.ok(ctx.renderMindmapAttachmentHTML(root, 'Map', escape, 'marker:', '', '{}').includes('<image href="' + image.data));
});

test('JSON import preserves resource data and links', () => {
  const snippet = source.slice(source.indexOf('        const parseImportedMindmap ='), source.indexOf('        const importMap ='));
  const parse = vm.runInContext(`(() => { ${snippet}; return parseImportedMindmap; })()`, ctx);
  const root = { id: 'root', text: 'root', children: [{ id: 'child', text: 'file', ref: 'mailto:a@example.org', asset: image, children: [] }] };
  const child = parse(JSON.stringify(root)).children[0];
  assert.deepEqual(plain(child.asset), image);
  assert.equal(child.ref, root.children[0].ref);
});

function pasteHarness(options = {}) {
  const root = { children: [] }, parent = { children: [] };
  let pending, handler;
  const added = [];
  const state = { data: root, selected: parent, pasteAtRoot: false, disposed: false, changingMap: false, pasteBusy: false,
    pasteStatus: {}, flatten: () => [root, parent], snapshotMindmapClipboard: ctx.snapshotMindmapClipboard,
    runAsync: fn => { pending = fn(); }, redraw: () => {},
    importClipboardFile: async file => ({ text: file.name }),
    blankPoint: { x: 125, y: -73 },
    addDroppedNode: (payload, target, deferred, placement) => { added.push({ payload, target, placement }); state.selected = {}; },
    viewport: { addEventListener: (type, fn) => { handler = fn; } }, ...options };
  const start = source.indexOf('        const pasteSnapshot =');
  vm.runInNewContext(source.slice(start, source.indexOf('        // Retry initial hidden-pane', start)), state);
  return { state, root, parent, added, fire: async (data, tagName = 'DIV') => {
    const event = { target: { tagName }, clipboardData: data, preventDefault() { this.prevented = true; }, stopPropagation() {} };
    handler(event); await pending; return event;
  } };
}

test('multiple files use captured parent, even when selection changes', async () => {
  const h = pasteHarness();
  await h.fire(clipboard({}, [{ name: 'a.pdf' }, { name: 'b.png' }]));
  assert.equal(h.added.length, 2);
  assert.ok(h.added.every(entry => entry.target === h.parent));
});

test('blank canvas paste carries clicked coordinates rather than attaching to selected branch', async () => {
  const h = pasteHarness({ pasteAtRoot: true });
  await h.fire(clipboard({ 'text/plain': 'blank canvas' }));
  assert.equal(h.added.length, 1);
  assert.equal(h.added[0].target, h.root);
  assert.deepEqual(plain(h.added[0].placement), { x: 125, y: -73 });
});

test('blank canvas pointer interaction explicitly gives the canvas keyboard focus', () => {
  const start = source.indexOf("        viewport.addEventListener('pointerdown', event => {\n          if (event.button !== 0");
  const end = source.indexOf('        const movePointer', start);
  let handler, focused = false;
  const scope = {
    viewport: { contains: () => true, addEventListener: (_, fn) => { handler = fn; }, focus: () => { focused = true; }, style: {}, setPointerCapture: () => {} },
    getNodeElement: () => null, panStart: null, nodeDrag: null, endpointDrag: null, pasteAtRoot: false, blankPoint: {}, worldPoint: () => ({ x: 10, y: 20 }),
    finishEdit: () => {}, listenForDrag: () => {}, panX: 0, panY: 0, viewReady: false,
    selectedRelation: null, clearCanvasSelection() {}, syncRelationPanel() {}, updateSelectionVisuals() {}
  };
  vm.runInNewContext(source.slice(start, source.indexOf("        viewport.addEventListener('pointermove'", start)), scope);
  handler({ button: 0, target: {}, clientX: 10, clientY: 20, pointerId: 1, preventDefault() {} });
  assert.equal(scope.pasteAtRoot, true);
  assert.equal(focused, true);
});

test('image annotation drag reads cache and preserves PDF location over file fallback', async () => {
  let pending;
  const root = { children: [] }, additions = [];
  const payload = { text: 'Figure', ref: 'zotero://open-pdf/library/items/PDF?annotation=ANN', annotationImage: { libraryID: 1, key: 'ANN', attachmentID: 42 } };
  const scope = {
    data: root, pasteBusy: false, disposed: false, changingMap: false,
    parseDropReference: () => payload, getDropFiles: () => [{ name: 'fallback.png' }],
    flatten: () => [root], pasteStatus: {}, runAsync: fn => { pending = fn(); }, redraw: () => {},
    Zotero: { Items: { getByLibraryAndKey: () => ({ isAnnotation: () => true, parentID: 42 }) },
      Annotations: { getCacheImagePath: () => 'annotation.png' }, File: { generateDataURI: async () => image.data } },
    IOUtils: { stat: async () => ({ size: 3 }) }, normalizeMindmapAsset: ctx.normalizeMindmapAsset,
    addDroppedNode: (p, parent) => additions.push({ p, parent }),
    importClipboardFile: () => { throw new Error('should use annotation'); }
  };
  const start = source.indexOf('        const handleResourceDrop =');
  const end = source.indexOf('        const addDroppedNode =', start);
  const handler = vm.runInNewContext(`(() => { ${source.slice(start, end)}; return handleResourceDrop; })()`, scope);
  handler({}, root); await pending;
  assert.equal(additions.length, 1);
  assert.equal(additions[0].p.asset.data, image.data);
  assert.equal(additions[0].p.ref, payload.ref);
  assert.equal(scope.pasteBusy, false);
});

test('map switch during file read cannot insert into another map', async () => {
  const h = pasteHarness();
  h.state.importClipboardFile = async () => { h.state.data = {}; return { text: 'file' }; };
  await h.fire(clipboard({}, [{ name: 'a.pdf' }]));
  assert.equal(h.added.length, 0);
});

test('editing inputs retain native paste', async () => {
  for (const tag of ['INPUT', 'TEXTAREA', 'SELECT']) {
    const h = pasteHarness();
    assert.equal((await h.fire(clipboard({ 'text/plain': 'hello' }), tag)).prevented, undefined);
    assert.equal(h.added.length, 0);
  }
});

test('import failure reports error while preserving other successful files', async () => {
  const h = pasteHarness({ importClipboardFile: async file => {
    if (file.name === 'bad') throw new Error('read failed');
    return { text: file.name };
  } });
  await h.fire(clipboard({}, [{ name: 'bad' }, { name: 'good' }]));
  assert.equal(h.added.length, 1);
  assert.match(h.state.pasteStatus.textContent, /read failed/);
});

function importHarness(parent = null) {
  const calls = [];
  const attachment = { key: 'ATTACH', eraseTx: async () => calls.push('erase') };
  const scope = {
    parentItem: parent, libraryID: 7,
    readClipboardFile: async (_, url) => url ? image.data : new Uint8Array([1, 2, 3]).buffer,
    Services: { uuid: { generateUUID: () => 'test-unique' } },
    PathUtils: { tempDir: 'temp', join: (...parts) => parts.join('/') },
    IOUtils: { makeDirectory: async () => {}, write: async () => calls.push('write'), remove: async path => calls.push(['cleanup', path]) },
    Zotero: { File: { getValidFileName: name => name }, Attachments: { importFromFile: async options => { calls.push(options); return attachment; } } },
    normalizeMindmapAsset: ctx.normalizeMindmapAsset,
    mindmapImageMIME: ctx.mindmapImageMIME, hostDoc: {}, createMindmapThumbnail: async (_, src) => src,
    zoteroItemURI: item => `zotero://select/library/items/${item.key}`
  };
  const snippet = source.slice(source.indexOf('        const importClipboardFile ='), source.indexOf('        const pasteStatus ='));
  return { calls, scope, importFile: vm.runInNewContext(`(() => { ${snippet}; return importClipboardFile; })()`, scope) };
}

test('file import copies to attachment storage and references the imported item', async () => {
  for (const parent of [null, { id: 12, isRegularItem: () => true }]) {
    const h = importHarness(parent);
    const payload = await h.importFile({ name: 'image.png', size: 3, type: 'image/png' }, () => true);
    assert.equal(payload.ref, 'zotero://select/library/items/ATTACH');
    assert.equal(payload.asset.data, image.data);
    const options = h.calls.find(call => call && call.file);
    assert.equal(options.libraryID, 7);
    assert.equal(options.parentItemID, parent?.id);
    assert.deepEqual(plain(h.calls.at(-1)), ['cleanup', 'temp/mindmap-paste-test-unique']);
  }
});

test('switch during attachment import removes only the uncommitted new attachment', async () => {
  const h = importHarness();
  let current = true;
  h.scope.Zotero.Attachments.importFromFile = async () => {
    current = false;
    return { eraseTx: async () => h.calls.push('erase') };
  };
  assert.equal(await h.importFile({ name: 'file.pdf', size: 3, type: 'application/pdf' }, () => current), null);
  assert.ok(h.calls.includes('erase'));
  assert.equal(h.calls.at(-1)[0], 'cleanup');
});

test('oversize file rejected before reading or importing', async () => {
  const h = importHarness();
  await assert.rejects(h.importFile({ name: 'large', size: 50_000_001 }, () => true), /50 MB/);
  assert.equal(h.calls.length, 0);
});

test('floating nodes remain at absolute coordinates as normal branches change', () => {
  const floating = { id: 'f', text: 'free', floating: true, side: 1, layoutOffset: { x: -213, y: 179 }, children: [] };
  const root = { id: 'root', text: 'root', layoutOffset: { x: 70, y: 30 }, children: [floating] };
  let layout = ctx.computeMindmapLayout(root, ['#123456']);
  assert.equal(layout.positions.get(floating).x, -213);
  assert.equal(layout.positions.get(floating).y, 179);
  root.children.push({ id: 'n', text: 'normal', side: 1, children: [] });
  layout = ctx.computeMindmapLayout(root, ['#123456']);
  assert.equal(layout.positions.get(floating).x, -213);
  assert.equal(layout.positions.get(floating).y, 179);
});

test('relations and floating flags round-trip through JSON import and HTML export', () => {
  const snippet = source.slice(source.indexOf('        const parseImportedMindmap ='), source.indexOf('        const importMap ='));
  const parse = vm.runInContext(`(() => { ${snippet}; return parseImportedMindmap; })()`, ctx);
  const root = { id: 'root', text: 'root', children: [
    { id: 'a', text: 'a', floating: true, layoutOffset: { x: 345, y: -87 }, children: [] },
    { id: 'b', text: 'b', children: [] }
  ], relations: [{ from: 'a', to: 'b' }, { from: 'a', to: 'b' }, { from: 'a', to: 'missing' }] };
  const copy = parse(JSON.stringify(root));
  assert.equal(copy.children[0].floating, true);
  assert.deepEqual(plain(copy.children[0].layoutOffset), { x: 345, y: -87 });
  assert.deepEqual(plain(copy.relations), [{ from: 'a', to: 'b' }]);
  const escape = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  assert.match(ctx.renderMindmapAttachmentHTML(copy, 'Map', escape, 'marker:', '', '{}'), /class="mindmap-relation"/);
  copy.children.pop();
  assert.equal(ctx.normalizeMindmapRelations(copy).length, 0);
});

test('relationship geometry changes with either endpoint and clips to borders', () => {
  const a = { x: 0, y: 0, height: 72 }, b = { x: 300, y: 0, height: 72 };
  const path = ctx.mindmapRelationPath(a, b);
  assert.ok(path.startsWith('M 88 0 L 212 0'));
  assert.notEqual(path, ctx.mindmapRelationPath({ ...a, y: 100 }, b));
  assert.notEqual(path, ctx.mindmapRelationPath(a, { ...b, x: 400 }));
});

test('system clipboard reads native Unicode and images without DOM paste events', async () => {
  const native = vm.createContext({ Services: {}, IOUtils: {}, PathUtils: {} });
  vm.runInContext(source, native);
  let flavor;
  const textValue = { QueryInterface: () => ({ data: '系统剪贴板文字' }) };
  let values = { 'text/unicode': textValue };
  const transfer = { init() {}, addDataFlavor: f => { flavor = f; }, getTransferData: (_, output) => {
    if (!values[flavor]) throw new Error('no flavor'); output.value = values[flavor];
  } };
  let closed = false;
  native.Components = {
    interfaces: { nsIClipboard: { kGlobalClipboard: 1 } },
    classes: {
      '@mozilla.org/widget/transferable;1': { createInstance: () => transfer },
      '@mozilla.org/binaryinputstream;1': { createInstance: () => ({ setInputStream() {}, available: () => 3, readByteArray: () => [1, 2, 3], close: () => { closed = true; } }) }
    }
  };
  native.Services.clipboard = { getData() {} };
  const win = { File: class { constructor(bytes, name, options) { this.name = name; this.type = options.type; this.bytes = bytes; } } };
  let result = await native.readMindmapSystemClipboard(win);
  assert.equal(result.payload.text, '系统剪贴板文字');
  values = { 'image/png': { QueryInterface: () => ({}) } };
  result = await native.readMindmapSystemClipboard(win);
  assert.equal(result.files[0].type, 'image/png');
  assert.equal(closed, true);
});

test('all four anchor sides support curves, orthogonal and straight lines', () => {
  const a = { x: 0, y: 0, width: 188, height: 78 }, b = { x: 400, y: 250, width: 176, height: 124 };
  const anchors = { top: [0, -39], right: [94, 0], bottom: [0, 39], left: [-94, 0] };
  const targets = { top: [400, 188], right: [488, 250], bottom: [400, 312], left: [312, 250] };
  for (const fromSide of Object.keys(anchors)) for (const toSide of Object.keys(targets)) for (const shape of ['curve', 'orthogonal', 'straight']) {
    const path = ctx.mindmapRelationPath(a, b, { fromSide, toSide, shape, arrow: 'none' });
    assert.ok(path.startsWith(`M ${anchors[fromSide].join(' ')}`));
    assert.ok(path.endsWith(targets[toSide].join(' ')));
    assert.doesNotMatch(path, /NaN|Infinity/);
    if (shape === 'curve') assert.match(path, / C /);
    if (shape === 'orthogonal') {
      const points = [...path.matchAll(/[ML] (-?[\d.]+) (-?[\d.]+)/g)].map(m => [+m[1], +m[2]]);
      for (let i = 1; i < points.length; i++) assert.ok(points[i][0] === points[i - 1][0] || points[i][1] === points[i - 1][1]);
    }
  }
});

test('relation styles round-trip and unsafe values fall back without losing old links', () => {
  const root = { id: 'root', text: 'root', children: [{ id: 'a', text: 'A', children: [] }],
    relations: [{ from: 'root', to: 'a', shape: 'orthogonal', fromSide: 'bottom', toSide: 'left', arrow: 'both' }] };
  assert.deepEqual(plain(ctx.normalizeMindmapRelations(root)), root.relations);
  const snippet = source.slice(source.indexOf('        const parseImportedMindmap ='), source.indexOf('        const importMap ='));
  const parse = vm.runInContext(`(() => { ${snippet}; return parseImportedMindmap; })()`, ctx);
  assert.deepEqual(plain(parse(JSON.stringify(root)).relations), root.relations);
  root.relations[0] = { from: 'root', to: 'a', shape: '<script>', fromSide: 'unknown', arrow: '<svg>' };
  assert.deepEqual(plain(ctx.normalizeMindmapRelations(root)), [{ from: 'root', to: 'a' }]);
});

test('arrow count and curve tangents follow the selected anchors', () => {
  const a = { x: 0, y: 0 }, b = { x: 200, y: 300 };
  for (const [arrow, count] of [['none', 1], ['end', 2], ['both', 3]]) {
    const path = ctx.mindmapRelationPath(a, b, { shape: 'curve', fromSide: 'bottom', toSide: 'top', arrow });
    assert.equal((path.match(/M /g) || []).length, count);
    assert.match(path, /^M 0 36 C 0 /);
  }
  assert.doesNotMatch(ctx.mindmapRelationPath(a, a, { shape: 'curve', arrow: 'both' }), /NaN|Infinity/);
});

test('HTML export uses saved curve style and root node width', () => {
  const root = { id: 'root', text: 'root', children: [{ id: 'a', text: 'A', side: 1, children: [] }], relations: [{ from: 'root', to: 'a', shape: 'curve', fromSide: 'top', toSide: 'bottom', arrow: 'both' }] };
  const html = ctx.renderMindmapAttachmentHTML(root, 'map', String, '', '', '{}');
  assert.match(html, /class="mindmap-relation" d="[^"\n]* C /);
});

test('line picking keeps a constant screen tolerance at every zoom', () => {
  const line = { selection: { from: 'root', to: 'a' }, path: {
    getBBox: () => ({ x: -300, y: -200, width: 400, height: 0 }), getTotalLength: () => 400,
    getPointAtLength: distance => ({ x: -300 + distance, y: -200 })
  } };
  for (const zoom of [.1, .5, 1, 1.8]) {
    assert.equal(ctx.findMindmapLineAt([line], { x: -150, y: -200 + 7 / zoom }, zoom), line);
    assert.equal(ctx.findMindmapLineAt([line], { x: -150, y: -200 + 12 / zoom }, zoom), null);
  }
});

test('line pointer capture selects before canvas pan, but preserves node interactions', () => {
  const start = source.indexOf('        const interceptLinePress =');
  const end = source.indexOf("        viewport.addEventListener('pointerdown', interceptLinePress", start);
  const line = { selection: { tree: true, from: 'root', to: 'a' } };
  const picked = [];
  const scope = { nodeDrag: null, panStart: null, selectionDrag: null, connectionDrag: false, endpointDrag: null, activeEditor: null,
    contextMenu: { contains: () => false }, selectableLines: [line], zoom: 1,
    worldPoint: () => ({ x: 10, y: 0 }), findMindmapLineAt: () => line, chooseLine: value => picked.push(value) };
  const handler = vm.runInNewContext(`(() => { ${source.slice(start, end)}; return interceptLinePress; })()`, scope);
  const event = { button: 0, target: { closest: () => null }, preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; } };
  handler(event);
  assert.equal(picked.length, 1); assert.equal(event.stopped, true);
  handler({ ...event, target: { closest: () => ({}) } });
  assert.equal(picked.length, 1);
});

test('disconnecting a branch keeps its subtree, positions and independent relations', () => {
  const child = { id: 'c', text: 'C', children: [], layoutOffset: { x: 30, y: 40 } };
  const branch = { id: 'b', text: 'B', children: [child], layoutOffset: { x: 30, y: 40 } };
  const parent = { id: 'a', text: 'A', side: -1, children: [branch] };
  const root = { id: 'root', text: 'Root', children: [parent], relations: [{ from: 'c', to: 'root' }] };
  let layout = ctx.computeMindmapLayout(root, ['#333333']);
  const beforeBranch = layout.positions.get(branch), beforeChild = layout.positions.get(child);
  assert.equal(ctx.detachMindmapBranch(root, branch, layout), true);
  assert.equal(parent.children.length, 0); assert.equal(branch.children[0], child);
  assert.equal(branch.floating, true);
  layout = ctx.computeMindmapLayout(root, ['#333333']);
  for (const [node, before] of [[branch, beforeBranch], [child, beforeChild]]) {
    assert.equal(layout.positions.get(node).x, before.x);
    assert.equal(layout.positions.get(node).y, before.y);
  }
  assert.equal(ctx.normalizeMindmapRelations(root).length, 1);
  assert.equal(ctx.detachMindmapBranch(root, root, layout), false);
});

test('branch style survives JSON import', () => {
  const snippet = source.slice(source.indexOf('        const parseImportedMindmap ='), source.indexOf('        const importMap ='));
  const parse = vm.runInContext(`(() => { ${snippet}; return parseImportedMindmap; })()`, ctx);
  const style = { shape: 'orthogonal', arrow: 'both', fromSide: 'bottom', toSide: 'left' };
  const root = { id: 'root', text: 'R', children: [{ id: 'a', text: 'A', children: [], branchStyle: style }] };
  assert.deepEqual(plain(parse(JSON.stringify(root)).children[0].branchStyle), style);
});

test('ports appear only on selected nodes and disappear while a line is selected', () => {
  const start = source.indexOf('        const updateSelectionVisuals =');
  const end = source.indexOf('        const redraw =', start);
  const node = {}, other = {};
  const ports = Array.from({ length: 4 }, () => ({ hidden: false, style: {} }));
  const hiddenPorts = Array.from({ length: 4 }, () => ({ hidden: false, style: {} }));
  const scope = { currentLines: () => [], selectableLines: [], selectedRelation: null, selectedNodes: new Set([node]), endpointLayer: { replaceChildren() {} },
    nodeElements: new Map([[node, { style: {}, querySelector: () => null, querySelectorAll: () => ports }], [other, { style: {}, querySelector: () => null, querySelectorAll: () => hiddenPorts }]]) };
  const update = vm.runInNewContext(`(() => { ${source.slice(start, end)}; return updateSelectionVisuals; })()`, scope);
  update(); assert.ok(ports.every(p => !p.hidden)); assert.ok(hiddenPorts.every(p => p.hidden));
  scope.selectedRelation = { from: 'a', to: 'b' }; scope.selectedNodes.clear(); update(); assert.ok(ports.every(p => p.hidden));
  scope.selectedRelation = null; scope.selectedNodes.clear(); update();
  assert.ok(ports.every(p => p.hidden));
});

test('blank click clears nodes, lines and connection mode for both pointer and mouse paths', () => {
  let cancelled = false, refreshed = false;
  const root = {};
  const scope = { selectedLines: new Map(), data: root, selected: {}, selectedNodes: new Set([{}]), selectedRelation: { from: 'a', to: 'b' },
    selectionAnchor: {}, referenceEditing: true, finishConnection: () => { cancelled = true; },
    referenceSearchResultsReset() {}, syncInspector() {}, updateSelectionVisuals: () => { refreshed = true; } };
  const start = source.indexOf('        const clearCanvasSelection =');
  vm.runInNewContext(source.slice(start, source.indexOf('        const beginMousePan =', start)) + '\nclearCanvasSelection();', scope);
  assert.equal(scope.selectedNodes.size, 0); assert.equal(scope.selectedRelation, null);
  assert.equal(scope.selectionAnchor, null); assert.equal(scope.selected, root);
  assert.ok(cancelled && refreshed);
  const mouse = source.slice(source.indexOf('        const beginMousePan ='), source.indexOf('        const moveMousePan ='));
  assert.match(mouse, /clearCanvasSelection\(\)/);
});

test('large images and missing MIME still get a generated thumbnail on import', async () => {
  const h = importHarness();
  let converted = false;
  h.scope.createMindmapThumbnail = async () => { converted = true; return image.data; };
  const payload = await h.importFile({ name: 'PHOTO.PNG', size: 5_000_000, type: '' }, () => true);
  assert.ok(converted); assert.equal(payload.asset.kind, 'image'); assert.equal(payload.asset.mime, 'image/png');
  assert.equal(payload.asset.data, image.data);
  assert.equal(ctx.mindmapImageMIME('application/octet-stream', 'photo.jpg'), 'image/jpeg');
  assert.equal(ctx.mindmapNodeHeight({ asset: { ...image, data: undefined } }), 124);
});

test('thumbnail bounds and size limits retain small images and shrink large images', async () => {
  for (const [width, height] of [[4000, 3000], [20, 10], [120, 4000]]) {
    let canvas;
    const doc = { defaultView: { setTimeout, clearTimeout }, createElement: tag => {
      if (tag === 'img') return { naturalWidth: width, naturalHeight: height, set src(_) { this.onload(); } };
      canvas = { getContext: () => ({ drawImage() {} }), toDataURL: () => image.data }; return canvas;
    } };
    assert.equal(await ctx.createMindmapThumbnail(doc, 'data:image/png;base64,AAAA'), image.data);
    assert.ok(canvas.width <= 320 && canvas.height <= 240 && canvas.width <= width && canvas.height <= height);
  }
});

test('image source prefers local attachment, supports group libraries and falls back safely', async () => {
  let library, available = true;
  const scope = vm.createContext({ Services: { io: { newFileURI: file => ({ spec: 'file:///' + file }) } },
    IOUtils: { exists: async () => available }, PathUtils: {},
    Zotero: { Libraries: { userLibraryID: 1 }, Groups: { getLibraryIDFromGroupID: id => id + 100 },
      Items: { getByLibraryAndKey: id => { library = id; return { isAttachment: () => true,
        attachmentContentType: 'image/png', getFilePathAsync: async () => 'original.png' }; } },
      File: { pathToFile: path => path }, logError() {} } });
  vm.runInContext(source, scope);
  const node = { asset: image, ref: 'zotero://select/library/items/ABCD1234' };
  assert.equal(await scope.resolveMindmapImageSource(node), 'file:///original.png'); assert.equal(library, 1);
  node.ref = 'zotero://select/groups/42/items/ABCD1234';
  assert.equal(await scope.resolveMindmapImageSource(node), 'file:///original.png'); assert.equal(library, 142);
  available = false; assert.equal(await scope.resolveMindmapImageSource(node), image.data);
  node.ref = 'https://example.org/image.png'; node.asset = { ...image, data: undefined };
  assert.equal(await scope.resolveMindmapImageSource(node), '');
});

test('image preview waits for chrome document and uses a Zotero window', async () => {
  const url = 'chrome://zotero-mindmap-next/content/popout.xhtml';
  let mount, child, args;
  const doc = { documentURI: 'about:blank', readyState: 'complete', documentElement: { style: {} },
    body: { style: {}, replaceChildren: element => { child = element; } }, createElement: () => ({ style: {} }) };
  const win = { document: doc, closed: false, addEventListener: (_, fn) => { mount = fn; }, setTimeout: fn => fn() };
  const owner = { openDialog: (...values) => { args = values; return win; } };
  const viewer = ctx.mountMindmapImageViewer;
  ctx.mountMindmapImageViewer = (_, src) => { child = { src }; };
  await ctx.openMindmapImagePreview(owner, { text: 'Image', asset: image });
  assert.equal(child, undefined); assert.equal(args[0], url); assert.match(args[2], /chrome/);
  doc.documentURI = url; await mount(); assert.equal(child.src, image.data); assert.equal(doc.title, image.name);
  ctx.mountMindmapImageViewer = viewer;
});

function reconnectFixture() {
  const leaf = id => ({ id, text: id, children: [] });
  const a = leaf('a'), b = leaf('b'), c = leaf('c'), d = leaf('d');
  a.side = 1; c.side = -1; a.children = [b]; b.children = [d];
  const root = { id: 'root', text: 'root', children: [a, c], relations: [{ from: 'a', to: 'c', shape: 'orthogonal', fromSide: 'top', toSide: 'left', arrow: 'both' }] };
  return { root, a, b, c, d, layout: ctx.computeMindmapLayout(root, ['#333333']) };
}

test('relationship endpoints reconnect independently and preserve all style fields', () => {
  const f = reconnectFixture();
  let selection = ctx.reconnectMindmapEndpoint(f.root, { from: 'a', to: 'c' }, 'from', 'b', 'bottom', f.layout, ['#333333']);
  assert.deepEqual(plain(selection), { from: 'b', to: 'c' });
  assert.equal(f.root.relations[0].shape, 'orthogonal'); assert.equal(f.root.relations[0].arrow, 'both');
  selection = ctx.reconnectMindmapEndpoint(f.root, selection, 'to', 'd', 'right', f.layout, ['#333333']);
  assert.deepEqual(plain(selection), { from: 'b', to: 'd' });
  assert.equal(f.root.relations[0].fromSide, 'bottom'); assert.equal(f.root.relations[0].toSide, 'right');
  const before = JSON.stringify(f.root);
  assert.equal(ctx.reconnectMindmapEndpoint(f.root, selection, 'to', 'b', 'left', f.layout, ['#333333']), null);
  assert.equal(JSON.stringify(f.root), before);
});

test('branch endpoint changes preserve every node position and reject cycles atomically', () => {
  for (const end of ['from', 'to']) {
    const f = reconnectFixture();
    const selection = { tree: true, from: 'a', to: 'b' };
    const before = new Map([...f.layout.positions].map(([node, p]) => [node, { x: p.x, y: p.y }]));
    const result = ctx.reconnectMindmapEndpoint(f.root, selection, end, 'c', 'bottom', f.layout, ['#333333']);
    assert.ok(result);
    const after = ctx.computeMindmapLayout(f.root, ['#333333']);
    for (const [node, position] of before) {
      assert.equal(after.positions.get(node).x, position.x, node.id + ' x');
      assert.equal(after.positions.get(node).y, position.y, node.id + ' y');
    }
    assert.equal(f.b.children[0], f.d);
    if (end === 'to') assert.equal(f.b.floating, true);
  }
  const f = reconnectFixture(), before = JSON.stringify(f.root);
  assert.equal(ctx.reconnectMindmapEndpoint(f.root, { tree: true, from: 'a', to: 'b' }, 'from', 'd', 'top', f.layout, ['#333333']), null);
  assert.equal(JSON.stringify(f.root), before);
});

test('branch side-only change does not change hierarchy', () => {
  const f = reconnectFixture();
  const result = ctx.reconnectMindmapEndpoint(f.root, { tree: true, from: 'a', to: 'b' }, 'to', 'b', 'left', f.layout, ['#333333']);
  assert.ok(result); assert.equal(f.a.children[0], f.b); assert.equal(f.b.branchStyle.toSide, 'left');
});

test('copy/paste preserves subtree, references, assets, internal edges and positions with fresh IDs', () => {
  let serial = 0; ctx.Services.uuid = { generateUUID: () => `new-${++serial}` };
  const f = reconnectFixture();
  f.b.ref = 'zotero://select/library/items/TEST'; f.b.asset = image; f.b.style = { fill: '#abcdef' };
  f.root.relations.push({ from: 'b', to: 'd', shape: 'curve', arrow: 'both' });
  f.layout = ctx.computeMindmapLayout(f.root, ['#333333']);
  const fragment = ctx.makeMindmapFragment(f.root, new Set([f.a, f.b]), [], f.layout);
  assert.equal(fragment.tree.children.length, 1);
  assert.equal(fragment.tree.relations.length, 1); // External a -> c is excluded.
  const snapshot = ctx.snapshotMindmapClipboard(clipboard({ 'text/plain': JSON.stringify(fragment) }));
  assert.ok(snapshot.fragmentText); assert.equal(snapshot.payload, null);
  const parse = vm.runInContext(`(() => { ${source.slice(source.indexOf('        const parseImportedMindmap ='), source.indexOf('        const importMap ='))}; return parseImportedMindmap; })()`, ctx);
  const tree = parse(snapshot.fragmentText);
  const previous = ctx.computeMindmapLayout(f.root, ['#333333']);
  const added = ctx.pasteMindmapFragment(f.root, tree, f.root, { x: 1000, y: 800 });
  const next = ctx.computeMindmapLayout(f.root, ['#333333']);
  assert.equal(added.length, 3); assert.equal(new Set(next.order.map(node => node.id)).size, next.order.length);
  for (const node of previous.order) {
    assert.equal(next.positions.get(node).x, previous.positions.get(node).x);
    assert.equal(next.positions.get(node).y, previous.positions.get(node).y);
  }
  const b = added.find(node => node.text === 'b'), d = added.find(node => node.text === 'd');
  assert.equal(b.ref, f.b.ref); assert.deepEqual(plain(b.asset), image); assert.equal(b.style.fill, '#abcdef');
  assert.equal(next.positions.get(d).x - next.positions.get(b).x, previous.positions.get(f.d).x - previous.positions.get(f.b).x);
  assert.equal(next.positions.get(d).y - next.positions.get(b).y, previous.positions.get(f.d).y - previous.positions.get(f.b).y);
  assert.ok(f.root.relations.some(edge => edge.from === b.id && edge.to === d.id && edge.arrow === 'both'));
});

test('line-only copying includes endpoints; root IDs and cross-map paste stay valid', () => {
  const f = reconnectFixture();
  f.root.relations.push({ from: 'root', to: 'c', shape: 'orthogonal' });
  const fragment = ctx.makeMindmapFragment(f.root, new Set(), [{ from: 'root', to: 'c' }], f.layout);
  assert.equal(fragment.tree.children.length, 1);
  assert.equal(fragment.tree.children[0].children.length, 1);
  assert.equal(fragment.tree.relations[0].from, 'copy-root');
  const destination = { id: 'root', text: 'Other map', children: [] };
  const pasted = ctx.pasteMindmapFragment(destination, fragment.tree, destination, null);
  assert.equal(pasted.length, 2); assert.equal(destination.relations.length, 1);
  const ids = new Set(pasted.map(node => node.id));
  assert.ok(ids.has(destination.relations[0].from) && ids.has(destination.relations[0].to));
  assert.ok(destination.children.every(node => !node.floating));
});

test('multi-delete on the canvas deletes all selected branches including Ctrl+A descendants', () => {
  const f = reconnectFixture(); let saves = 0;
  const scope = { data: f.root, selectedNodes: new Set([f.root, f.a, f.b, f.c]),
    isDescendant: (a, b) => f.layout.ranges.get(b).start > f.layout.ranges.get(a).start && f.layout.ranges.get(b).start < f.layout.ranges.get(a).end,
    parentOf: node => f.layout.parents.get(node), save: () => saves++, redraw() {} };
  const start = source.indexOf('        const removeSelectedNodes =');
  vm.runInNewContext(source.slice(start, source.indexOf('        const deleteSelection =', start)) + '\nremoveSelectedNodes();', scope);
  assert.equal(f.root.children.length, 0); assert.equal(saves, 1);
});

test('Ctrl-click toggles line selection without clearing node multiselection', () => {
  const node = {}, line = { from: 'a', to: 'b' }, other = { from: 'c', to: 'd' };
  const scope = { selectedLines: new Map(), selectedNodes: new Set([node]), selectedRelation: null,
    lineKey: line => `${line.from}:${line.to}`, finishEdit() {}, inspector: {}, viewport: { focus() {} }, redraw() {} };
  const start = source.indexOf('        const chooseLine =');
  const choose = vm.runInNewContext(`(() => { ${source.slice(start, source.indexOf('        const worldPoint =', start))}; return chooseLine; })()`, scope);
  choose(line, { ctrlKey: true }); choose(other, { ctrlKey: true });
  assert.equal(scope.selectedLines.size, 2); assert.ok(scope.selectedNodes.has(node));
  choose(line, { ctrlKey: true }); assert.equal(scope.selectedLines.size, 1);
  choose(line); assert.equal(scope.selectedLines.size, 1); assert.equal(scope.selectedNodes.size, 0);
});

test('image selection is clamped to original image pixels in either drag direction', () => {
  assert.deepEqual(plain(ctx.mindmapImageRect({ x: 150, y: 90 }, { x: -10, y: 20 }, 100, 80)), { x: 0, y: 20, width: 100, height: 60 });
});

test('paste limits reject before changing the destination map', () => {
  const root = { id: 'root', text: 'root', children: Array.from({ length: 1999 }, (_, i) => ({ id: `n${i}`, text: 'N', children: [], side: 1 })) };
  const fragment = { id: 'clipboard-root', text: 'clip', children: [{ id: 'new', text: 'New', children: [], layoutOffset: { x: 0, y: 0 } }], relations: [] };
  const previous = JSON.stringify(root);
  assert.throws(() => ctx.pasteMindmapFragment(root, fragment, root, null), /2000/);
  assert.equal(JSON.stringify(root), previous);
  assert.equal(fragment.children[0].id, 'new');
});

test('line multi-delete detaches branches and removes relationships while preserving nodes', () => {
  const f = reconnectFixture();
  const lines = [{ tree: true, from: 'a', to: 'b' }, { from: 'a', to: 'c' }];
  const scope = { data: f.root, layoutIndex: f.layout, currentLines: () => lines,
    findNodeById: id => f.layout.byId.get(id), parentOf: node => f.layout.parents.get(node),
    detachMindmapBranch: ctx.detachMindmapBranch, normalizeMindmapRelations: ctx.normalizeMindmapRelations,
    selectedLines: new Map(), selectedRelation: lines[0], save() {}, redraw() {} };
  const start = source.indexOf('        const removeSelectedLine =');
  vm.runInNewContext(source.slice(start, source.indexOf("        relationRemove.addEventListener", start)) + '\nremoveSelectedLine();', scope);
  assert.equal(f.root.relations.length, 0); assert.equal(f.b.floating, true);
  assert.equal(ctx.computeMindmapLayout(f.root, ['#333333']).order.length, 5);
});

function imageViewerHarness() {
  const elements = [], docEvents = {}, winEvents = {};
  const make = tag => {
    const el = { tag, style: {}, events: {}, children: [], naturalWidth: 1000, naturalHeight: 500, clientWidth: 800, clientHeight: 600,
      setAttribute() {}, addEventListener: (type, fn) => { el.events[type] = fn; },
      append: (...children) => el.children.push(...children), appendChild: child => el.children.push(child),
      replaceChildren: (...children) => { el.children = children; }, focus() {}, setPointerCapture() {},
      getBoundingClientRect: () => ({ left: 0, top: 0 }), getContext: () => ({ drawImage: (...args) => { el.draw = args; } }) };
    elements.push(el); return el;
  };
  const doc = { title: 'Image', body: make('body'), createElement: make, addEventListener: (type, fn) => { docEvents[type] = fn; } };
  const win = { document: doc, addEventListener: (type, fn) => { winEvents[type] = fn; } };
  ctx.mountMindmapImageViewer(win, 'file:///image.png');
  const imageElement = elements.find(el => el.tag === 'img'); imageElement.onload();
  return { elements, docEvents, winEvents, image: imageElement, stage: doc.body.children[1],
    click: label => elements.find(el => el.tag === 'button' && el.textContent === label).events.click(),
    event: extra => ({ pointerId: 1, button: 0, preventDefault() {}, ...extra }) };
}

test('image viewer zooms, pans, selects original pixels and copies crop or full image', () => {
  const h = imageViewerHarness(); let copied;
  const original = ctx.copyMindmapImageCanvas;
  ctx.copyMindmapImageCanvas = canvas => { copied = canvas; };
  try {
    const fitted = h.image.style.transform;
    h.stage.events.wheel(h.event({ clientX: 400, clientY: 300, deltaY: -100 }));
    assert.notEqual(h.image.style.transform, fitted);
    h.click('100%'); assert.match(h.image.style.transform, /scale\(1\)/);
    h.click('框选');
    h.stage.events.pointerdown(h.event({ clientX: 200, clientY: 200 }));
    h.stage.events.pointermove(h.event({ clientX: 400, clientY: 300 }));
    h.stage.events.pointerup(h.event({ type: 'pointerup' }));
    h.click('复制图片 / 选区'); assert.equal(copied.width, 200); assert.equal(copied.height, 100);
    h.docEvents.keydown(h.event({ key: 'Escape' }));
    h.docEvents.keydown(h.event({ key: 'c', ctrlKey: true })); assert.equal(copied.width, 1000); assert.equal(copied.height, 500);
    h.click('平移'); const before = h.image.style.transform;
    h.stage.events.pointerdown(h.event({ clientX: 200, clientY: 200 }));
    h.stage.events.pointermove(h.event({ clientX: 250, clientY: 250 }));
    h.stage.events.pointerup(h.event({ type: 'pointerup' })); assert.notEqual(h.image.style.transform, before);
    h.click('适应窗口'); assert.equal(h.image.style.transform, fitted);
  } finally { ctx.copyMindmapImageCanvas = original; }
});


test('Markdown and formulas render offline while code and unsafe markup stay inert', () => {
  const render = ctx.createMindmapRichRenderer(require('../chrome/content/vendor/markdown-it/markdown-it.min.js'), require('../chrome/content/vendor/katex/katex.min.js'));
  assert.match(render('# 标题\n\n**重点** 和 *斜体*\n\n- 内容'), /<strong>重点<\/strong>/);
  assert.match(render('| A | B |\n|---|---|\n| 1 | 2 |'), /<table>/);
  for (const value of ['$E=mc^2$', '$$\\frac{a}{b}$$', '$$\n\\begin{aligned}a&=b\\\\c&=d\\end{aligned}\n$$', '\\(x^2\\)', '\\[x^2\\]']) {
    assert.match(render(value), /class="katex/); assert.doesNotMatch(render(value), /katex-error/);
  }
  const tick = String.fromCharCode(96);
  assert.doesNotMatch(render(tick+'$x^2$'+tick+'\n\n'+tick.repeat(3)+'tex\n$x^2$\n'+tick.repeat(3)), /class="katex/);
  assert.match(render('<img src=x onerror=alert(1)>'), /&lt;img/);
  assert.doesNotMatch(render('![image](https://example.org/track.png) [link](javascript:alert(1)) $\\href{javascript:alert(1)}{X}$'), /<img|<script|href="javascript:/);
  assert.match(render('$\\notACommand{x}$'), /notACommand/);
  assert.doesNotMatch(render('价格 $10 和 $20'), /class="katex/);
});
test('dimensions persist through JSON and affect layout and line anchors', () => {
  assert.equal(ctx.normalizeMindmapDimension(-1, 'width'), 120);
  assert.equal(ctx.normalizeMindmapDimension(Infinity, 'height'), undefined);
  assert.equal(ctx.normalizeMindmapDimension(9000, 'height'), 1000);
  const f = reconnectFixture(); f.a.style = { width: 420, height: 230 };
  const layout = ctx.computeMindmapLayout(f.root, ['#333333']);
  const a = layout.positions.get(f.a), b = layout.positions.get(f.b);
  assert.equal(a.width, 420); assert.equal(a.height, 230);
  assert.ok(b.x - a.x >= (a.width + b.width) / 2);
  assert.ok(ctx.mindmapRelationPath(a, b, { fromSide: 'right', toSide: 'left' }).startsWith('M ' + (a.x + 210) + ' '));
  const parse = vm.runInContext('(() => {' + source.slice(source.indexOf('        const parseImportedMindmap ='), source.indexOf('        const importMap =')) + '; return parseImportedMindmap; })()', ctx);
  const parsed = parse(JSON.stringify(f.root)); assert.equal(parsed.children[0].style.width, 420);
  const fragment = ctx.makeMindmapFragment(f.root, new Set([f.a]), [], layout);
  const added = ctx.pasteMindmapFragment(f.root, parse(JSON.stringify(fragment)), f.root, { x: 1000, y: 1000 });
  assert.equal(added.find(node => node.text === 'a').style.height, 230);
});
test('resizing keeps top-left corners stable and recomputes attached line geometry; reset restores defaults', () => {
  const f = reconnectFixture(), before = ctx.computeMindmapLayout(f.root, ['#333333']);
  const first = ctx.mindmapRelationPath(before.positions.get(f.a), before.positions.get(f.c), { fromSide: 'right' });
  ctx.resizeMindmapNodes(f.root, [[f.a, { width: 420, height: 260 }], [f.b, { width: 320 }]], ['#333333']);
  const after = ctx.computeMindmapLayout(f.root, ['#333333']);
  for (const node of before.order) {
    const a = before.positions.get(node), b = after.positions.get(node);
    assert.equal(b.x - b.width / 2, a.x - a.width / 2);
    assert.equal(b.y - b.height / 2, a.y - a.height / 2);
  }
  assert.notEqual(ctx.mindmapRelationPath(after.positions.get(f.a), after.positions.get(f.c), { fromSide: 'right' }), first);
  ctx.resizeMindmapNodes(f.root, [[f.a, { width: undefined, height: undefined }]], ['#333333']);
  assert.equal(ctx.mindmapNodeWidth(f.a), 176); assert.equal(ctx.mindmapNodeHeight(f.a), 72);
  const reset = ctx.computeMindmapLayout(f.root, ['#333333']).positions.get(f.a), original = before.positions.get(f.a);
  assert.equal(reset.x, original.x); assert.equal(reset.y, original.y);
});
test('HTML export renders Markdown and native MathML with saved dimensions', () => {
  const old = ctx.getMindmapRichRenderer;
  ctx.getMindmapRichRenderer = output => ctx.createMindmapRichRenderer(require('../chrome/content/vendor/markdown-it/markdown-it.min.js'), require('../chrome/content/vendor/katex/katex.min.js'), output);
  try {
    const tree = { id: 'root', text: '**标题** $x^2$', style: { width: 400, height: 200 }, children: [] };
    const html = ctx.renderMindmapAttachmentHTML(tree, 'Map', s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'), 'marker:', '', '{}');
    assert.match(html, /foreignObject/); assert.match(html, /<strong>标题<\/strong>/); assert.match(html, /<math/); assert.match(html, /width="400" height="200"/);
  } finally { ctx.getMindmapRichRenderer = old; }
});

test('bundled renderers load with foreign Gecko globals without polluting the host', () => {
  const base = require('node:path').join(__dirname, '..');
  const foreignGlobal = {}, foreignSelf = {}, targets = [];
  const scope = vm.createContext({ Services: { scriptloader: { loadSubScript: (path, target) => {
    targets.push(target);
    vm.runInNewContext(fs.readFileSync(path, 'utf8'), { ...target, globalThis: foreignGlobal, self: foreignSelf });
  } } }, IOUtils: {}, PathUtils: {} });
  vm.runInContext(source, scope); scope.addonRootURI = base + '/';
  assert.match(scope.getMindmapRichRenderer()('**bold** $x^2$'), /<strong>bold<\/strong>/);
  assert.match(scope.getMindmapRichRenderer()('$x^2$'), /class="katex/);
  assert.match(scope.getMindmapRichRenderer('mathml')('$x^2$'), /<math/);
  assert.deepEqual(foreignGlobal, {}); assert.deepEqual(foreignSelf, {});
  assert.equal(targets.length, 2); assert.notEqual(targets[0].module, targets[1].module);
});


test('root, left branches and floating nodes keep top-left through resize limits and shrink', () => {
  const root = { id: 'root', children: [
    { id: 'left', side: -1, children: [] },
    { id: 'floating', side: 1, floating: true, layoutOffset: { x: 650, y: -300 }, asset: { kind: 'image' }, children: [] }
  ] };
  const before = ctx.computeMindmapLayout(root, ['#333333']);
  for (const size of [{ width: 9000, height: 9000 }, { width: 5, height: 5 }, { width: undefined, height: undefined }]) {
    ctx.resizeMindmapNodes(root, before.order.map(n => [n, size]), ['#333333']);
    const after = ctx.computeMindmapLayout(root, ['#333333']);
    for (const n of before.order) {
      const a = before.positions.get(n), b = after.positions.get(n);
      assert.equal(b.x - b.width / 2, a.x - a.width / 2);
      assert.equal(b.y - b.height / 2, a.y - a.height / 2);
    }
  }
});

test('resize handle follows pointer at different zoom levels and Escape restores position and size', () => {
  for (const zoom of [0.5, 1, 1.8]) {
    const data = { id: 'root', children: [] }, palette = ['#333333'];
    const handlers = new Map(), frames = new Map(); let seq = 0, saves = 0;
    const win = { addEventListener: (k, fn) => handlers.set(k, fn), removeEventListener: k => handlers.delete(k),
      requestAnimationFrame: fn => { frames.set(++seq, fn); return seq; }, cancelAnimationFrame: id => frames.delete(id) };
    const scope = { data, palette, zoom, doc: { defaultView: win }, disposed: false, changingMap: false,
      cancelNodeResize: null, finishEdit() {}, cancelDrag() {}, selectNode() {}, redraw() {},
      save() { saves++; }, viewport: { setPointerCapture() {}, releasePointerCapture() {} },
      mindmapNodeWidth: ctx.mindmapNodeWidth, mindmapNodeHeight: ctx.mindmapNodeHeight, resizeMindmapNodes: ctx.resizeMindmapNodes };
    const a = source.indexOf('        const startNodeResize =');
    const b = source.indexOf('        const updateSelectionVisuals =', a);
    const start = vm.runInNewContext('(() => {' + source.slice(a,b) + ';return startNodeResize;})()', scope);
    const e = (x, y) => ({ button: 0, pointerId: 1, clientX: x, clientY: y, preventDefault() {}, stopPropagation() {} });
    const initial = ctx.computeMindmapLayout(data, palette).positions.get(data);
    start(data, e(100, 100)); handlers.get('pointermove')(e(100 + 80 * zoom, 100 + 60 * zoom));
    for (const [id, fn] of frames) { frames.delete(id); fn(); }
    const after = ctx.computeMindmapLayout(data, palette).positions.get(data);
    assert.equal(after.width, initial.width + 80); assert.equal(after.height, initial.height + 60);
    assert.equal(after.x - after.width / 2, initial.x - initial.width / 2);
    assert.equal(after.y - after.height / 2, initial.y - initial.height / 2);
    handlers.get('keydown')({ key: 'Escape', preventDefault() {}, stopImmediatePropagation() {} });
    const reset = ctx.computeMindmapLayout(data, palette).positions.get(data);
    assert.deepEqual(plain(reset), plain(initial)); assert.equal(saves, 0); assert.equal(handlers.size, 0);
    start(data, e(100,100)); handlers.get('pointermove')(e(100 + 40 * zoom, 100 + 20 * zoom));
    handlers.get('pointerup')(e(100 + 40 * zoom, 100 + 20 * zoom));
    assert.equal(data.style.width, initial.width + 40); assert.equal(data.style.height, initial.height + 20);
    assert.equal(saves, 1); assert.equal(frames.size, 0);
  }
});


test('chat-escaped delimiters render the reported Chinese paragraph and preserve standard TeX', () => {
  const render = ctx.createMindmapRichRenderer(require('../chrome/content/vendor/markdown-it/markdown-it.min.js'), require('../chrome/content/vendor/katex/katex.min.js'));
  const text = String.raw`SuGaR 在优化后的高斯密度场中选取水平集\\(d(p)=\lambda\\)，借助训练视角深度图沿视线在 \\([-3\\sigma_g(v),3\\sigma_g(v)]\\) 内采样，通过密度穿越检测和线性插值找到水平集点，用归一化密度梯度作为法向，最后做 Poisson 重建得到三角网格；GS-Verse 则把这个网格作为几何代理，将高斯直接锚定到三角面上，从而支持 VR 物理交互。`;
  const html = render(text);
  assert.equal((html.match(/class="katex"/g) || []).length, 2);
  assert.doesNotMatch(html, /katex-error/);
  assert.match(html, /λ/); assert.match(html, /σ/);
  const standard = String.raw`\[\begin{aligned}a&=b\\c&=d\end{aligned}\]`;
  const escaped = standard.replace(/\\/g, '\\\\');
  assert.equal(render(escaped), render(standard));
  assert.doesNotMatch(render('`'+text+'`'), /class="katex/);
  assert.doesNotMatch(render('```tex\n'+text+'\n```'), /class="katex/);
  assert.doesNotMatch(render(String.raw`unclosed \\(x`), /class="katex/);
});


test('editing node properties rerenders formulas on the visible label without rebuilding or losing input focus', () => {
  const render = ctx.createMindmapRichRenderer(require('../chrome/content/vendor/markdown-it/markdown-it.min.js'), require('../chrome/content/vendor/katex/katex.min.js'));
  const old = ctx.getMindmapRichRenderer;
  ctx.getMindmapRichRenderer = () => render;
  try {
    let handler, saves = 0;
    const label = { innerHTML: '', title: '', classList: { add() {} } };
    Object.defineProperty(label, 'textContent', { set() { throw new Error('must render instead of overwriting markup'); } });
    const selected = { text: '' }, topicText = { value: '', addEventListener: (_,fn) => { handler = fn; } };
    const scope = { selected, topicText, nodeElements: new Map([[selected, { querySelector: () => label }]]),
      renderMindmapLabel: ctx.renderMindmapLabel, save: () => saves++ };
    const a = source.indexOf("        topicText.addEventListener('input',");
    const b = source.indexOf("        topicText.addEventListener('keydown',",a);
    vm.runInNewContext(source.slice(a,b),scope);
    for (const text of [String.raw`\\(d(p)=\lambda\\)`, String.raw`\(d(p)=\lambda\)`, String.raw`$d(p)=\lambda$`, String.raw`$$d(p)=\lambda$$`]) {
      topicText.value = text; handler();
      assert.equal(selected.text,text); assert.equal(topicText.value,text);
      assert.match(label.innerHTML,/class="katex/); assert.match(label.innerHTML,/λ/);
      assert.doesNotMatch(label.innerHTML,/katex-error/);
    }
    assert.equal(saves,4);
  } finally { ctx.getMindmapRichRenderer = old; }
});


test('multiline Markdown emits closed XHTML tags for Zotero chrome documents', () => {
  const render = ctx.createMindmapRichRenderer(require('../chrome/content/vendor/markdown-it/markdown-it.min.js'), require('../chrome/content/vendor/katex/katex.min.js'));
  const html = render(String.raw`水平集
\(d(p)=\lambda\)

---

**说明**
\[
\Sigma_V=R_V S_V S_V^T R_V^T
\]`);
  assert.match(html, /<br \/>/); assert.match(html, /<hr \/>/);
  assert.doesNotMatch(html, /<(?:br|hr)>/);
  assert.equal((html.match(/class="katex"/g)||[]).length,2);
  assert.doesNotMatch(html,/katex-error/);
});


test('built-in templates expose usable paper and project structures and clone with fresh IDs', () => {
  const templates = ctx.getBuiltinMindmapTemplates();
  assert.equal([...templates].map(item => item.name).join('|'), '文献阅读|实验研究|项目方案|空白导图');
  for (const entry of templates) {
    assert.equal(entry.tree.id, 'root'); assert.ok(Array.isArray(entry.tree.children));
    const copy = ctx.cloneMindmapTemplateTree(entry.tree);
    assert.equal(copy.id, 'root');
    const sourceIDs = new Set(); const copyIDs = new Set();
    const walk = (node, ids) => { assert.ok(!ids.has(node.id)); ids.add(node.id); node.children.forEach(child => walk(child, ids)); };
    walk(entry.tree, sourceIDs); walk(copy, copyIDs);
    assert.equal(copyIDs.size, sourceIDs.size);
    if (sourceIDs.size > 1) assert.notEqual([...sourceIDs].sort().join('|'), [...copyIDs].sort().join('|'));
    assert.ok(copy.children.every(child => child.layoutOffset.x === 0 && child.layoutOffset.y === 0));
  }
});

test('custom templates are persisted independently and capped to safe fields', () => {
  const store = new Map();
  const custom = vm.createContext({ Services: {}, IOUtils: {}, PathUtils: {}, Zotero: { Prefs: { get: key => store.get(key) || '', set: (key, value) => store.set(key, value) } } });
  vm.runInContext(source, custom);
  const tree = custom.mindmapTemplateNode('root', '我的研究', [custom.mindmapTemplateNode('child', '方法')]);
  const id = custom.saveMindmapCustomTemplate('  自定义模板  ', '  可复用结构  ', tree, '论文阅读');
  const list = custom.readMindmapCustomTemplates();
  assert.equal(list.length, 1); assert.equal(list[0].id, id); assert.equal(list[0].name, '自定义模板'); assert.equal(list[0].group, '论文阅读'); assert.equal(list[0].description, '可复用结构');
  tree.children[0].text = 'changed'; assert.equal(list[0].tree.children[0].text, '方法');
  assert.equal(custom.getMindmapTemplates().filter(item => !item.builtin).length, 1);
});
test('PDF annotation drops follow live preferences and keep their PDF target', () => {
  let mode;
  const parse = vm.runInNewContext(source.slice(source.indexOf('const getTransferValues ='), source.indexOf('const readClipboardFile =')) + '\nparseDropReference', {
    Zotero: {
      Prefs: { get: key => key === 'mindmapNext.annotationOrder' ? mode : undefined },
      Items: { get: id => id === 42 ? { id, key: 'PDF' } : null }
    }
  });
  function drop(text, comment) {
    const annotation = { attachmentItemID: 42, key: 'ANN', position: { pageIndex: 2 }, text, comment };
    const node = parse({ dataTransfer: clipboard({ 'zotero/annotation': JSON.stringify([annotation]) }) });
    assert.equal(node.ref, 'zotero://open-pdf/library/items/PDF?annotation=ANN&page=3');
    return node.text;
  }
  assert.equal(drop('原文', '批注'), '原文 — 批注');
  mode = 'comment-first';
  assert.equal(drop('原文', '批注'), '批注 — 原文');
  mode = 'comment-only';
  assert.equal(drop('原文', '批注'), '批注');
  assert.equal(drop('原文', '  '), '原文');
  mode = 'quote-first';
  assert.equal(drop('', '批注'), '批注');
});
