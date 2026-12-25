(function () {
  let scope = 'item';
  function storageKey() { return 'zotero-mindmap-next:data:' + scope; }
  function loadData() { return JSON.parse(localStorage.getItem(storageKey()) || '{"id":"root","text":"New mindmap","kind":"text","ref":"","children":[]}'); }
  let data = loadData();
  let selected = data;
  const tree = document.getElementById('tree');

  function renderNode(node, parent) {
    const row = document.createElement('div'); row.className = 'node' + (node === data ? ' root-node' : '');
    const input = document.createElement('input'); input.value = node.text;
    const kind = document.createElement('select');
    [['text','文本'],['paper','论文'],['note','笔记'],['mindmap','导图']].forEach(([value,label]) => { const option=document.createElement('option'); option.value=value; option.textContent=label; kind.appendChild(option); });
    kind.value = node.kind || 'text';
    const ref = document.createElement('input'); ref.className = 'ref'; ref.placeholder = '引用目标'; ref.value = node.ref || '';
    input.addEventListener('focus', () => { selected = node; });
    input.addEventListener('input', () => { node.text = input.value; persist(); });
    kind.addEventListener('change', () => { node.kind = kind.value; persist(); });
    ref.addEventListener('input', () => { node.ref = ref.value; persist(); });
    row.addEventListener('dragover', event => { event.preventDefault(); row.classList.add('drop-target'); });
    row.addEventListener('dragleave', () => row.classList.remove('drop-target'));
    row.addEventListener('drop', event => {
      event.preventDefault(); row.classList.remove('drop-target');
      const text = event.dataTransfer.getData('text/plain') || event.dataTransfer.getData('text/uri-list') || '';
      const uri = event.dataTransfer.getData('text/uri-list') || '';
      node.kind = uri.includes('zotero') ? 'paper' : (node.kind === 'text' ? 'paper' : node.kind);
      node.ref = text.trim() || uri.trim();
      if (!node.text || node.text === 'New node') node.text = node.ref;
      persist(); redraw();
    });
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); addChild(node); }
      if (e.key === 'Tab') { e.preventDefault(); addChild(node); }
      if (e.key === 'Delete' && node !== data) removeNode(node);
    });
    row.append(input, kind, ref); parent.appendChild(row);
    if (node.children.length) { const children = document.createElement('div'); children.className = 'children'; node.children.forEach(child => renderNode(child, children)); parent.appendChild(children); }
  }
  function redraw() { tree.replaceChildren(); renderNode(data, tree); }
  function addChild(node) { const child = { id: crypto.randomUUID(), text: 'New node', kind: 'text', ref: '', children: [] }; node.children.push(child); selected = child; persist(); redraw(); [...tree.querySelectorAll('input')].at(-1)?.focus(); }
  function removeNode(node) { function walk(parent) { const i = parent.children.indexOf(node); if (i >= 0) return parent.children.splice(i, 1); return parent.children.some(walk); } walk(data); selected = data; persist(); redraw(); }
  function persist() { localStorage.setItem(storageKey(), JSON.stringify(data)); }
  document.getElementById('add').addEventListener('click', () => addChild(selected));
  document.getElementById('save').addEventListener('click', persist);
  document.getElementById('scope').addEventListener('change', e => {
    persist();
    scope = e.target.value;
    data = loadData();
    selected = data;
    redraw();
  });
  redraw();
})();
