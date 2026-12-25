var MindmapNextPreferences = {
  init(root) {
    if (!root || root.dataset.initialized) return;
    root.dataset.initialized = 'true';
    const order = root.querySelector('#mindmap-annotation-order');
    const orderPref = 'mindmapNext.annotationOrder';
    order.value = Zotero.Prefs.get(orderPref) || 'quote-first';
    if (!order.value) order.value = 'quote-first';
    order.addEventListener('change', () => Zotero.Prefs.set(orderPref, order.value));
    const endpoint = root.querySelector('#mindmap-ai-endpoint');
    const model = root.querySelector('#mindmap-ai-model');
    const key = root.querySelector('#mindmap-ai-key');
    const status = root.querySelector('#mindmap-ai-settings-status');
    const bridge = () => {
      const settings = Zotero.__mindmapNextRuntimeState?.aiSettings;
      if (!settings) throw new Error('插件尚未启用，请启用思维导图插件后重新打开设置。');
      return settings;
    };
    const load = () => {
      const settings = bridge().read();
      endpoint.value = settings.endpoint;
      model.value = settings.model;
      key.value = settings.key;
    };
    try { load(); } catch (error) { status.textContent = error.message; }
    endpoint.addEventListener('input', () => {
      key.value = '';
      try { key.value = bridge().getKey(endpoint.value); } catch (_) {}
      status.textContent = '配置尚未保存。';
    });
    for (const field of [model, key]) {
      field.addEventListener('input', () => { status.textContent = '配置尚未保存。'; });
    }
    root.querySelector('#mindmap-ai-save').addEventListener('click', () => {
      try {
        bridge().save({ endpoint: endpoint.value, model: model.value, key: key.value });
        load();
        status.textContent = '已保存。返回导图即可生成，无需重启或重新打开导图。';
      } catch (error) { status.textContent = `未保存：${error.message}`; }
    });
    root.querySelector('#mindmap-ai-forget').addEventListener('click', () => {
      key.value = '';
      try {
        bridge().forgetKey(endpoint.value);
        status.textContent = '已清除该接口的会话密钥。';
      } catch (error) { status.textContent = error.message; }
    });
    root.ownerDocument.defaultView.addEventListener('unload', () => { key.value = ''; }, { once: true });
    const bridgeStatus = root.querySelector('#mindmap-bridge-status');
    const localBridge = () => Zotero.__mindmapNextRuntimeState?.localBridge;
    const showBridge = (message = '') => {
      const b = localBridge();
      if (!b) { bridgeStatus.textContent = '插件尚未启用。'; return; }
      const info = b.info();
      bridgeStatus.textContent = message || (info.enabled
        ? `已启用。连接文件：${info.connectionFile}`
        : '当前未启用。');
    };
    showBridge();
    const enable = root.querySelector('#mindmap-bridge-enable');
    const disable = root.querySelector('#mindmap-bridge-disable');
    const rotate = root.querySelector('#mindmap-bridge-rotate');
    const setBusy = value => { enable.disabled = disable.disabled = rotate.disabled = value; };
    enable.addEventListener('click', async () => {
      setBusy(true);
      try {
        const b = localBridge();
        if (!b) throw new Error('插件尚未启用，请重启 Zotero 后重试。');
        await b.start();
        Zotero.Prefs.set('mindmapNext.localBridge.enabled', true);
        showBridge();
      } catch (error) { bridgeStatus.textContent = `启用失败：${error.message}`; }
      finally { setBusy(false); }
    });
    disable.addEventListener('click', async () => {
      setBusy(true);
      try {
        const b = localBridge();
        if (b) await b.stop();
        Zotero.Prefs.set('mindmapNext.localBridge.enabled', false);
        showBridge('已关闭本地 AI 连接。');
      } catch (error) { bridgeStatus.textContent = `关闭失败：${error.message}`; }
      finally { setBusy(false); }
    });
    rotate.addEventListener('click', async () => {
      setBusy(true);
      try {
        const b = localBridge();
        if (!b) throw new Error('插件尚未启用。');
        await b.stop(); await b.start();
        Zotero.Prefs.set('mindmapNext.localBridge.enabled', true);
        showBridge();
      } catch (error) { bridgeStatus.textContent = `更新连接失败：${error.message}`; }
      finally { setBusy(false); }
    });
  }
};
