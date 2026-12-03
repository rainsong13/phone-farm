export {};

interface TaskBrief {
    type: string;
    status: string;
    startedAt?: string | null;
    finishedAt?: string | null;
}

interface MonitorDevice {
    udid: string;
    name: string;
    model: string;
    online: boolean;
    disabled: boolean;
    account?: string;
    currentTask?: TaskBrief | null;
    lastTask?: TaskBrief | null;
}

interface MonitorPayload {
    devices: MonitorDevice[];
    counts: { total: number; online: number; running: number; publishedToday: number; failedToday: number };
    updatedAt: string;
}

const wall = document.querySelector<HTMLElement>('#wall')!;
const empty = document.querySelector<HTMLElement>('#monitor-empty')!;
const pauseButton = document.querySelector<HTMLButtonElement>('#toggle-streams')!;
const refreshButton = document.querySelector<HTMLButtonElement>('#refresh-monitor')!;
const statOnline = document.querySelector<HTMLElement>('#stat-online')!;
const statTotal = document.querySelector<HTMLElement>('#stat-total')!;
const statRunning = document.querySelector<HTMLElement>('#stat-running')!;
const statPublished = document.querySelector<HTMLElement>('#stat-published')!;
const statFailed = document.querySelector<HTMLElement>('#stat-failed')!;
const statStreams = document.querySelector<HTMLElement>('#stat-streams')!;
const envStatus = document.querySelector<HTMLElement>('#env-status')!;
const healthDevices = document.querySelector<HTMLElement>('#health-devices')!;
const healthQueue = document.querySelector<HTMLElement>('#health-queue')!;
const navDevices = document.querySelector<HTMLElement>('#nav-device-count');
const navTasks = document.querySelector<HTMLElement>('#nav-task-count');
const MAX_STREAMS = 6;

let devices: MonitorDevice[] = [];
let paused = false;
let signature = '';
let pageVisible = !document.hidden;
let pollTimer: number | undefined;
const activeStreams = new Set<string>();
const visibleCards = new Set<string>();
const streamTimers = new Map<string, number>();
let observer: IntersectionObserver | undefined;

function icon(name: string): string {
    return `<svg class="icon" aria-hidden="true"><use href="/assets/icons.svg#i-${name}"></use></svg>`;
}

