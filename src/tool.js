import { Zip, ZipPassThrough } from 'fflate';

export function fmtSize(bytes) {
  if (bytes == null || Number.isNaN(bytes)) return '-';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export function fmtDuration(sec) {
  if (!Number.isFinite(sec)) return '-';
  const s = Math.round(sec);
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

export function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** 重名文件自动加 (1)、(2) 后缀 */
function uniqueName(name, used) {
  if (!used.has(name)) {
    used.add(name);
    return name;
  }
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let n = 1; ; n++) {
    const candidate = `${base} (${n})${ext}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
}

/** 打包成 ZIP。图片/视频已经是压缩格式，使用 store 模式（不再压缩），速度最快。 */
async function buildZip(items) {
  const chunks = [];
  const done = new Promise((resolve, reject) => {
    const zip = new Zip((err, chunk, final) => {
      if (err) return reject(err);
      chunks.push(chunk);
      if (final) resolve(new Blob(chunks, { type: 'application/zip' }));
    });
    (async () => {
      const used = new Set();
      for (const it of items) {
        const entry = new ZipPassThrough(uniqueName(it.outName, used));
        zip.add(entry);
        entry.push(new Uint8Array(await it.blob.arrayBuffer()), true);
      }
      zip.end();
    })().catch(reject);
  });
  return done;
}

const STATUS_TEXT = {
  pending: '等待处理',
  processing: '处理中',
  done: '完成',
  error: '失败',
  canceled: '已取消',
};

let uid = 0;

/**
 * 通用批量工具面板。
 * cfg: { root, kind, title, accept, isAccepted(file), dropText, controlsHtml, bindControls(rootEl, onChange),
 *        getOptions(), probe?(file) -> meta, estimate?(item, options) -> bytes, process(item, options, onProgress) -> {blob, outName, note?},
 *        zipName, startLabel }
 */
export function createTool(cfg) {
  const root = cfg.root;
  const items = [];
  let running = false;

  root.innerHTML = `
    <div class="card controls">${cfg.controlsHtml}</div>
    <label class="drop" tabindex="0">
      <input type="file" multiple accept="${cfg.accept}" hidden />
      <strong>${cfg.dropText}</strong>
      <span>拖拽到这里，或点击选择文件（可多选）</span>
    </label>
    <div class="card list-card" hidden>
      <div class="toolbar">
        <label class="check-all"><input type="checkbox" data-role="select-all" /> 全选已完成</label>
        <span class="summary" data-role="summary"></span>
        <span class="spacer"></span>
        <button class="btn primary" data-role="start">${cfg.startLabel}</button>
        <button class="btn" data-role="cancel" hidden>取消</button>
        <button class="btn" data-role="clear">清空列表</button>
      </div>
      <ul class="rows" data-role="rows"></ul>
      <div class="toolbar bottom">
        <span class="spacer"></span>
        <button class="btn" data-role="dl-each" disabled>逐个下载所选</button>
        <button class="btn primary" data-role="dl-zip" disabled>打包 ZIP 下载所选</button>
      </div>
    </div>`;

  const $ = (sel) => root.querySelector(sel);
  const fileInput = $('input[type=file]');
  const drop = $('.drop');
  const listCard = $('.list-card');
  const rowsEl = $('[data-role=rows]');
  const summaryEl = $('[data-role=summary]');
  const startBtn = $('[data-role=start]');
  const cancelBtn = $('[data-role=cancel]');
  const clearBtn = $('[data-role=clear]');
  const selectAll = $('[data-role=select-all]');
  const dlEach = $('[data-role=dl-each]');
  const dlZip = $('[data-role=dl-zip]');

  cfg.bindControls(root, () => {
    items.forEach(updateRow);
  });

  // ---------- 添加文件 ----------
  function addFiles(fileList) {
    const files = [...fileList];
    const rejected = [];
    for (const file of files) {
      if (!cfg.isAccepted(file)) {
        rejected.push(file.name);
        continue;
      }
      const item = {
        id: ++uid,
        file,
        status: 'pending',
        progress: 0,
        selected: false,
        meta: null,
        blob: null,
        outName: '',
        note: '',
        error: '',
        thumb: null,
        el: null,
      };
      items.push(item);
      item.el = buildRow(item);
      rowsEl.appendChild(item.el);
      if (cfg.probe) {
        cfg
          .probe(file)
          .then((meta) => {
            item.meta = meta;
          })
          .catch(() => {})
          .finally(() => updateRow(item));
      }
      if (cfg.thumbnail) {
        cfg
          .thumbnail(file)
          .then((url) => {
            if (!items.includes(item)) {
              // 缩略图生成期间条目已被移除：立即释放，避免泄漏
              URL.revokeObjectURL(url);
              return;
            }
            item.thumb = url;
            updateRow(item);
          })
          .catch(() => {});
      }
      updateRow(item);
    }
    if (rejected.length) {
      alert(`以下文件格式不支持，已忽略：\n${rejected.slice(0, 10).join('\n')}${rejected.length > 10 ? '\n…' : ''}`);
    }
    refreshGlobal();
  }

  fileInput.addEventListener('change', () => {
    addFiles(fileInput.files);
    fileInput.value = '';
  });
  drop.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });
  ['dragenter', 'dragover'].forEach((ev) =>
    drop.addEventListener(ev, (e) => {
      e.preventDefault();
      drop.classList.add('over');
    }),
  );
  ['dragleave', 'drop'].forEach((ev) =>
    drop.addEventListener(ev, (e) => {
      e.preventDefault();
      drop.classList.remove('over');
    }),
  );
  drop.addEventListener('drop', (e) => {
    if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files);
  });

  // ---------- 行渲染 ----------
  function buildRow(item) {
    const li = document.createElement('li');
    li.className = 'row';
    li.innerHTML = `
      <input type="checkbox" class="sel" aria-label="选择" />
      <div class="thumb"></div>
      <div class="info">
        <div class="name"></div>
        <div class="meta"></div>
        <div class="bar" hidden><i></i></div>
      </div>
      <div class="sizes"></div>
      <div class="actions">
        <button class="btn small" data-act="dl" hidden>下载</button>
        <button class="btn small" data-act="redo" hidden>重新处理</button>
        <button class="btn small ghost" data-act="rm" title="移除">✕</button>
      </div>`;
    li.querySelector('.name').textContent = item.file.name;
    li.querySelector('.name').title = item.file.name;
    li.querySelector('.sel').addEventListener('change', (e) => {
      item.selected = e.target.checked;
      refreshGlobal();
    });
    li.querySelector('[data-act=dl]').addEventListener('click', () => saveBlob(item.blob, item.outName));
    li.querySelector('[data-act=redo]').addEventListener('click', async () => {
      resetItem(item);
      updateRow(item);
      refreshGlobal();
      if (!running) await runQueue();
    });
    li.querySelector('[data-act=rm]').addEventListener('click', () => {
      if (item.status === 'processing') {
        item.cancel?.();
      }
      removeItem(item);
    });
    return li;
  }

  function resetItem(item) {
    if (item.resultThumb) URL.revokeObjectURL(item.resultThumb);
    item.resultThumb = null;
    Object.assign(item, { status: 'pending', progress: 0, blob: null, outName: '', note: '', error: '', selected: false });
  }

  function removeItem(item) {
    const i = items.indexOf(item);
    if (i >= 0) items.splice(i, 1);
    if (item.thumb?.startsWith('blob:')) URL.revokeObjectURL(item.thumb);
    if (item.resultThumb) URL.revokeObjectURL(item.resultThumb);
    item.el.remove();
    refreshGlobal();
  }

  function updateRow(item) {
    const el = item.el;
    if (!el) return;
    el.dataset.status = item.status;
    el.querySelector('.sel').checked = item.selected;
    el.querySelector('.sel').disabled = item.status !== 'done';

    const thumb = el.querySelector('.thumb');
    const src = item.resultThumb || item.thumb;
    if (src) {
      if (thumb.firstChild?.src !== src) thumb.innerHTML = `<img alt="" src="${src}">`;
    } else if (!thumb.firstChild) {
      thumb.textContent = cfg.kind === 'video' ? '🎬' : '🖼';
    }

    const meta = el.querySelector('.meta');
    const parts = [];
    if (cfg.describe && item.meta) parts.push(cfg.describe(item.meta));
    if (item.status === 'processing') parts.push(`${Math.round(item.progress * 100)}%`);
    else parts.push(item.status === 'error' ? `失败：${item.error}` : STATUS_TEXT[item.status]);
    if (item.note) parts.push(item.note);
    meta.textContent = parts.join(' · ');

    const bar = el.querySelector('.bar');
    bar.hidden = item.status !== 'processing';
    bar.firstElementChild.style.width = `${Math.round(item.progress * 100)}%`;

    const sizes = el.querySelector('.sizes');
    if (item.status === 'done') {
      const saved = 1 - item.blob.size / item.file.size;
      const pct = saved > 0 ? `<em class="good">−${Math.round(saved * 100)}%</em>` : `<em class="warn">+${Math.round(-saved * 100)}%</em>`;
      sizes.innerHTML = `<span>${fmtSize(item.file.size)} → <b>${fmtSize(item.blob.size)}</b></span>${pct}`;
    } else if (cfg.estimate && item.meta && item.status !== 'error') {
      const est = cfg.estimate(item.meta, cfg.getOptions(), item.file);
      sizes.innerHTML = `<span>${fmtSize(item.file.size)}</span><small>预计 ≈ ${fmtSize(est)}</small>`;
    } else {
      sizes.innerHTML = `<span>${fmtSize(item.file.size)}</span>`;
    }

    el.querySelector('[data-act=dl]').hidden = item.status !== 'done';
    el.querySelector('[data-act=redo]').hidden = !['done', 'error', 'canceled'].includes(item.status);
  }

  function refreshGlobal() {
    listCard.hidden = items.length === 0;
    const done = items.filter((i) => i.status === 'done');
    const pending = items.filter((i) => ['pending', 'error', 'canceled'].includes(i.status));
    const selected = done.filter((i) => i.selected);
    const totalIn = done.reduce((s, i) => s + i.file.size, 0);
    const totalOut = done.reduce((s, i) => s + i.blob.size, 0);
    summaryEl.textContent =
      `共 ${items.length} 个，已完成 ${done.length} 个` +
      (done.length ? `，合计 ${fmtSize(totalIn)} → ${fmtSize(totalOut)}` : '');
    startBtn.disabled = running || pending.length === 0;
    startBtn.textContent = running ? '处理中…' : `${cfg.startLabel}${pending.length ? `（${pending.length}）` : ''}`;
    cancelBtn.hidden = !running;
    clearBtn.disabled = running;
    selectAll.disabled = done.length === 0;
    selectAll.checked = done.length > 0 && selected.length === done.length;
    dlEach.disabled = selected.length === 0;
    dlZip.disabled = selected.length === 0;
    dlEach.textContent = `逐个下载所选${selected.length ? `（${selected.length}）` : ''}`;
    dlZip.textContent = `打包 ZIP 下载所选${selected.length ? `（${selected.length}）` : ''}`;
  }

  selectAll.addEventListener('change', () => {
    items.forEach((i) => {
      if (i.status === 'done') i.selected = selectAll.checked;
      updateRow(i);
    });
    refreshGlobal();
  });

  clearBtn.addEventListener('click', () => {
    [...items].forEach(removeItem);
  });

  // ---------- 处理队列 ----------
  let cancelAll = false;
  async function runQueue() {
    running = true;
    cancelAll = false;
    refreshGlobal();
    for (const item of [...items]) {
      if (cancelAll) break;
      if (!items.includes(item) || !['pending', 'error', 'canceled'].includes(item.status)) continue;
      item.status = 'processing';
      item.progress = 0;
      item.error = '';
      item.note = '';
      updateRow(item);
      try {
        const res = await cfg.process(item, cfg.getOptions(), (p) => {
          item.progress = p;
          updateRow(item);
        });
        if (!items.includes(item)) {
          // 处理期间条目已被用户移除：丢弃结果，不再创建任何 URL
          item.cancel = null;
          continue;
        }
        item.blob = res.blob;
        item.outName = res.outName;
        item.note = res.note || '';
        item.status = 'done';
        item.selected = true;
        if (cfg.kind === 'image') {
          item.resultThumb = URL.createObjectURL(res.blob);
        }
      } catch (err) {
        if (err?.name === 'ConversionCanceledError' || err === 'canceled') {
          item.status = 'canceled';
        } else {
          console.error(err);
          item.status = 'error';
          item.error = err?.message || String(err);
        }
      }
      item.cancel = null;
      updateRow(item);
      refreshGlobal();
    }
    running = false;
    refreshGlobal();
  }

  startBtn.addEventListener('click', runQueue);
  cancelBtn.addEventListener('click', () => {
    cancelAll = true;
    items.forEach((i) => i.status === 'processing' && i.cancel?.());
  });

  // ---------- 下载 ----------
  const selectedDone = () => items.filter((i) => i.status === 'done' && i.selected);

  dlEach.addEventListener('click', async () => {
    // 浏览器可能询问是否允许多文件下载；每次间隔一小段时间避免被拦截
    for (const it of selectedDone()) {
      saveBlob(it.blob, it.outName);
      await new Promise((r) => setTimeout(r, 300));
    }
  });

  dlZip.addEventListener('click', async () => {
    const sel = selectedDone();
    if (!sel.length) return;
    dlZip.disabled = true;
    const old = dlZip.textContent;
    dlZip.textContent = '正在打包…';
    try {
      const blob = await buildZip(sel);
      const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');
      saveBlob(blob, `${cfg.zipName}-${stamp}.zip`);
    } catch (e) {
      alert(`打包失败：${e.message || e}`);
    } finally {
      dlZip.textContent = old;
      refreshGlobal();
    }
  });

  refreshGlobal();
}
