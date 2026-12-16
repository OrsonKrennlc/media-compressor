import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  Input,
  Mp4OutputFormat,
  Output,
  Quality,
  canEncodeAudio,
  canEncodeVideo,
} from 'mediabunny';
import { createTool, fmtDuration } from './tool.js';

const EXT_RE = /\.(mp4|m4v|mov|webm|mkv)$/i;

// 每像素每帧的比特数（H.264）与音频码率
const TIERS = {
  high: { bpp: 0.1, audio: 160_000 },
  medium: { bpp: 0.06, audio: 128_000 },
  low: { bpp: 0.035, audio: 96_000 },
};

function even(n) {
  return Math.max(2, Math.round(n / 2) * 2);
}

/** 根据源视频信息与选项计算输出参数 */
function plan(meta, { quality, resolution }) {
  const tier = TIERS[quality];
  let width = meta.width;
  let height = meta.height;
  let scaled = false;
  if (resolution && Math.min(width, height) > resolution) {
    const k = resolution / Math.min(width, height);
    width = even(width * k);
    height = even(height * k);
    scaled = true;
  }
  const fps = Math.min(meta.fps || 30, 60);
  let vbr = width * height * fps * tier.bpp;
  const abr = meta.hasAudio ? tier.audio : 0;
  // 不超过源文件平均码率的 90%，避免“越压越大”
  if (meta.duration > 0 && meta.fileSize) {
    const srcTotal = (meta.fileSize * 8) / meta.duration;
    vbr = Math.min(vbr, Math.max(srcTotal * 0.9 - abr, 0));
  }
  vbr = Math.max(Math.round(vbr), 100_000);
  return { width, height, scaled, vbr, abr };
}

async function probe(file) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const v = await input.getPrimaryVideoTrack();
    if (!v) throw new Error('没有找到视频轨道');
    const a = await input.getPrimaryAudioTrack();
    const duration = await input.computeDuration();
    let fps = 30;
    try {
      fps = (await v.computePacketStats(60)).averagePacketRate || 30;
    } catch {}
    return { width: v.displayWidth, height: v.displayHeight, fps, duration, hasAudio: !!a, fileSize: file.size };
  } finally {
    input.dispose();
  }
}

export function initVideoTool(root) {
  const state = { quality: 'medium', resolution: 0 };

  createTool({
    root,
    kind: 'video',
    accept: '.mp4,.m4v,.mov,.webm,.mkv,video/mp4,video/quicktime,video/webm,video/x-matroska',
    dropText: '选择视频（MP4 / MOV / WebM / MKV）',
    startLabel: '开始压缩',
    zipName: 'compressed-videos',
    isAccepted: (f) => EXT_RE.test(f.name) || f.type.startsWith('video/'),
    controlsHtml: `
      <div class="field">
        <label for="vid-q">画质</label>
        <select id="vid-q">
          <option value="high">高（文件较大）</option>
          <option value="medium" selected>中（推荐）</option>
          <option value="low">低（文件最小）</option>
        </select>
        <small>输出为 H.264 + AAC 的 MP4</small>
      </div>
      <div class="field">
        <label for="vid-res">分辨率</label>
        <select id="vid-res">
          <option value="0">保持原分辨率</option>
          <option value="1080">1080p</option>
          <option value="720">720p</option>
          <option value="480">480p</option>
        </select>
        <small>仅缩小，不会放大</small>
      </div>`,
    bindControls(el, onChange) {
      el.querySelector('#vid-q').addEventListener('change', (e) => {
        state.quality = e.target.value;
        onChange();
      });
      el.querySelector('#vid-res').addEventListener('change', (e) => {
        state.resolution = Number(e.target.value);
        onChange();
      });
    },
    getOptions: () => ({ ...state }),
    probe,
    describe: (m) => `${m.width}×${m.height} · ${fmtDuration(m.duration)}`,
    estimate(meta, opts) {
      const p = plan(meta, opts);
      return ((p.vbr + p.abr) * meta.duration) / 8;
    },
    async process(item, opts, onProgress) {
      if (!(await canEncodeVideo('avc'))) {
        throw new Error('当前浏览器不支持 H.264 编码，请使用最新版 Chrome / Edge / Safari');
      }
      const meta = item.meta || (await probe(item.file));
      const p = plan(meta, opts);
      const audioCodec = (await canEncodeAudio('aac')) ? 'aac' : 'opus';

      const input = new Input({ source: new BlobSource(item.file), formats: ALL_FORMATS });
      const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
      try {
        const conversion = await Conversion.init({
          input,
          output,
          video: {
            codec: 'avc',
            quality: new Quality({ bitrate: p.vbr }),
            ...(p.scaled ? { width: p.width, height: p.height, fit: 'contain' } : {}),
          },
          audio: { codec: audioCodec, quality: new Quality({ bitrate: p.abr || 128_000 }) },
        });
        if (!conversion.isValid) {
          throw new Error('无法转换该视频（编码格式不受浏览器支持）');
        }
        item.cancel = () => conversion.cancel();
        conversion.onProgress = (v) => onProgress(v);
        await conversion.execute();
        const blob = new Blob([output.target.buffer], { type: 'video/mp4' });
        const base = item.file.name.replace(/\.[^.]+$/, '');
        const note = p.scaled ? `${meta.width}×${meta.height} → ${p.width}×${p.height}` : '';
        return { blob, outName: `${base}.mp4`, note: blob.size >= item.file.size ? `${note ? note + ' · ' : ''}已比原文件大，可考虑保留原文件` : note };
      } finally {
        input.dispose();
      }
    },
  });
}
