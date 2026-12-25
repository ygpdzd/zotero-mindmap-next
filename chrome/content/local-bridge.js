/* Local tool access. This script is loaded by bootstrap, never by a web page. */
var MindmapNextLocalBridge = class {
  constructor(deps) {
    Object.assign(this, deps);
    this.path = '/mindmap-next/v1';
    this.enabled = false;
    this.locks = new Set();
    this.connectionPath = this.PathUtils.join(this.Zotero.Profile.dir, 'mindmap-next-connection.json');
    this.backupDir = this.PathUtils.join(this.Zotero.Profile.dir, 'mindmap-next-backups');
  }

  error(code, message) { return Object.assign(new Error(message), { code }); }
  revision(source) { return this.Zotero.Utilities.Internal.md5(source); }
  views(note) { return [...this.getViews()].filter(view => view.note()?.id === note.id); }
  info() { return { enabled: this.enabled, connectionFile: this.connectionPath, url: this.enabled ? `http://127.0.0.1:${this.Zotero.Server.port}${this.path}` : null }; }

  async start() {
    if (this.enabled) return this.info();
    if (!this.Zotero.Server?.Endpoints) throw this.error(503, '当前 Zotero 没有本地服务接口。');
    await this.Zotero.Server.init();
    const port = this.Zotero.Server.port;
    if (!Number.isInteger(port) || port <= 0) throw this.error(503, 'Zotero 本地服务未启动。');
    if (this.Zotero.Server.Endpoints[this.path]) throw this.error(409, '本地导图入口已被占用。');
    this.token = this.Services.uuid.generateUUID().toString() + this.Services.uuid.generateUUID().toString();
    const owner = this;
    this.endpoint = function() {};
    this.endpoint.prototype = {
      supportedMethods: ['POST'], supportedDataTypes: ['application/json'], allowRequestsFromUnsafeWebContent: false,
      init: function(request) { return owner.handle(request); }
    };
    this.Zotero.Server.Endpoints[this.path] = this.endpoint;
    try {
      await this.IOUtils.writeUTF8(this.connectionPath, JSON.stringify({
        protocol: 1, url: `http://127.0.0.1:${port}${this.path}`, token: this.token
      }), { tmpPath: this.connectionPath + '.tmp' });
      if (this.IOUtils.setPermissions) await this.IOUtils.setPermissions(this.connectionPath, 0o600);
      this.enabled = true;
    } catch (error) { await this.stop(); throw error; }
    return this.info();
  }

  async stop() {
    this.enabled = false;
    this.token = '';
    if (this.Zotero.Server?.Endpoints[this.path] === this.endpoint) delete this.Zotero.Server.Endpoints[this.path];
    await this.IOUtils.remove(this.connectionPath, { ignoreAbsent: true });
    return this.info();
  }

  async handle(request) {
    try {
      const headers = Object.fromEntries(Object.entries(request.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
      if (!this.enabled) throw this.error(503, '请在设置 → 思维导图中启用外部 AI 直写。');
      if (request.method !== 'POST' || 'origin' in headers || 'sec-fetch-site' in headers
        || !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(headers.host || '')
        || headers.authorization !== `Bearer ${this.token}`) throw this.error(403, '本地连接未授权。');
      const data = request.data;
      if (!data || typeof data !== 'object' || Array.isArray(data) || JSON.stringify(data).length > 5_000_000) {
        throw this.error(400, '请求必须是小于 5 MB 的 JSON 对象。');
      }
      let result;
      switch (data.action) {
        case 'status': result = { protocol: 1, enabled: true, pluginVersion: '0.1.109' }; break;
        case 'current': {
          const seen = new Set();
          result = { maps: [...this.getViews()].map(view => view.note()).filter(note => note?.id && !seen.has(note.id) && seen.add(note.id)).map(note => this.metadata(note)) };
          break;
        }
        case 'list': result = await this.list(data); break;
        case 'papers': result = await this.papers(data); break;
        case 'paper': result = await this.paper(data); break;
        case 'create': result = await this.create(data); break;
        case 'read': result = await this.read(data); break;
        case 'write': result = await this.write(data, false); break;
        case 'undo': result = await this.write(data, true); break;
        default: throw this.error(400, '未知操作。');
      }
      return [200, 'application/json', JSON.stringify({ ok: true, ...result })];
    } catch (error) {
      return [Number.isInteger(error.code) ? error.code : 500, 'application/json', JSON.stringify({ ok: false, error: error.message || String(error) })];
    }
  }

  metadata(note) {
    return { itemID: note.id, libraryID: note.libraryID, key: note.key,
      title: note.getNoteTitle?.() || '思维导图', parentItemID: note.parentItemID || note.parentID || null,
      editable: !!this.Zotero.Libraries.get(note.libraryID)?.editable };
  }

  plainText(source, limit = 100000) {
    let value = String(source || '')
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
      .replace(/<br\s*\/?>(?=.)/gi, '\n')
      .replace(/<\/(?:p|div|li|h[1-6]|blockquote|tr|td)>/gi, '\n')
      .replace(/<[^>]+>/g, '');
    value = value.replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'");
    return value.replace(/[\t ]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, limit);
  }

  async getTopLevelItem(itemID) {
    if (!Number.isSafeInteger(itemID) || itemID < 1) throw this.error(400, '必须指定准确的论文 itemID。');
    let item = await this.Zotero.Items.getAsync(itemID);
    if (!item || item.deleted) throw this.error(404, '论文不存在或已删除。');
    if (item.isNote?.() || item.isAttachment?.()) item = item.topLevelItem || await this.Zotero.Items.getAsync(item.parentItemID || item.parentID);
    if (!item || item.deleted || item.isNote?.() || item.isAttachment?.()) throw this.error(400, '目标必须是论文或其他顶层文献条目。');
    return item;
  }

  paperSummary(item) {
    return { itemID: item.id, libraryID: item.libraryID, key: item.key,
      title: String(item.getField?.('title') || '未命名论文'),
      creators: (item.getCreators?.() || []).map(creator => [creator.firstName, creator.lastName].filter(Boolean).join(' ') || creator.name || '').filter(Boolean),
      date: String(item.getField?.('date') || ''), DOI: String(item.getField?.('DOI') || ''),
      publicationTitle: String(item.getField?.('publicationTitle') || '') };
  }

  async papers(data) {
    const query = String(data.query || '').trim();
    if (!query) throw this.error(400, '搜索论文时必须提供标题关键词。');
    if (data.libraryID !== undefined && (!Number.isSafeInteger(data.libraryID) || !this.Zotero.Libraries.get(data.libraryID))) throw this.error(400, '文库不存在。');
    const search = new this.Zotero.Search();
    search.libraryID = Number.isSafeInteger(data.libraryID) ? data.libraryID : this.Zotero.Libraries.userLibraryID;
    search.addCondition('title', 'contains', query);
    const ids = await search.search();
    const offset = Number.isSafeInteger(data.offset) && data.offset >= 0 ? data.offset : 0;
    const matches = [];
    let index = offset;
    for (; index < Math.min(ids.length, offset + 100) && matches.length < 20; index += 10) {
      const items = await this.Zotero.Items.getAsync(ids.slice(index, Math.min(index + 10, offset + 100)));
      await this.Zotero.Items.loadDataTypes(items, ['itemData', 'creators']);
      for (const item of items) if (item?.isRegularItem?.() && !item.deleted) matches.push(this.paperSummary(item));
    }
    return { papers: matches, nextOffset: index < ids.length ? index : null, libraryID: search.libraryID };
  }

  async paper(data) {
    const item = await this.getTopLevelItem(data.itemID);
    await this.Zotero.Items.loadDataTypes([item], ['itemData', 'childItems']);
    const summary = this.paperSummary(item);
    const title = summary.title;
    const creators = item.getCreators?.() || [];
    const noteIDs = item.getNotes?.() || [];
    const notes = [];
    let noteTextRemaining = 100000;
    for (let index = 0; index < noteIDs.length; index += 8) {
      const batch = await this.Zotero.Items.getAsync(noteIDs.slice(index, index + 8));
      await this.Zotero.Items.loadDataTypes(batch, ['note']);
      for (const note of batch) {
        if (!note || note.deleted) continue;
        const source = this.readNote(note);
        if (this.parseNote(source)) continue;
        if (noteTextRemaining <= 0) break;
        const fullText = this.plainText(source, noteTextRemaining + 1);
        const text = fullText.slice(0, noteTextRemaining);
        if (text) notes.push({ itemID: note.id, title: note.getNoteTitle?.() || '笔记', text });
        noteTextRemaining -= text.length;
      }
      if (noteTextRemaining <= 0) break;
    }
    const pdfAttachments = [];
    let pdfTextRemaining = 250000;
    const attachmentIDs = item.getAttachments?.() || [];
    for (let index = 0; index < attachmentIDs.length && pdfAttachments.length < 10; index += 8) {
      const batch = await this.Zotero.Items.getAsync(attachmentIDs.slice(index, index + 8));
      for (const attachment of batch) {
        if (!attachment || attachment.deleted || attachment.attachmentContentType !== 'application/pdf') continue;
        const entry = { itemID: attachment.id, title: attachment.getField?.('title') || title, fullText: '', truncated: false };
        try {
          const cacheFile = this.Zotero.Fulltext?.getItemCacheFile?.(attachment);
          const cachePath = cacheFile?.path;
          if (cachePath && pdfTextRemaining > 0 && await this.IOUtils.exists(cachePath)) {
            const byteLimit = Math.min(pdfTextRemaining, 250000);
            let bytes;
            if (this.IOUtils.read) bytes = await this.IOUtils.read(cachePath, { offset: 0, maxBytes: byteLimit });
            else bytes = new TextEncoder().encode((await this.IOUtils.readUTF8(cachePath)).slice(0, byteLimit));
            entry.fullText = new TextDecoder('utf-8').decode(bytes).slice(0, pdfTextRemaining);
            entry.truncated = bytes.length >= byteLimit;
            entry.fullTextAvailable = true;
            entry.fullTextSource = 'zotero-index';
            pdfTextRemaining -= entry.fullText.length;
          } else {
            entry.fullTextAvailable = false;
            entry.fullTextSource = 'not-indexed';
          }
        } catch (_) {
          entry.fullTextAvailable = false;
          entry.fullTextSource = 'unavailable';
        }
        if (!entry.fullTextAvailable) {
          try { entry.filePath = await attachment.getFilePathAsync() || null; }
          catch (_) { entry.filePath = null; }
        }
        pdfAttachments.push(entry);
      }
    }
    return { paper: { ...summary,
      abstract: String(item.getField?.('abstractNote') || ''),
      url: String(item.getField?.('url') || ''), creators,
      editable: !!this.Zotero.Libraries.get(item.libraryID)?.editable }, notes, pdfAttachments };
  }

  async create(data) {
    const parent = await this.getTopLevelItem(data.parentItemID);
    if (!this.Zotero.Libraries.get(parent.libraryID)?.editable) throw this.error(403, '该文库只读。');
    let tree = this.validate(this.prepareNewTree(data.tree, true));
    const title = String(data.title || `导图 - ${parent.getField?.('title') || '论文'}`).trim().slice(0, 200) || '论文导图';
    const groupID = this.Zotero.Groups?.getGroupIDFromLibraryID?.(parent.libraryID);
    const itemPath = groupID ? `groups/${groupID}/items/${parent.key}` : `library/items/${parent.key}`;
    tree.ref = `zotero://select/${itemPath}`;
    tree.refTitle = String(parent.getField?.('title') || '论文');
    tree.kind = 'paper';
    const note = new this.Zotero.Item('note');
    note.libraryID = parent.libraryID;
    note.parentKey = parent.key;
    note.setNote(this.makeNote(tree, title));
    await note.saveTx({ notifierData: { autoSyncDelay: this.Zotero.Notes.AUTO_SYNC_DELAY } });
    return { ...this.snapshot(note), parentItemID: parent.id, created: true, saved: true, warnings: [] };
  }

  async getNote(data) {
    if (!Number.isSafeInteger(data.itemID) || data.itemID < 1) throw this.error(400, '必须指定准确的 itemID。');
    const note = await this.Zotero.Items.getAsync(data.itemID);
    if (!note?.isNote?.() || note.deleted) throw this.error(404, '导图笔记不存在或已删除。');
    if ((data.key !== undefined && note.key !== data.key) || (data.libraryID !== undefined && note.libraryID !== data.libraryID)) {
      throw this.error(409, '导图身份不一致，请重新读取目标。');
    }
    await this.Zotero.Items.loadDataTypes([note], ['note']);
    if (!this.parseNote(this.readNote(note))) throw this.error(400, '目标不是可读取的思维导图；不会修改普通笔记。');
    return note;
  }

  async list(data) {
    if (data.libraryID !== undefined && (!Number.isSafeInteger(data.libraryID) || !this.Zotero.Libraries.get(data.libraryID))) throw this.error(400, '文库不存在。');
    const search = new this.Zotero.Search();
    search.libraryID = Number.isSafeInteger(data.libraryID) ? data.libraryID : this.Zotero.Libraries.userLibraryID;
    search.addCondition('itemType', 'is', 'note');
    const ids = await search.search();
    const offset = Number.isSafeInteger(data.offset) && data.offset >= 0 ? data.offset : 0;
    const maps = [];
    let index = offset;
    // Inspect only one bounded page of notes per request, yielding between batches.
    for (; index < Math.min(ids.length, offset + 100); index += 10) {
      const notes = await this.Zotero.Items.getAsync(ids.slice(index, Math.min(index + 10, offset + 100)));
      await this.Zotero.Items.loadDataTypes(notes, ['note']);
      for (const note of notes) {
        if (!note.deleted && this.parseNote(this.readNote(note))
          && (!data.query || (note.getNoteTitle?.() || '').toLowerCase().includes(String(data.query).toLowerCase()))) maps.push(this.metadata(note));
      }
    }
    return { maps, nextOffset: index < ids.length ? index : null, libraryID: search.libraryID };
  }

  snapshot(note) {
    const source = this.readNote(note);
    return { ...this.metadata(note), revision: this.revision(source), tree: this.parseNote(source) };
  }

  async read(data) {
    const note = await this.getNote(data);
    if (this.locks.has(note.id) || this.isPending(note) || this.views(note).some(view => view.busy())) {
      throw this.error(409, '导图正在编辑或保存，请结束编辑后重试。');
    }
    return this.snapshot(note);
  }

  validate(tree) {
    const ids = new Set();
    let count = 0;
    const visit = (node, depth) => {
      if (depth > 50 || ++count > 2000) throw this.error(400, '最多 2000 个节点、50 层。');
      if (!node || typeof node !== 'object' || Array.isArray(node)
        || typeof node.id !== 'string' || !node.id || node.id.length > 128 || ids.has(node.id)
        || (depth === 0 && node.id !== 'root') || typeof node.text !== 'string' || node.text.length > 10000
        || !Array.isArray(node.children)) throw this.error(400, '节点结构或 ID 无效；根节点 ID 必须为 root，ID 不可重复。');
      ids.add(node.id);
      if (node.kind !== undefined && !['text', 'paper', 'note', 'mindmap'].includes(node.kind)) throw this.error(400, '节点类型无效。');
      if (node.ref !== undefined && (typeof node.ref !== 'string' || node.ref.length > 4000
        || (node.ref && !/^(?:zotero:|https?:\/\/|mailto:|doi:)/i.test(node.ref)))) throw this.error(400, '节点链接无效。');
      if (node.refTitle !== undefined && (typeof node.refTitle !== 'string' || node.refTitle.length > 1000)) throw this.error(400, '引用标题无效。');
      if (node.style !== undefined) {
        const s = node.style;
        if (!s || typeof s !== 'object' || Array.isArray(s)) throw this.error(400, '节点样式无效。');
        for (const key of ['fill', 'border', 'text']) if (s[key] !== undefined && (typeof s[key] !== 'string' || (s[key] && !/^#[0-9a-f]{6}$/i.test(s[key])))) throw this.error(400, '节点颜色无效。');
        if (s.shape !== undefined && !['rounded', 'rectangle', 'pill'].includes(s.shape)) throw this.error(400, '节点形状无效。');
        if (s.fontSize !== undefined && (!Number.isFinite(s.fontSize) || s.fontSize < 10 || s.fontSize > 28)) throw this.error(400, '字体大小需要在 10–28 之间。');
        for (const key of ['width', 'height']) if (s[key] !== undefined && (!Number.isFinite(s[key]) || s[key] < (key === 'width' ? 120 : 60) || s[key] > 1000)) throw this.error(400, '节点宽度需在 120–1000，高度需在 60–1000 之间。');
          if (s.bold !== undefined && typeof s.bold !== 'boolean') throw this.error(400, '粗体必须是布尔值。');
      }
      if (node.layoutOffset !== undefined && (!node.layoutOffset || !Number.isFinite(node.layoutOffset.x) || !Number.isFinite(node.layoutOffset.y)
        || Math.abs(node.layoutOffset.x) > 100000 || Math.abs(node.layoutOffset.y) > 100000)) throw this.error(400, '节点位置无效。');
      if (node.side !== undefined && node.side !== -1 && node.side !== 1) throw this.error(400, '节点方向无效。');
      if (node.branchColorIndex !== undefined && (!Number.isInteger(node.branchColorIndex) || node.branchColorIndex < 0 || node.branchColorIndex >= 1000)) throw this.error(400, '分支颜色序号无效。');
      for (const child of node.children) visit(child, depth + 1);
    };
    visit(tree, 0);
    // Preserve all valid fields verbatim, including extension fields and IDs.
    return JSON.parse(JSON.stringify(tree));
  }

  prepareNewTree(node, root = false) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) throw this.error(400, '每个节点必须是对象。');
    const copy = { ...node };
    copy.id = root ? 'root' : (typeof copy.id === 'string' && copy.id ? copy.id : this.Services.uuid.generateUUID().toString().replace(/[{}]/g, ''));
    copy.kind = copy.kind || 'text';
    copy.ref = typeof copy.ref === 'string' ? copy.ref : '';
    copy.children = Array.isArray(copy.children) ? copy.children.map(child => this.prepareNewTree(child)) : [];
    return copy;
  }

  async write(data, undo) {
    if (!this.enabled) throw this.error(503, '本地 AI 连接已关闭。');
    const token = this.token;
    if (typeof data.key !== 'string' || !Number.isSafeInteger(data.libraryID) || typeof data.revision !== 'string') {
      throw this.error(400, '写入需要 read 返回的 key、libraryID 和 revision。');
    }
    const note = await this.getNote(data);
    if (!this.Zotero.Libraries.get(note.libraryID)?.editable) throw this.error(403, '该文库只读。');
    if (this.locks.has(note.id) || this.isPending(note) || this.views(note).some(view => view.busy())) throw this.error(409, '导图正在编辑或保存，请稍后重读。');
    const before = this.readNote(note);
    if (this.revision(before) !== data.revision) throw this.error(409, '导图已改变，请重新读取后合并；不能覆盖新修改。');
    const lockedViews = this.views(note);
    this.locks.add(note.id);
    const backupPath = this.PathUtils.join(this.backupDir, `${note.libraryID}-${note.key}.json`);
    try {
      for (const view of lockedViews) view.lock(true);
      let after, tree;
      if (undo) {
        let backup;
        try { backup = JSON.parse(await this.IOUtils.readUTF8(backupPath)); }
        catch (_) { throw this.error(404, '没有可撤销的外部 AI 修改。'); }
        if (backup.afterRevision !== data.revision) throw this.error(409, '上次 AI 写入后导图又有修改，不能直接撤销。');
        tree = this.validate(this.parseNote(backup.source));
        after = backup.source;
      } else {
        tree = this.validate(data.tree);
        if (JSON.stringify(tree) === JSON.stringify(this.parseNote(before))) return { ...this.snapshot(note), unchanged: true };
        after = this.makeNote(tree, note.getNoteTitle?.() || '思维导图');
      }
      if (after === before) return { ...this.snapshot(note), unchanged: true };
      await this.IOUtils.makeDirectory(this.backupDir, { ignoreExisting: true });
      // Keep the old backup intact until a new write is known to have succeeded.
      const pendingPath = backupPath + '.pending';
      await this.IOUtils.writeUTF8(pendingPath, JSON.stringify({ source: before, afterRevision: this.revision(after) }), { tmpPath: pendingPath + '.tmp' });
      if (!this.enabled || this.token !== token || this.readNote(note) !== before || this.isPending(note)) throw this.error(409, '写入期间导图发生变化或连接已关闭，请重新读取。');
      await this.writeNote(note, after, before, token);
      const stored = this.readNote(note);
      const actualTree = this.parseNote(stored);
      if (!actualTree || JSON.stringify(actualTree) !== JSON.stringify(tree)) throw this.error(409, '保存后的内容不一致，请重新读取检查。');
      const warnings = [];
      try {
        await this.IOUtils.writeUTF8(backupPath, JSON.stringify({ source: before, afterRevision: this.revision(stored) }), { tmpPath: backupPath + '.tmp' });
        await this.IOUtils.remove(pendingPath, { ignoreAbsent: true });
      } catch (_) { warnings.push('导图已保存，撤销记录未完成；修改前备份保存在 .pending 文件。'); }
      for (const view of this.views(note)) {
        try { view.apply(actualTree, this.parseNote(before), { revision: this.revision(stored), undo }); }
        catch (_) { warnings.push('导图已保存，请重新打开画布以刷新显示。'); }
      }
      try { warnings.push(...await this.syncAttachment(note, actualTree, this.parseNote(before))); }
      catch (_) { warnings.push('导图已保存，但 HTML 附件未刷新；请使用“打开附件”重新生成。'); }
      return { ...this.snapshot(note), saved: true, warnings };
    } finally {
      this.locks.delete(note.id);
      for (const view of new Set([...lockedViews, ...this.views(note)])) {
        try { view.lock(false); } catch (_) {}
      }
    }
  }
};
