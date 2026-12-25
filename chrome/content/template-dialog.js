(() => {
  const init = () => {
    const args = window.arguments?.[0] || {};
    const byID = id => document.getElementById(id);
    const savePanel = byID('save-panel');
    const applyPanel = byID('apply-panel');
    const templates = Array.isArray(args.templates) ? args.templates : [];
    const groups = [...new Set(templates.map(item => String(item.group || '').trim()).filter(Boolean))];
    if (args.mode === 'save') {
      document.title = '保存为模板';
      byID('title').textContent = '保存为模板';
      byID('intro').textContent = '保存当前导图结构，之后可以在其他导图中重复使用。';
      savePanel.hidden = false;
      byID('name').value = `${String(args.title || '我的导图').trim()} 模板`;
      const groupsList = byID('groups');
      for (const value of groups) { const option = document.createElement('option'); option.value = value; groupsList.appendChild(option); }
      byID('save').addEventListener('click', () => {
        const name = byID('name').value.trim();
        if (!name) { byID('status').textContent = '请填写模板名称。'; byID('name').focus(); return; }
        args.onSave?.({ name, group: byID('group').value.trim() || '未分组', description: byID('description').value.trim() });
        window.close();
      });
      byID('cancel-save').addEventListener('click', () => window.close());
      byID('name').focus(); byID('name').select();
    } else {
      document.title = '应用自定义模板';
      byID('title').textContent = '应用自定义模板';
      byID('intro').textContent = '选择预设或自定义模板，并决定放置方式。替换导图后可以撤回。';
      applyPanel.hidden = false;
      const entries = templates.filter(item => item && item.id && item.name);
      const select = byID('template');
      const grouped = new Map();
      for (const item of entries) {
        const group = item.builtin ? '预设模板' : (String(item.group || '未分组').trim() || '未分组');
        if (!grouped.has(group)) { const optgroup = document.createElement('optgroup'); optgroup.label = group; grouped.set(group, optgroup); select.appendChild(optgroup); }
        const option = document.createElement('option'); option.value = item.id; option.textContent = item.name; grouped.get(group).appendChild(option);
      }
      byID('empty').hidden = entries.length > 0;
      byID('template-label').hidden = !entries.length;
      byID('mode').hidden = !entries.length;
      byID('apply').disabled = !entries.length;
      byID('apply').addEventListener('click', () => {
        const item = entries.find(candidate => candidate.id === select.value);
        if (!item) return;
        args.onApply?.({ id: item.id, mode: byID('mode').value });
        window.close();
      });
      byID('cancel-apply').addEventListener('click', () => window.close());
      if (entries.length) select.focus();
    }
    document.addEventListener('keydown', event => { if (event.key === 'Escape') window.close(); });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