function escapeHtml(value: string): string {
    return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function formatTime(value: string | null | undefined): string {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function currentLabel(task: TaskBrief | null | undefined): string {
    if (!task) return '';
    const queued = task.status === 'queued';
    if (task.type === 'autoscroll') return queued ? '刷视频排队中' : '刷视频中';
    if (task.type === 'post') return queued ? '发布排队中' : '发布中';
    return queued ? '排队中' : '运行中';
}

function lastLabel(task: TaskBrief | null | undefined): string {
    if (!task) return '—';
    const date = task.finishedAt ? new Date(task.finishedAt) : undefined;
    const stamp = date && !Number.isNaN(date.getTime())
        ? (date.toDateString() === new Date().toDateString()
            ? formatTime(task.finishedAt)
            : date.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' }))
        : '';
    const status = task.status === 'succeeded' ? '已完成' : task.status === 'failed' ? '失败'
        : task.status === 'stopped' ? '已停止' : task.status === 'cancelled' ? '已取消' : task.status;
    return `${stamp ? `${stamp} ` : ''}${status}`;
}

function cardMarkup(device: MonitorDevice): string {
    const online = device.online && !device.disabled;
    const task = device.currentTask;
    const taskText = currentLabel(task);
    const account = device.account ?? '未配置';
    return `<article class="wall-card${online ? '' : ' offline'}" data-udid="${encodeURIComponent(device.udid)}" data-online="${online ? '1' : '0'}" tabindex="0" role="link" aria-label="打开 ${escapeHtml(device.name)}">
      <div class="wall-head">
        <span class="dot${online ? ' ok' : ''}"></span>
        <div class="wall-id"><b>${escapeHtml(device.name)}</b><span>${escapeHtml(device.model || '未知机型')}${device.account ? ` · ${escapeHtml(device.account)}` : ''}</span></div>
        <span class="wall-state${online ? ' ok' : ''}">${device.disabled ? '已停用' : online ? '在线' : '离线'}</span>
      </div>
      <div class="wall-screen">
        <div class="mirror">
          <img class="wall-img" alt="${escapeHtml(device.name)} 实时画面" hidden>
          <div class="wall-placeholder">${online ? '正在连接画面…' : '离线'}</div>
          <span class="live-badge" data-badge>${online ? '<span class="dot ok"></span>实时' : '离线'}</span>
          ${taskText ? `<div class="run-badge"><span class="run-spin"></span>${escapeHtml(taskText)}</div>` : ''}
        </div>
        ${online ? '' : '<div class="offline-cover">离线<span>等待设备重新连接</span></div>'}
      </div>
      <div class="wall-foot">
        <span class="pill acct">${escapeHtml(account)}</span>
        <span class="wall-last">${escapeHtml(lastLabel(device.lastTask))}</span>
        ${icon('chev-r')}
      </div>
    </article>`;
}

function setStreamState(deviceUdid: string, text: string, ok: boolean): void {
    const card = wall.querySelector<HTMLElement>(`[data-udid="${CSS.escape(deviceUdid)}"]`);
    const badge = card?.querySelector<HTMLElement>('[data-badge]');
    if (badge) badge.innerHTML = ok ? `<span class="dot ok"></span>${escapeHtml(text)}` : escapeHtml(text);
}

function stopFallback(udid: string): void {
    const timer = streamTimers.get(udid);
    if (timer !== undefined) window.clearInterval(timer);
    streamTimers.delete(udid);
}

function startFallback(udid: string, card: HTMLElement): void {
    stopFallback(udid);
    const img = card.querySelector<HTMLImageElement>('.wall-img');
    if (!img) return;
    const update = () => {
        img.hidden = false;
        img.src = `/api/devices/${encodeURIComponent(udid)}/remote/screenshot?t=${Date.now()}`;
        card.querySelector<HTMLElement>('.wall-placeholder')?.remove();
        setStreamState(udid, '截图', false);
    };
    update();
    streamTimers.set(udid, window.setInterval(update, 3_000));
}

function startStream(udid: string): void {
    const card = wall.querySelector<HTMLElement>(`[data-udid="${CSS.escape(udid)}"]`);
    if (!card || activeStreams.has(udid) || activeStreams.size >= MAX_STREAMS || paused || !pageVisible) return;
    const img = card.querySelector<HTMLImageElement>('.wall-img');
    if (!img) return;
    activeStreams.add(udid);
    img.hidden = false;
    img.onload = () => {
        if (!streamTimers.has(udid)) setStreamState(udid, '实时', true);
    };
    img.onerror = () => {
        img.onerror = null;
        startFallback(udid, card);
    };
    img.src = `/api/devices/${encodeURIComponent(udid)}/remote/stream?t=${Date.now()}`;
    card.querySelector<HTMLElement>('.wall-placeholder')?.remove();
    setStreamState(udid, '连接中…', false);
    updateStreamStat();
}

function stopStream(udid: string, reason = '已暂停'): void {
    const card = wall.querySelector<HTMLElement>(`[data-udid="${CSS.escape(udid)}"]`);
    const img = card?.querySelector<HTMLImageElement>('.wall-img');
    if (img) {
        img.onerror = null;
        img.onload = null;
        img.removeAttribute('src');
        img.hidden = true;
    }
    stopFallback(udid);
    activeStreams.delete(udid);
    if (card && card.dataset.online === '1') {
        setStreamState(udid, reason, false);
        let placeholder = card.querySelector<HTMLElement>('.wall-placeholder');
        if (!placeholder) {
            placeholder = document.createElement('div');
            placeholder.className = 'wall-placeholder';
            card.querySelector('.mirror')?.append(placeholder);
        }
        placeholder.textContent = reason;
    }
    updateStreamStat();
}

function syncStreams(): void {
    for (const udid of [...activeStreams]) {
        if (paused || !pageVisible || !visibleCards.has(udid)) stopStream(udid, paused ? '已暂停' : '已离开视口');
    }
    if (paused || !pageVisible) return;
    for (const udid of visibleCards) {
        if (activeStreams.size >= MAX_STREAMS) break;
        if (!activeStreams.has(udid)) {
            const card = wall.querySelector<HTMLElement>(`[data-udid="${CSS.escape(udid)}"]`);
            if (card?.dataset.online === '1') startStream(udid);
        }
    }
    updateStreamStat();
}

function updateStreamStat(): void {
    const online = devices.filter((device) => device.online && !device.disabled).length;
    const now = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    statStreams.innerHTML = paused
        ? `<span class="dot"></span><span>投屏已暂停 · ${online} 台在线</span>`
        : `<span class="dot ${activeStreams.size ? 'ok' : ''}"></span><span>投屏 ${activeStreams.size} / ${online} · 更新于 ${now}</span>`;
}

function observeCards(): void {
    observer?.disconnect();
    visibleCards.clear();
    observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
            const card = entry.target as HTMLElement;
            const udid = decodeURIComponent(card.dataset.udid ?? '');
            if (entry.isIntersecting) visibleCards.add(udid);
            else visibleCards.delete(udid);
        }
        syncStreams();
    }, { rootMargin: '140px 0px', threshold: 0.01 });
    for (const card of wall.querySelectorAll<HTMLElement>('.wall-card')) observer.observe(card);
}

