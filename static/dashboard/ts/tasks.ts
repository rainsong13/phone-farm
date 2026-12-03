export {};

interface PostPayload {
    media?: Array<{ name: string }>;
    caption?: string;
    account?: string;
    musicMode?: string;
    musicUrl?: string;
    batchId?: string;
    destination?: string;
}
interface Schedule {
    id: string; deviceUdid: string; pluginId: string; taskType: string; status: string;
    payload: PostPayload; createdAt: string;
}
interface Execution {
    id: string; scheduleId: string | null; deviceUdid: string; pluginId: string; taskType: string;
    status: string; payload: PostPayload; scheduledFor: string; startedAt: string | null;
    finishedAt: string | null; error: string | null;
}
interface Device { udid: string; name: string; coordinateProfile?: string; connected: { modelName?: string; productType?: string } | null; }

interface Entry {
    schedule?: Schedule;
    execution?: Execution;
    payload: PostPayload;
    deviceUdid: string;
    createdAt: string;
}
interface Group { key: string; batchId?: string; createdAt: string; entries: Entry[]; }

const tbody = document.querySelector<HTMLTableSectionElement>('#task-rows')!;
const count = document.querySelector<HTMLElement>('#task-count')!;
const pager = document.querySelector<HTMLElement>('#task-pager')!;
const refresh = document.querySelector<HTMLButtonElement>('#refresh-tasks')!;
const search = document.querySelector<HTMLInputElement>('#task-search')!;
const filters = document.querySelector<HTMLElement>('#task-filters')!;
let schedules: Schedule[] = [];
let executions: Execution[] = [];
let devices: Device[] = [];
let groups: Group[] = [];
let statusFilter = new URLSearchParams(location.search).get('status') ?? '';
let query = '';
const logCache = new Map<string, string[]>();
const navTasks = document.querySelector<HTMLElement>('#nav-task-count');
const navDevices = document.querySelector<HTMLElement>('#nav-device-count');
const healthDevices = document.querySelector<HTMLElement>('#health-devices');

function icon(name: string): string {
    return `<svg class="icon" aria-hidden="true"><use href="/assets/icons.svg#i-${name}"></use></svg>`;
}
function escapeHtml(value: string): string {
    return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}
function formatTime(value: string | null | undefined): string {
    if (!value) return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    const now = new Date();
    const sameDay = date.toDateString() === now.toDateString();
    return sameDay
        ? date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
        : date.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
}
function deviceName(udid: string): string {
    const device = devices.find((entry) => entry.udid === udid);
    if (!device) return udid.slice(0, 8);
    return `${device.name}${device.connected?.modelName ? ` · ${device.connected.modelName}` : ''}`;
}
function model(udid: string): string {
    const device = devices.find((entry) => entry.udid === udid);
    if (device?.connected?.modelName) return device.connected.modelName;
    if (device?.connected?.productType) return device.connected.productType;
    const profile = device?.coordinateProfile ?? '';
    return ({ iphone8: 'iPhone 8', iphonex: 'iPhone X', iphone15pro: 'iPhone 15 Pro' } as Record<string, string>)[profile] ?? profile;
}
function musicLabel(payload: PostPayload): string {
    if (payload.musicMode === 'url') return payload.musicUrl ?? '指定音乐';
    return payload.musicMode === 'original' ? '原声' : '默认推荐';
}
function primaryStatus(entry: Entry): string {
    return entry.execution?.status ?? entry.schedule?.status ?? 'unknown';
}
function statusMeta(status: string): { label: string; cls: string } {
    switch (status) {
        case 'queued': return { label: '排队中', cls: 'warn' };
        case 'running': return { label: '运行中', cls: 'warn' };
        case 'succeeded': return { label: '已发布', cls: 'ok' };
        case 'completed': return { label: '已完成', cls: 'ok' };
        case 'failed': return { label: '失败', cls: 'bad' };
        case 'stopped': return { label: '已中断', cls: 'bad' };
        case 'cancelled': return { label: '已取消', cls: 'off' };
        case 'active': return { label: '待执行', cls: 'warn' };
        case 'paused': return { label: '已暂停', cls: 'off' };
        case 'skipped': return { label: '已跳过', cls: 'off' };
        default: return { label: status, cls: 'off' };
    }
}
function duration(entry: Entry): string {
    const execution = entry.execution;
    if (!execution) return '—';
    const start = execution.startedAt ? new Date(execution.startedAt).getTime() : undefined;
    const end = execution.finishedAt ? new Date(execution.finishedAt).getTime() : undefined;
    if (!start) return '—';
    const ms = Math.max(0, (end ?? Date.now()) - start);
    const seconds = Math.round(ms / 1000);
    if (seconds < 60) return `${seconds} 秒`;
    return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}
function statusMatches(entry: Entry): boolean {
    const status = primaryStatus(entry);
    if (!statusFilter) return true;
    if (statusFilter === 'running') return status === 'running' || status === 'queued' || status === 'active';
    if (statusFilter === 'failed') return status === 'failed' || status === 'stopped';
    if (statusFilter === 'succeeded') return status === 'succeeded' || status === 'completed';
    return true;
}

