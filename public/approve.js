// The page a phone notification's "Review" button opens. Its address holds a
// link secret that answers one permission request, once (see hub.js). It shows
// the whole command and sends Allow or Deny; nothing else of the board is here.
const zh = /^zh\b/i.test(navigator.language || '');
const T = zh ? {
  loading: '正在读取…', gone: '这个请求已经处理过、已过期，或链接无效。去看板上看最新状态。', allowed: '已允许。', denied: '已拒绝。',
  allow: '允许', deny: '拒绝', risky: '这条命令看起来有风险，允许前请看清楚。', clipped: '（命令太长，只显示前一部分）',
  expires: (m) => `链接 ${m} 分钟内有效，只能用一次。`, failed: '没有发出去，请重试或去看板上处理。', tool: (t) => `要运行：${t}`,
} : {
  loading: 'Loading…', gone: 'This request was already answered, has expired, or the link is not valid. Check the board for where it stands.', allowed: 'Allowed.', denied: 'Denied.',
  allow: 'Allow', deny: 'Deny', risky: 'This command looks drastic. Read it before you allow it.', clipped: '(long command: only the start is shown)',
  expires: (m) => `This link works once, for the next ${m} min.`, failed: 'That did not go through. Try again, or answer on the board.', tool: (t) => `Wants to run: ${t}`,
};
document.documentElement.lang = zh ? 'zh-CN' : 'en';
const $ = (id) => document.getElementById(id);
const base = location.pathname.replace(/\/+$/, '');
const out = $('out');
out.textContent = T.loading;

async function load() {
  let info;
  try {
    const res = await fetch(`${base}/info`, { cache: 'no-store' });
    if (!res.ok) { out.textContent = T.gone; return; }
    info = await res.json();
  } catch { out.textContent = T.failed; return; }
  out.textContent = '';
  $('title').textContent = info.title || '';
  $('where').textContent = [info.agent, info.repo, info.branch, info.host].filter(Boolean).join(' · ');
  $('tool').textContent = T.tool(info.tool || '?');
  $('detail').textContent = (info.detail || '') + (info.clipped ? `\n${T.clipped}` : '');
  $('risky').textContent = T.risky;
  $('risky').hidden = !info.risky;
  $('expires').textContent = T.expires(Math.max(1, Math.round((info.expires - Date.now()) / 60000)));
  $('allow').textContent = T.allow;
  $('deny').textContent = T.deny;
  $('ask').hidden = false;
}

async function answer(decision) {
  for (const b of [$('allow'), $('deny')]) b.disabled = true;
  try {
    const res = await fetch(`${base}/${decision}`, { method: 'POST', cache: 'no-store' });
    if (res.ok) { out.textContent = decision === 'allow' ? T.allowed : T.denied; $('ask').hidden = true; return; }
    out.textContent = res.status === 410 ? T.gone : T.failed;
    if (res.status === 410) $('ask').hidden = true;
  } catch { out.textContent = T.failed; }
  for (const b of [$('allow'), $('deny')]) b.disabled = false;
}
$('allow').addEventListener('click', () => answer('allow'));
$('deny').addEventListener('click', () => answer('deny'));
load();