function render(payload: MonitorPayload): void {
    devices = payload.devices;
    statOnline.textContent = String(payload.counts.online);
    statTotal.textContent = String(payload.counts.total);
    statRunning.textContent = String(payload.counts.running);
    statPublished.textContent = String(payload.counts.publishedToday);
    statFailed.textContent = String(payload.counts.failedToday);
    envStatus.innerHTML = `<span class="dot ${payload.counts.online ? 'ok' : ''}"></span>${payload.counts.online} 台在线${payload.counts.running ? ` · ${payload.counts.running} 个任务运行中` : ''}`;
    healthDevices.textContent = `${payload.counts.online}/${payload.counts.total}`;
    healthQueue.textContent = payload.counts.running ? `${payload.counts.running} 个运行中` : '空闲';
    if (navDevices) navDevices.textContent = String(payload.counts.total);
    if (navTasks) navTasks.textContent = payload.counts.running ? String(payload.counts.running) : '';

    const nextSignature = devices.map((device) => `${device.udid}:${device.name}:${device.model}:${device.online}:${device.disabled}:${device.account ?? ''}:${device.currentTask?.type ?? ''}:${device.currentTask?.status ?? ''}:${device.lastTask?.status ?? ''}:${device.lastTask?.finishedAt ?? ''}`).join('|');
    empty.hidden = devices.length > 0;
    if (!devices.length) {
        wall.replaceChildren();
        wall.hidden = true;
        updateStreamStat();
        return;
    }
    wall.hidden = false;
    if (nextSignature !== signature) {
        for (const udid of [...activeStreams]) stopStream(udid, '已暂停');
        signature = nextSignature;
        wall.innerHTML = devices.map(cardMarkup).join('');
        for (const card of wall.querySelectorAll<HTMLElement>('.wall-card')) {
            const udid = decodeURIComponent(card.dataset.udid ?? '');
            card.addEventListener('click', () => { location.href = `/devices/${encodeURIComponent(udid)}`; });
            card.addEventListener('keydown', (event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    location.href = `/devices/${encodeURIComponent(udid)}`;
                }
            });
        }
        observeCards();
        syncStreams();
    } else {
        updateStreamStat();
    }
}

async function load(force = false): Promise<void> {
    try {
        const response = await fetch('/api/monitor', { cache: 'no-store' });
        if (!response.ok) throw new Error(`加载失败 (${response.status})`);
        render(await response.json() as MonitorPayload);
        if (force) syncStreams();
    } catch (error) {
        statStreams.innerHTML = `<span class="dot bad"></span><span>${escapeHtml(error instanceof Error ? error.message : String(error))}</span>`;
    }
}

function schedulePoll(): void {
    window.clearTimeout(pollTimer);
    pollTimer = window.setTimeout(async () => {
        if (pageVisible) await load();
        schedulePoll();
    }, 5_000);
}

pauseButton.addEventListener('click', () => {
    paused = !paused;
    wall.classList.toggle('paused', paused);
    pauseButton.querySelector('span')!.textContent = paused ? '恢复全部' : '全部暂停';
    pauseButton.querySelector('use')!.setAttribute('href', paused ? '/assets/icons.svg#i-play' : '/assets/icons.svg#i-stop');
    syncStreams();
});
refreshButton.addEventListener('click', () => void load(true));

document.addEventListener('visibilitychange', () => {
    pageVisible = !document.hidden;
    syncStreams();
});
window.addEventListener('pagehide', () => {
    for (const udid of [...activeStreams]) stopStream(udid, '已暂停');
});

void load();
schedulePoll();
