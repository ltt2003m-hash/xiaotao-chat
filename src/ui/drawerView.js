// Slide-out drawer view (bottom sheet on mobile, right drawer on desktop).
// Three tabs:
//   1. 已确认记忆 (confirmed_memories CRUD)
//   2. 剧情手账 (story_journal - explicitly marked non-factual / excluded from retrieval)
//   3. 档案与诊断 (export/import .xiaotao.json, offline read-only viewer, sanitized diagnostics, clear all)

function formatTimestamp(ts) {
  if (typeof ts !== 'number' || !Number.isFinite(ts)) return '';
  try {
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch {
    return '';
  }
}

function parseTags(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  return raw
    .split(/[,，、\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function createDrawerView({
  overlayEl,
  backdropEl,
  panelEl,
  onAddMemory = async () => {},
  onUpdateMemory = async () => {},
  onDeleteMemory = async () => {},
  onAddJournal = async () => {},
  onExportArchive = async () => {},
  onImportArchive = async () => {},
  onImportOfflinePreview = async () => {},
  onToggleOfflineMode = async () => {},
  onExportDiagnostics = () => {},
  onClearAllData = async () => {}
} = {}) {
  if (!overlayEl || !panelEl) {
    throw new Error('createDrawerView requires overlayEl and panelEl');
  }

  let isOpen = false;
  let activeTab = 'memories'; // 'memories' | 'journal' | 'archive'
  let editingMemoryId = null;

  let viewData = {
    memories: [],
    journal: [],
    isOfflineReadOnly: false,
    offlineSourceLabel: null,
    archiveFeedback: null,
    diagnosticsMetrics: {
      totalEvents: 0,
      droppedStaleCount: 0,
      stalePlaybackCount: 0,
      corruptedWriteCount: 0,
      errorCount: 0,
      stopLatencyCount: 0,
      stopLatencyP95Ms: 0,
      stopLatencyMaxMs: 0
    }
  };

  panelEl.innerHTML = `
    <div class="drawer-header">
      <h2 class="drawer-title">小涛档案</h2>
      <button type="button" class="btn-icon" data-role="drawer-close" aria-label="关闭档案">×</button>
    </div>
    <div class="drawer-tabs" role="tablist">
      <button type="button" class="drawer-tab active" role="tab" data-tab="memories" aria-selected="true">已确认记忆</button>
      <button type="button" class="drawer-tab" role="tab" data-tab="journal" aria-selected="false">剧情手账</button>
      <button type="button" class="drawer-tab" role="tab" data-tab="archive" aria-selected="false">档案与诊断</button>
    </div>
    <div class="drawer-body" data-role="drawer-body"></div>
  `;

  const closeBtn = panelEl.querySelector('[data-role="drawer-close"]');
  const tabBtns = Array.from(panelEl.querySelectorAll('[data-tab]'));
  const bodyEl = panelEl.querySelector('[data-role="drawer-body"]');

  // Hidden file inputs for restore vs offline read-only preview
  const restoreFileInput = document.createElement('input');
  restoreFileInput.type = 'file';
  restoreFileInput.accept = '.json,.xiaotao.json,application/json';
  restoreFileInput.className = 'hidden';
  panelEl.appendChild(restoreFileInput);

  const offlineFileInput = document.createElement('input');
  offlineFileInput.type = 'file';
  offlineFileInput.accept = '.json,.xiaotao.json,application/json';
  offlineFileInput.className = 'hidden';
  panelEl.appendChild(offlineFileInput);

  restoreFileInput.addEventListener('change', async () => {
    const file = restoreFileInput.files?.[0];
    restoreFileInput.value = '';
    if (!file) return;
    await onImportArchive(file);
  });

  offlineFileInput.addEventListener('change', async () => {
    const file = offlineFileInput.files?.[0];
    offlineFileInput.value = '';
    if (!file) return;
    await onImportOfflinePreview(file);
  });

  function renderMemoriesTab() {
    const frag = document.createDocumentFragment();

    const note = document.createElement('div');
    note.className = 'drawer-note';
    note.textContent = viewData.isOfflineReadOnly
      ? '当前为离线只读查看模式，仅展示已加载档案中的已确认记忆。'
      : '仅你确认过的条目会参与每轮对话参考；删改后会立即刷新输入框下方的外发范围。';
    frag.appendChild(note);

    if (!viewData.isOfflineReadOnly) {
      const form = document.createElement('form');
      form.className = 'drawer-form';

      const textArea = document.createElement('textarea');
      textArea.className = 'drawer-textarea';
      textArea.rows = 2;
      textArea.placeholder = '手动新增一条已确认记忆（例如：不吃香菜、平时十一点睡）';

      const row = document.createElement('div');
      row.className = 'drawer-form-row';

      const tagsInput = document.createElement('input');
      tagsInput.type = 'text';
      tagsInput.className = 'drawer-input';
      tagsInput.placeholder = '可选标签，逗号隔开';
      tagsInput.autocomplete = 'off';

      const submitBtn = document.createElement('button');
      submitBtn.type = 'submit';
      submitBtn.className = 'btn-save';
      submitBtn.textContent = '新增';

      row.appendChild(tagsInput);
      row.appendChild(submitBtn);
      form.appendChild(textArea);
      form.appendChild(row);

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const text = textArea.value.trim();
        if (!text) {
          textArea.focus();
          return;
        }
        const tags = parseTags(tagsInput.value);
        textArea.value = '';
        tagsInput.value = '';
        await onAddMemory({ text, tags });
      });

      frag.appendChild(form);
    }

    const list = document.createElement('div');
    list.className = 'drawer-list';

    if (!viewData.memories.length) {
      const empty = document.createElement('div');
      empty.className = 'drawer-empty';
      empty.textContent = '还没有已确认记忆。可在聊天气泡下方点「记住这件事」或在此手动添加。';
      list.appendChild(empty);
    } else {
      for (const mem of viewData.memories) {
        const card = document.createElement('div');
        card.className = 'record-card';

        if (!viewData.isOfflineReadOnly && editingMemoryId === mem.id) {
          const editArea = document.createElement('textarea');
          editArea.className = 'drawer-textarea';
          editArea.rows = 2;
          editArea.value = mem.text;

          const editTags = document.createElement('input');
          editTags.type = 'text';
          editTags.className = 'drawer-input';
          editTags.placeholder = '标签，逗号隔开';
          editTags.value = Array.isArray(mem.tags) ? mem.tags.join(', ') : '';

          const actionRow = document.createElement('div');
          actionRow.className = 'record-actions';

          const saveBtn = document.createElement('button');
          saveBtn.type = 'button';
          saveBtn.className = 'btn-mini';
          saveBtn.textContent = '保存更正';
          saveBtn.addEventListener('click', async () => {
            const nextText = editArea.value.trim();
            if (!nextText) {
              editArea.focus();
              return;
            }
            const nextTags = parseTags(editTags.value);
            editingMemoryId = null;
            await onUpdateMemory(mem.id, { text: nextText, tags: nextTags });
          });

          const cancelBtn = document.createElement('button');
          cancelBtn.type = 'button';
          cancelBtn.className = 'btn-mini';
          cancelBtn.textContent = '取消';
          cancelBtn.addEventListener('click', () => {
            editingMemoryId = null;
            renderBody();
          });

          actionRow.appendChild(saveBtn);
          actionRow.appendChild(cancelBtn);
          card.appendChild(editArea);
          card.appendChild(editTags);
          card.appendChild(actionRow);
        } else {
          const textEl = document.createElement('div');
          textEl.className = 'record-text';
          textEl.textContent = mem.text;
          card.appendChild(textEl);

          const metaRow = document.createElement('div');
          metaRow.className = 'record-meta';

          const leftMeta = document.createElement('div');
          leftMeta.className = 'tag-list';
          if (Array.isArray(mem.tags) && mem.tags.length > 0) {
            for (const tag of mem.tags) {
              const pill = document.createElement('span');
              pill.className = 'tag-pill';
              pill.textContent = tag;
              leftMeta.appendChild(pill);
            }
          }
          const timeSpan = document.createElement('span');
          timeSpan.textContent = formatTimestamp(mem.updatedAt || mem.createdAt);
          leftMeta.appendChild(timeSpan);
          metaRow.appendChild(leftMeta);

          if (!viewData.isOfflineReadOnly) {
            const actions = document.createElement('div');
            actions.className = 'record-actions';

            const editBtn = document.createElement('button');
            editBtn.type = 'button';
            editBtn.className = 'btn-mini';
            editBtn.textContent = '编辑';
            editBtn.addEventListener('click', () => {
              editingMemoryId = mem.id;
              renderBody();
            });

            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'btn-mini danger';
            delBtn.textContent = '删除';
            delBtn.addEventListener('click', async () => {
              await onDeleteMemory(mem.id);
            });

            actions.appendChild(editBtn);
            actions.appendChild(delBtn);
            metaRow.appendChild(actions);
          }

          card.appendChild(metaRow);
        }

        list.appendChild(card);
      }
    }

    frag.appendChild(list);
    return frag;
  }

  function renderJournalTab() {
    const frag = document.createDocumentFragment();

    const note = document.createElement('div');
    note.className = 'drawer-note';
    note.textContent = '仅作角色故事彩蛋，不参与事实记忆检索。可随手记下今晚的小片段。';
    frag.appendChild(note);

    if (!viewData.isOfflineReadOnly) {
      const form = document.createElement('form');
      form.className = 'drawer-form';

      const textArea = document.createElement('textarea');
      textArea.className = 'drawer-textarea';
      textArea.rows = 2;
      textArea.placeholder = '记一笔今晚的小涛剧情手账...';

      const row = document.createElement('div');
      row.className = 'drawer-form-row';

      const spacer = document.createElement('span');
      spacer.style.flex = '1';
      spacer.style.fontSize = '11px';
      spacer.style.color = 'var(--text-muted)';
      spacer.textContent = '不会上传到模型上下文';

      const submitBtn = document.createElement('button');
      submitBtn.type = 'submit';
      submitBtn.className = 'btn-save';
      submitBtn.textContent = '记一笔';

      row.appendChild(spacer);
      row.appendChild(submitBtn);
      form.appendChild(textArea);
      form.appendChild(row);

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const text = textArea.value.trim();
        if (!text) {
          textArea.focus();
          return;
        }
        textArea.value = '';
        await onAddJournal({ text });
      });

      frag.appendChild(form);
    }

    const list = document.createElement('div');
    list.className = 'drawer-list';

    if (!viewData.journal.length) {
      const empty = document.createElement('div');
      empty.className = 'drawer-empty';
      empty.textContent = '手账还是空的，雨夜故事刚开始。';
      list.appendChild(empty);
    } else {
      const ordered = viewData.journal.slice().reverse();
      for (const entry of ordered) {
        const card = document.createElement('div');
        card.className = 'record-card';

        const textEl = document.createElement('div');
        textEl.className = 'record-text';
        textEl.textContent = entry.text;
        card.appendChild(textEl);

        const metaRow = document.createElement('div');
        metaRow.className = 'record-meta';
        const left = document.createElement('span');
        left.textContent = entry.turnId ? `第 ${entry.turnId} 轮记录` : '手账条目';
        const right = document.createElement('span');
        right.textContent = formatTimestamp(entry.createdAt);
        metaRow.appendChild(left);
        metaRow.appendChild(right);
        card.appendChild(metaRow);

        list.appendChild(card);
      }
    }

    frag.appendChild(list);
    return frag;
  }

  function renderArchiveTab() {
    const frag = document.createDocumentFragment();

    // Section 1: Encrypted Archive Export & Import
    const archiveSec = document.createElement('section');
    archiveSec.className = 'archive-section';

    const archiveTitle = document.createElement('h3');
    archiveTitle.className = 'archive-section-title';
    archiveTitle.textContent = '档案加密导出与恢复 (.xiaotao.json)';

    const archiveDesc = document.createElement('p');
    archiveDesc.className = 'archive-section-desc';
    archiveDesc.textContent =
      '采用 PBKDF2 + AES-256-GCM 口令加密导出历史对话、已确认记忆与剧情手账，强制剥离任何 API Key 或凭据字段。';

    const archiveActions = document.createElement('div');
    archiveActions.className = 'archive-actions';

    const exportBtn = document.createElement('button');
    exportBtn.type = 'button';
    exportBtn.className = 'btn-block primary';
    exportBtn.textContent = '加密导出档案 (.xiaotao.json)';
    exportBtn.disabled = viewData.isOfflineReadOnly;
    exportBtn.addEventListener('click', () => onExportArchive());

    const importBtn = document.createElement('button');
    importBtn.type = 'button';
    importBtn.className = 'btn-block';
    importBtn.textContent = '导入档案恢复';
    importBtn.disabled = viewData.isOfflineReadOnly;
    importBtn.addEventListener('click', () => restoreFileInput.click());

    archiveActions.appendChild(exportBtn);
    archiveActions.appendChild(importBtn);
    archiveSec.appendChild(archiveTitle);
    archiveSec.appendChild(archiveDesc);
    archiveSec.appendChild(archiveActions);

    if (viewData.archiveFeedback && viewData.archiveFeedback.text) {
      const fb = document.createElement('div');
      const kind = viewData.archiveFeedback.type === 'error' ? 'error' : 'ok';
      fb.className = `archive-feedback ${kind}`;
      fb.setAttribute('role', kind === 'error' ? 'alert' : 'status');
      fb.textContent = viewData.archiveFeedback.text;
      archiveSec.appendChild(fb);
    }

    frag.appendChild(archiveSec);

    // Section 2: Offline Read-Only Mode
    const offlineSec = document.createElement('section');
    offlineSec.className = 'archive-section';

    const offlineTitle = document.createElement('h3');
    offlineTitle.className = 'archive-section-title';
    offlineTitle.textContent = '离线只读查看模式';

    const offlineDesc = document.createElement('p');
    offlineDesc.className = 'archive-section-desc';
    offlineDesc.textContent = viewData.isOfflineReadOnly
      ? `正在只读查看：${viewData.offlineSourceLabel || '当前本机快照'}。不会发起网络请求或覆盖本机存储。`
      : '无需联网、无需填写 API Key，即可只读浏览本机记录，或在内存中解密预览加密/明文 .xiaotao.json 档案。';

    const offlineActions = document.createElement('div');
    offlineActions.className = 'archive-actions';

    const toggleOfflineBtn = document.createElement('button');
    toggleOfflineBtn.type = 'button';
    toggleOfflineBtn.className = viewData.isOfflineReadOnly ? 'btn-block primary' : 'btn-block';
    toggleOfflineBtn.textContent = viewData.isOfflineReadOnly ? '退出离线只读模式' : '进入离线只读查看';
    toggleOfflineBtn.addEventListener('click', () => onToggleOfflineMode(!viewData.isOfflineReadOnly));

    const openOfflineFileBtn = document.createElement('button');
    openOfflineFileBtn.type = 'button';
    openOfflineFileBtn.className = 'btn-block';
    openOfflineFileBtn.textContent = '导入文件只读预览';
    openOfflineFileBtn.addEventListener('click', () => offlineFileInput.click());

    offlineActions.appendChild(toggleOfflineBtn);
    offlineActions.appendChild(openOfflineFileBtn);
    offlineSec.appendChild(offlineTitle);
    offlineSec.appendChild(offlineDesc);
    offlineSec.appendChild(offlineActions);
    frag.appendChild(offlineSec);

    // Section 3: Sanitized Diagnostics
    const diagSec = document.createElement('section');
    diagSec.className = 'archive-section';

    const diagTitle = document.createElement('h3');
    diagTitle.className = 'archive-section-title';
    diagTitle.textContent = '脱敏诊断元数据';

    const diagDesc = document.createElement('p');
    diagDesc.className = 'archive-section-desc';
    diagDesc.textContent = '仅记录事件类型、版本号与延迟指标，不含聊天原文、记忆正文或 API Key。';

    const metrics = viewData.diagnosticsMetrics || {};
    const diagGrid = document.createElement('div');
    diagGrid.className = 'diag-grid';

    const metricCards = [
      { label: '记录事件数', value: String(metrics.totalEvents ?? 0) },
      { label: '拦截过期事件', value: String(metrics.droppedStaleCount ?? 0) },
      { label: '停播延迟 P95', value: `${metrics.stopLatencyP95Ms ?? 0} ms` },
      { label: '异常计数', value: String(metrics.errorCount ?? 0) }
    ];

    for (const item of metricCards) {
      const box = document.createElement('div');
      box.className = 'diag-item';
      const l = document.createElement('div');
      l.className = 'diag-label';
      l.textContent = item.label;
      const v = document.createElement('div');
      v.className = 'diag-val';
      v.textContent = item.value;
      box.appendChild(l);
      box.appendChild(v);
      diagGrid.appendChild(box);
    }

    const diagBtn = document.createElement('button');
    diagBtn.type = 'button';
    diagBtn.className = 'btn-block';
    diagBtn.textContent = '导出脱敏诊断元数据 JSON';
    diagBtn.addEventListener('click', () => onExportDiagnostics());

    diagSec.appendChild(diagTitle);
    diagSec.appendChild(diagDesc);
    diagSec.appendChild(diagGrid);
    diagSec.appendChild(diagBtn);
    frag.appendChild(diagSec);

    // Section 4: Danger Zone
    const dangerSec = document.createElement('section');
    dangerSec.className = 'archive-section';

    const dangerTitle = document.createElement('h3');
    dangerTitle.className = 'archive-section-title';
    dangerTitle.textContent = '清除本机数据';

    const dangerDesc = document.createElement('p');
    dangerDesc.className = 'archive-section-desc';
    dangerDesc.textContent = '会清空本机全部对话、已确认记忆、剧情手账、诊断缓存及已保存的 API Key。';

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'btn-block danger';
    clearBtn.textContent = '彻底清除本机全部数据';
    clearBtn.addEventListener('click', () => onClearAllData());

    dangerSec.appendChild(dangerTitle);
    dangerSec.appendChild(dangerDesc);
    dangerSec.appendChild(clearBtn);
    frag.appendChild(dangerSec);

    return frag;
  }

  function renderBody() {
    bodyEl.innerHTML = '';
    if (activeTab === 'memories') {
      bodyEl.appendChild(renderMemoriesTab());
    } else if (activeTab === 'journal') {
      bodyEl.appendChild(renderJournalTab());
    } else {
      bodyEl.appendChild(renderArchiveTab());
    }
  }

  function setTab(tabName) {
    if (!['memories', 'journal', 'archive'].includes(tabName)) return;
    activeTab = tabName;
    editingMemoryId = null;
    for (const btn of tabBtns) {
      const selected = btn.dataset.tab === activeTab;
      btn.classList.toggle('active', selected);
      btn.setAttribute('aria-selected', String(selected));
    }
    renderBody();
  }

  function open(tabName = null) {
    if (tabName) {
      setTab(tabName);
    } else {
      renderBody();
    }
    isOpen = true;
    overlayEl.classList.remove('hidden');
  }

  function close() {
    isOpen = false;
    editingMemoryId = null;
    overlayEl.classList.add('hidden');
  }

  function update(patch = {}) {
    if (Array.isArray(patch.memories)) {
      viewData.memories = patch.memories;
    }
    if (Array.isArray(patch.journal)) {
      viewData.journal = patch.journal;
    }
    if (typeof patch.isOfflineReadOnly === 'boolean') {
      viewData.isOfflineReadOnly = patch.isOfflineReadOnly;
    }
    if ('offlineSourceLabel' in patch) {
      viewData.offlineSourceLabel = patch.offlineSourceLabel;
    }
    if ('archiveFeedback' in patch) {
      viewData.archiveFeedback = patch.archiveFeedback;
    }
    if (patch.diagnosticsMetrics && typeof patch.diagnosticsMetrics === 'object') {
      viewData.diagnosticsMetrics = patch.diagnosticsMetrics;
    }
    if (isOpen) {
      renderBody();
    }
  }

  for (const btn of tabBtns) {
    btn.addEventListener('click', () => setTab(btn.dataset.tab));
  }

  if (closeBtn) {
    closeBtn.addEventListener('click', close);
  }
  if (backdropEl) {
    backdropEl.addEventListener('click', close);
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen) {
      const passModal = document.getElementById('archivePassModal');
      if (passModal && !passModal.classList.contains('hidden')) {
        return;
      }
      close();
    }
  });

  renderBody();

  return {
    open,
    close,
    setTab,
    update,
    isOpen: () => isOpen
  };
}
