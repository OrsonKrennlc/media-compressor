import './style.css';
import { initImageTool } from './image.js';
import { initVideoTool } from './video.js';

initImageTool(document.getElementById('panel-image'));
initVideoTool(document.getElementById('panel-video'));

const tabs = [...document.querySelectorAll('[role=tab]')];
function select(tab) {
  for (const t of tabs) {
    const on = t === tab;
    t.setAttribute('aria-selected', String(on));
    document.getElementById(t.getAttribute('aria-controls')).hidden = !on;
  }
  history.replaceState(null, '', `#${tab.id.replace('tab-', '')}`);
}
tabs.forEach((t) => t.addEventListener('click', () => select(t)));
const initial = document.getElementById(`tab-${location.hash.slice(1)}`);
if (initial) select(initial);

// 处理中关闭页面前提醒
window.addEventListener('beforeunload', (e) => {
  if (document.querySelector('.row[data-status=processing]')) e.preventDefault();
});
