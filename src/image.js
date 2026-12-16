import { createTool } from './tool.js';

const EXT_RE = /\.(heic|heif|jpe?g|png|webp)$/i;
const HEIC_RE = /\.(heic|heif)$/i;

function isAccepted(file) {
  return EXT_RE.test(file.name) || /^image\/(heic|heif|jpeg|png|webp)$/.test(file.type);
}

async function isHeicFile(file) {
  if (HEIC_RE.test(file.name) || /heic|heif/.test(file.type)) return true;
  // 扩展名被改过的 HEIC：读文件头判断
  try {
    const { isHeic } = await import('heic-to');
    return await isHeic(file);
  } catch {
    return false;
  }
}

async function decode(file) {
  if (await isHeicFile(file)) {
    // Safari 原生支持 HEIC，其余浏览器使用 libheif (WASM)
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      const { heicTo } = await import('heic-to');
      return await heicTo({ blob: file, type: 'bitmap' });
    }
  }
  return await createImageBitmap(file, { imageOrientation: 'from-image' });
}

async function compress(file, { quality, maxDim }) {
  const bmp = await decode(file);
  let { width, height } = bmp;
  const srcW = width;
  const srcH = height;
  const longSide = Math.max(width, height);
  if (maxDim && longSide > maxDim) {
    const k = maxDim / longSide;
    width = Math.max(1, Math.round(width * k));
    height = Math.max(1, Math.round(height * k));
  }
  let blob;
  try {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    // JPG 不支持透明，透明区域铺白底
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, width, height);
    blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
  } finally {
    bmp.close(); // 无论成功与否都释放解码后的位图内存
  }
  return { blob, resized: width !== srcW || height !== srcH, width, height, srcW, srcH };
}

export function initImageTool(root) {
  const state = { quality: 80, maxDim: 0 };

  createTool({
    root,
    kind: 'image',
    accept: '.heic,.heif,.jpg,.jpeg,.png,.webp,image/heic,image/heif,image/jpeg,image/png,image/webp',
    dropText: '选择图片（HEIC / HEIF / JPG / PNG / WebP）',
    startLabel: '开始压缩',
    zipName: 'compressed-images',
    isAccepted,
    controlsHtml: `
      <div class="field">
        <label for="img-q">JPG 质量：<b data-role="qv">80</b>%</label>
        <input id="img-q" type="range" min="10" max="100" step="1" value="80" />
        <small>推荐 70–85；HEIC 转换建议 90 以上</small>
      </div>
      <div class="field">
        <label for="img-dim">最大边长</label>
        <select id="img-dim">
          <option value="0">保持原尺寸</option>
          <option value="4096">4096 px</option>
          <option value="2048">2048 px</option>
          <option value="1280">1280 px</option>
          <option value="1024">1024 px</option>
          <option value="800">800 px</option>
        </select>
        <small>仅缩小，不会放大</small>
      </div>`,
    bindControls(el) {
      const q = el.querySelector('#img-q');
      const qv = el.querySelector('[data-role=qv]');
      q.addEventListener('input', () => {
        state.quality = Number(q.value);
        qv.textContent = q.value;
      });
      el.querySelector('#img-dim').addEventListener('change', (e) => {
        state.maxDim = Number(e.target.value);
      });
    },
    getOptions: () => ({ quality: state.quality / 100, maxDim: state.maxDim }),
    async thumbnail(file) {
      if (HEIC_RE.test(file.name) || /heic|heif/.test(file.type)) throw new Error('no preview');
      return URL.createObjectURL(file);
    },
    async process(item, opts, onProgress) {
      onProgress(0.05);
      const base = item.file.name.replace(/\.[^.]+$/, '');
      const r = await compress(item.file, opts);
      onProgress(1);
      const isJpeg = /\.jpe?g$/i.test(item.file.name) || item.file.type === 'image/jpeg';
      if (isJpeg && !r.resized && r.blob.size >= item.file.size) {
        // 重新编码反而更大：保留原图
        return { blob: item.file, outName: `${base}.jpg`, note: '原图已足够小，保留原文件' };
      }
      const note = r.resized ? `${r.srcW}×${r.srcH} → ${r.width}×${r.height}` : `${r.width}×${r.height}`;
      return { blob: r.blob, outName: `${base}.jpg`, note };
    },
  });
}