function buildGroups(): Group[] {
    const latest = new Map<string, Execution>();
    for (const execution of executions) {
        if (execution.scheduleId && !latest.has(execution.scheduleId)) latest.set(execution.scheduleId, execution);
    }
    const scheduleIds = new Set(schedules.map((schedule) => schedule.id));
    const entries: Entry[] = schedules.map((schedule) => ({
        schedule, execution: latest.get(schedule.id), payload: schedule.payload,
        deviceUdid: schedule.deviceUdid, createdAt: schedule.createdAt,
    }));
    for (const execution of executions) {
        if (execution.scheduleId && scheduleIds.has(execution.scheduleId)) continue;
        entries.push({
            execution, payload: execution.payload, deviceUdid: execution.deviceUdid,
            createdAt: execution.scheduledFor,
        });
    }
    entries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const map = new Map<string, Group>();
    for (const entry of entries) {
        const batchId = typeof entry.payload.batchId === 'string' ? entry.payload.batchId : undefined;
        const key = batchId ?? entry.schedule?.id ?? entry.execution?.id ?? entry.createdAt;
        const group = map.get(key) ?? { key, batchId, createdAt: entry.createdAt, entries: [] };
        group.entries.push(entry);
        map.set(key, group);
    }
    return [...map.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function filterGroups(): Group[] {
    const needle = query.trim().toLowerCase();
    return groups.map((group) => ({
        ...group,
        entries: group.entries.filter((entry) => {
            if (!statusMatches(entry)) return false;
            if (!needle) return true;
            const haystack = `${deviceName(entry.deviceUdid)} ${entry.payload.caption ?? ''} ${entry.payload.account ?? ''}`.toLowerCase();
            return haystack.includes(needle);
        }),
    })).filter((group) => group.entries.length > 0);
}

function render(): void {
    const visible = filterGroups();
    count.textContent = `${visible.length} 个批次`;
    const total = visible.reduce((sum, group) => sum + group.entries.length, 0);
    pager.textContent = `显示 ${visible.length} 个批次 · ${total} 台次`;
    if (!visible.length) {
        tbody.innerHTML = '<tr><td colspan="7" class="muted">没有符合条件的任务。</td></tr>';
        return;
    }
    tbody.innerHTML = visible.map((group) => {
        const succeeded = group.entries.filter((entry) => primaryStatus(entry) === 'succeeded').length;
        const failed = group.entries.filter((entry) => ['failed', 'stopped'].includes(primaryStatus(entry))).length;
        const running = group.entries.filter((entry) => ['running', 'queued'].includes(primaryStatus(entry))).length;
        const progress = group.entries.length ? Math.round((succeeded / group.entries.length) * 100) : 0;
        const summary = running ? `${running} 台运行中` : failed ? `${succeeded} 成功 · ${failed} 失败` : `${succeeded} / ${group.entries.length} 成功`;
        const rows = group.entries.map((entry) => {
            const status = statusMeta(primaryStatus(entry));
            const execution = entry.execution;
            const name = deviceName(entry.deviceUdid);
            const filename = entry.payload.media?.map((item) => item.name).join(', ') || '—';
            const caption = entry.payload.caption || '—';
            return `<tr data-entry="${escapeHtml(execution?.id ?? entry.schedule?.id ?? '')}">
              <td class="cell-time">${escapeHtml(formatTime(execution?.startedAt ?? entry.createdAt))}</td>
              <td><div class="cell-device"><span class="mini-phone">${icon('phone')}</span><div><b>${escapeHtml(name)}</b><span>${escapeHtml(model(entry.deviceUdid))}</span></div></div></td>
              <td class="cell-content"><div class="content-line">${icon('video')}<span>${escapeHtml(filename)}</span></div><div class="content-meta"><span>${escapeHtml(entry.payload.destination === 'publish' ? '公开发布' : '草稿')}</span><span>·</span><span>${escapeHtml(caption)}</span></div></td>
              <td><span class="pill acct">${escapeHtml(entry.payload.account ?? '当前账号')}</span><div class="content-meta" style="margin-top:4px"><span>${escapeHtml(musicLabel(entry.payload))}</span></div></td>
              <td class="cell-status"><span class="pill ${status.cls}" title="${escapeHtml(execution?.error ?? '')}">${status.label}</span></td>
              <td class="cell-time">${duration(entry)}</td>
              <td class="cell-actions">
                ${execution && ['queued', 'running'].includes(execution.status) ? `<button class="btn btn-sm btn-danger" data-stop="${escapeHtml(execution.id)}">停止</button>` : ''}
                ${execution && ['failed', 'stopped'].includes(execution.status) ? `<button class="btn btn-sm btn-danger" data-retry="${escapeHtml(execution.id)}">重试</button>` : ''}
                ${execution ? `<button class="btn btn-sm btn-subtle" data-log="${escapeHtml(execution.id)}">日志</button>` : ''}
              </td>
            </tr><tr class="row-expand" id="log-${escapeHtml(execution?.id ?? '')}" hidden><td colspan="7"><div class="logbox"><div class="logbar"><span class="pill ${status.cls}">${status.label}</span><span class="tiny muted">执行 ID ${escapeHtml(execution?.id ?? '')}</span></div><pre>加载日志…</pre></div></td></tr>`;
        }).join('');
        const label = group.batchId ? group.batchId.slice(0, 8) : '单条记录';
        return `<tbody>
          <tr class="batch-row"><td colspan="7"><div class="batch-inner"><b>${escapeHtml(label)}</b><span class="tiny">${escapeHtml(formatTime(group.createdAt))}</span><span class="tiny">·</span><span class="tiny">${group.entries.length} 台设备</span><span class="bar"><span class="tiny" style="color:${failed ? 'var(--bad)' : running ? 'var(--warn)' : 'var(--ok)'}">${escapeHtml(summary)}</span><span class="mini"><i style="width:${progress}%${failed ? ';background:var(--bad)' : ''}"></i></span></span></div></td></tr>
          ${rows}
        </tbody>`;
    }).join('');
}

async function load(): Promise<void> {
    refresh.disabled = true;
    try {
        const [scheduleData, executionData, deviceData] = await Promise.all([
            fetch('/api/schedules').then((response) => response.json() as Promise<{ schedules: Schedule[] }>),
            fetch('/api/executions').then((response) => response.json() as Promise<{ executions: Execution[] }>),
            fetch('/api/devices').then((response) => response.json() as Promise<Device[]>),
        ]);
        schedules = scheduleData.schedules.filter((schedule) => schedule.pluginId === 'com.git-agni.tiktok' && schedule.taskType === 'post');
        executions = executionData.executions.filter((execution) => execution.pluginId === 'com.git-agni.tiktok' && execution.taskType === 'post');
        devices = deviceData;
        groups = buildGroups();
        if (navTasks) navTasks.textContent = String(groups.length);
        for (const button of filters.querySelectorAll<HTMLButtonElement>('.chip')) button.classList.toggle('on', (button.dataset.status ?? '') === statusFilter);
        if (navDevices) navDevices.textContent = String(devices.length);
        if (healthDevices) healthDevices.textContent = `${devices.filter((device) => device.connected).length}/${devices.length}`;
        render();
    } catch (error) {
        tbody.innerHTML = `<tr><td colspan="7" class="muted">${escapeHtml(error instanceof Error ? error.message : String(error))}</td></tr>`;
    } finally {
        refresh.disabled = false;
    }
}

async function showLog(id: string, row: HTMLElement): Promise<void> {
    const target = document.querySelector<HTMLElement>(`#log-${CSS.escape(id)}`);
    if (!target) return;
    target.hidden = !target.hidden;
    row.textContent = target.hidden ? '日志' : '收起';
    if (target.hidden || target.dataset.loaded === '1') return;
    const pre = target.querySelector('pre');
    if (!pre) return;
    try {
        const data = await fetch(`/api/executions/${encodeURIComponent(id)}`).then((response) => response.json() as Promise<{ logs?: string[] }>);
        pre.textContent = data.logs?.length ? data.logs.join('\n') : '暂无日志。';
        target.dataset.loaded = '1';
        logCache.set(id, data.logs ?? []);
    } catch (error) {
        pre.textContent = error instanceof Error ? error.message : String(error);
    }
}

async function action(id: string, kind: 'stop' | 'retry'): Promise<void> {
    await fetch(`/api/executions/${encodeURIComponent(id)}/${kind}`, { method: 'POST' });
    await load();
}

tbody.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    const logButton = target.closest<HTMLButtonElement>('[data-log]');
    if (logButton) { void showLog(logButton.dataset.log ?? '', logButton); return; }
    const stopButton = target.closest<HTMLButtonElement>('[data-stop]');
    if (stopButton) { stopButton.disabled = true; void action(stopButton.dataset.stop ?? '', 'stop').catch(() => { stopButton.disabled = false; }); return; }
    const retryButton = target.closest<HTMLButtonElement>('[data-retry]');
    if (retryButton) { retryButton.disabled = true; void action(retryButton.dataset.retry ?? '', 'retry').catch(() => { retryButton.disabled = false; }); }
});

filters.addEventListener('click', (event) => {
    const chip = (event.target as HTMLElement).closest<HTMLButtonElement>('.chip');
    if (!chip || chip.tagName !== 'BUTTON' || !chip.classList.contains('chip')) return;
    for (const button of filters.querySelectorAll<HTMLButtonElement>('.chip')) button.classList.toggle('on', button === chip);
    statusFilter = chip.dataset.status ?? '';
    render();
});
search.addEventListener('input', () => { query = search.value; render(); });
refresh.addEventListener('click', () => void load());
void load();
window.setInterval(() => { if (!document.hidden) void load(); }, 10_000);
