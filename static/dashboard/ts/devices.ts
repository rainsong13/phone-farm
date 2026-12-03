export {};

interface TaskBrief { type: string; status: string; }
interface MonitorDevice {
    udid: string; name: string; model: string; online: boolean; disabled: boolean;
    account?: string; currentTask?: TaskBrief | null;
}
interface MonitorPayload { devices: MonitorDevice[]; counts: { total: number; online: number; running: number }; }

const rows = document.querySelector<HTMLElement>('#device-rows')!;
const refresh = document.querySelector<HTMLButtonElement>('#refresh-devices')!;
const healthDevices = document.querySelector<HTMLElement>('#health-devices')!;
const navDevices = document.querySelector<HTMLElement>('#nav-device-count')!;
const navTasks = document.querySelector<HTMLElement>('#nav-task-count');
let signature: string | null = null;
let timer: number | undefined;

function icon(name: string): string {
    return `<svg class="icon" aria-hidden="true"><use href="/assets/icons.svg#i-${name}"></use></svg>`;
}
function escapeHtml(value: string): string {
    return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function taskLabel(task: TaskBrief | null | undefined): string {
    if (!task) return '';
    if (task.type === 'autoscroll') return task.status === 'queued' ? '刷视频排队中' : '刷视频中';
    return task.status === 'queued' ? '发布排队中' : '发布中';
}

function card(device: MonitorDevice): string {
    const online = device.online && !device.disabled;
    const task = taskLabel(device.currentTask);
    return `<article class="device-card" data-udid="${encodeURIComponent(device.udid)}">
      <div class="device-top">
        <div class="device-icon">${icon('phone')}</div>
        <div class="device-id"><b>${escapeHtml(device.name)}</b><span>${escapeHtml(device.model || '未知机型')}</span></div>
        <div class="device-state" style="color:${online ? 'var(--ok)' : 'var(--text-3)'}"><span class="dot ${online ? 'ok' : ''}"></span>${device.disabled ? '停用' : online ? '在线' : '离线'}</div>
      </div>
      <div class="device-thumb${online ? '' : ' off'}">
        ${online ? `<img src="/api/devices/${encodeURIComponent(device.udid)}/remote/screenshot?t=${Date.now()}" alt="${escapeHtml(device.name)} 的画面" loading="lazy" onerror="this.style.display='none'">` : ''}
      </div>
      <div class="device-meta">
        <span class="pill acct">${escapeHtml(device.account ?? '未配置账号')}</span>
        <span class="pill ${online ? 'ok' : 'off'}">${online ? '在线' : '离线'}</span>
        ${task ? `<span class="pill warn">${escapeHtml(task)}</span>` : ''}
      </div>
      <div class="device-actions">
        <a class="btn btn-sm btn-subtle" href="/devices/${encodeURIComponent(device.udid)}">投屏与控制</a>
        <a class="btn btn-sm btn-ghost" href="/devices/${encodeURIComponent(device.udid)}#device-config">${icon('settings')}配置</a>
      </div>
    </article>`;
}

async function load(): Promise<void> {
    try {
        const response = await fetch('/api/monitor', { cache: 'no-store' });
        if (!response.ok) throw new Error(`加载失败 (${response.status})`);
        const payload = await response.json() as MonitorPayload;
        healthDevices.textContent = `${payload.counts.online}/${payload.counts.total}`;
        navDevices.textContent = String(payload.counts.total);
        if (navTasks) navTasks.textContent = payload.counts.running ? String(payload.counts.running) : '';
        const next = payload.devices.map((device) => `${device.udid}:${device.online}:${device.disabled}:${device.account ?? ''}:${device.currentTask?.type ?? ''}:${device.currentTask?.status ?? ''}`).join('|');
        if (next === signature) return;
        signature = next;
        if (!payload.devices.length) {
            rows.innerHTML = `<div class="empty-state" style="grid-column:1/-1"><h2>还没有添加手机</h2><p>用 USB 连接并解锁手机，添加后这里会显示设备。</p><a class="btn btn-primary" href="/devices/register">${icon('plus')}添加手机</a></div>`;
            return;
        }
        rows.innerHTML = payload.devices.map(card).join('') + `<a class="add-device" href="/devices/register">${icon('plus')}<div>用 USB 连接新手机</div><span class="tiny" style="margin-top:4px">注册后会自动构建并安装 WDA</span></a>`;
    } catch (error) {
        rows.innerHTML = `<div class="empty-state" style="grid-column:1/-1">${escapeHtml(error instanceof Error ? error.message : String(error))}</div>`;
    }
}

refresh.addEventListener('click', () => void load());
void load();
timer = window.setInterval(() => { if (!document.hidden) void load(); }, 10_000);
window.addEventListener('pagehide', () => window.clearInterval(timer));
