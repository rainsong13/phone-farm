export {};

interface AutoScrollState {
    status: 'idle' | 'queued' | 'running' | 'succeeded' | 'failed' | 'stopped' | 'cancelled';
    id?: string;
    durationMinutes?: number;
    openTikTok?: boolean;
    startedAt?: string | null;
    finishedAt?: string | null;
    swipeCount?: number;
    nextSwipeAt?: string | null;
    error?: string | null;
}

const card = document.querySelector<HTMLElement>('#autoscroll-card')!;
const duration = document.querySelector<HTMLInputElement>('#autoscroll-duration')!;
const openTikTok = document.querySelector<HTMLInputElement>('#autoscroll-open-tiktok')!;
const presets = document.querySelector<HTMLElement>('#autoscroll-presets')!;
const startButton = document.querySelector<HTMLButtonElement>('#autoscroll-start')!;
const stopButton = document.querySelector<HTMLButtonElement>('#autoscroll-stop')!;
const statePill = document.querySelector<HTMLElement>('#autoscroll-state')!;
const result = document.querySelector<HTMLElement>('#autoscroll-result')!;
const progressWrap = document.querySelector<HTMLElement>('#autoscroll-progress-wrap')!;
const progressBar = document.querySelector<HTMLElement>('#autoscroll-progress-bar')!;
const elapsedText = document.querySelector<HTMLElement>('#autoscroll-elapsed')!;
const swipesText = document.querySelector<HTMLElement>('#autoscroll-swipes')!;
const udid = decodeURIComponent(location.pathname.split('/').filter(Boolean).at(-1) ?? '');
let current: AutoScrollState = { status: 'idle' };
let poll: number | undefined;
let starting = false;
let stopping = false;
let ticker: number | undefined;

function validMinutes(): number | undefined {
    const value = Number(duration.value);
    return Number.isInteger(value) && value >= 1 && value <= 180 ? value : undefined;
}
function friendlyError(message: string | null | undefined): string {
    const text = message ?? '';
    if (/still locked after entering the passcode/i.test(text)) return '解锁失败：请检查设备密码或触控校准';
    if (/IOS_PASSCODE is not configured/i.test(text)) return '未配置解锁密码，请先在设备配置中设置';
    if (/Device is locked; autoscroll stopped/i.test(text)) return '手机已锁定，自动刷视频已停止';
    if (/busy with a/i.test(text)) return '设备正在执行其他任务，请稍后再试';
    if (/is offline/i.test(text)) return '设备离线，请先连接手机';
    if (/disconnected/i.test(text)) return '设备已断开，请先重新连接';
    return text || '操作失败';
}
function formatClock(seconds: number): string {
    const value = Math.max(0, Math.floor(seconds));
    return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}
function setState(label: string, cls: string): void {
    statePill.className = `pill ${cls}`;
    statePill.textContent = label;
}
function setActive(active: boolean): void {
    document.body.classList.toggle('autoscroll-active', active);
    startButton.disabled = active || !validMinutes();
    stopButton.hidden = !active;
    progressWrap.hidden = !active;
    duration.disabled = active;
    openTikTok.disabled = active;
    for (const button of presets.querySelectorAll<HTMLButtonElement>('button')) button.disabled = active;
}
function updateDurationState(): void {
    const active = current.status === 'queued' || current.status === 'running';
    startButton.disabled = active || starting || !validMinutes();
    for (const button of presets.querySelectorAll<HTMLButtonElement>('button')) {
        button.classList.toggle('on', Number(button.dataset.minutes) === validMinutes());
    }
}
function renderProgress(): void {
    if (current.status === 'queued' || current.status === 'running') {
        if (!current.startedAt) {
            elapsedText.textContent = current.status === 'queued' ? '等待队列…' : '正在启动…';
            progressBar.style.width = '0%';
        } else {
            const started = new Date(current.startedAt).getTime();
            const total = (current.durationMinutes ?? 0) * 60_000;
            const passed = Math.max(0, Date.now() - started);
            const ratio = total ? Math.min(1, passed / total) : 0;
            progressBar.style.width = `${Math.round(ratio * 100)}%`;
            elapsedText.textContent = `${formatClock(passed / 1000)} / ${formatClock(total / 1000)}`;
        }
        const count = current.swipeCount ?? 0;
        const next = current.nextSwipeAt ? Math.max(0, Math.round((new Date(current.nextSwipeAt).getTime() - Date.now()) / 1000)) : undefined;
        swipesText.textContent = `已滑动 ${count} 次${next !== undefined ? ` · 下次约 ${next} 秒后` : ''}`;
    }
}
function render(next: AutoScrollState): void {
    current = next;
    const active = next.status === 'queued' || next.status === 'running';
    setActive(active);
    if (next.durationMinutes && document.activeElement !== duration) duration.value = String(next.durationMinutes);
    if (active && next.openTikTok !== undefined) openTikTok.checked = next.openTikTok;
    if (next.status === 'queued') {
        setState('排队中', 'warn');
        result.textContent = '任务已排队，等待 worker 领取。';
    } else if (next.status === 'running') {
        setState('运行中', 'warn');
        result.textContent = '自动刷视频进行中；手动操作已锁定。';
    } else if (next.status === 'succeeded') {
        setState('已完成', 'ok');
        result.textContent = `已完成 · ${next.durationMinutes ?? '—'} 分钟${next.swipeCount ? ` · 共滑动 ${next.swipeCount} 次` : ''}`;
    } else if (next.status === 'failed') {
        setState('已中断', 'bad');
        result.textContent = `已中断：${friendlyError(next.error)}`;
    } else if (next.status === 'stopped') {
        setState('已停止', 'off');
        result.textContent = `已停止${next.swipeCount ? ` · 共滑动 ${next.swipeCount} 次` : ''}`;
    } else if (next.status === 'cancelled') {
        setState('已取消', 'off');
        result.textContent = '排队任务已取消。';
    } else {
        setState('空闲', 'off');
        result.textContent = '';
    }
    if (next.status !== 'queued' && next.status !== 'running') {
        progressWrap.hidden = true;
        stopButton.hidden = true;
    }
    renderProgress();
    updateDurationState();
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url, init);
    const body = await response.json().catch(() => ({})) as T & { error?: string };
    if (!response.ok) throw new Error(body.error ?? `请求失败 (${response.status})`);
    return body;
}

async function pollCurrent(): Promise<void> {
    window.clearTimeout(poll);
    try {
        const state = await request<AutoScrollState>(`/api/devices/${encodeURIComponent(udid)}/autoscroll/current`, { cache: 'no-store' });
        render(state);
        if (state.status === 'queued' || state.status === 'running') {
            poll = window.setTimeout(() => void pollCurrent(), 2_000);
        }
    } catch (error) {
        result.textContent = friendlyError(error instanceof Error ? error.message : String(error));
        poll = window.setTimeout(() => void pollCurrent(), 5_000);
    }
}

async function start(): Promise<void> {
    const minutes = validMinutes();
    if (!minutes || starting) return;
    const shouldOpenTikTok = openTikTok.checked;
    starting = true;
    startButton.disabled = true;
    result.textContent = '正在创建任务…';
    try {
        const response = await request<{ executionId?: string; id?: string; scheduleId?: string; status?: string }>(
            `/api/devices/${encodeURIComponent(udid)}/autoscroll`,
            { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ durationMinutes: minutes, openTikTok: shouldOpenTikTok }) },
        );
        if (response.executionId || response.id) current = { ...current, id: response.executionId ?? response.id, status: 'queued', durationMinutes: minutes, openTikTok: shouldOpenTikTok };
        await pollCurrent();
    } catch (error) {
        result.textContent = friendlyError(error instanceof Error ? error.message : String(error));
    } finally {
        starting = false;
        updateDurationState();
    }
}

async function stop(): Promise<void> {
    if (!current.id || stopping) return;
    stopping = true;
    stopButton.disabled = true;
    result.textContent = '正在停止…';
    try {
        await request(`/api/executions/${encodeURIComponent(current.id)}/stop`, { method: 'POST' });
        await pollCurrent();
    } catch (error) {
        result.textContent = friendlyError(error instanceof Error ? error.message : String(error));
    } finally {
        stopping = false;
        stopButton.disabled = false;
    }
}

duration.addEventListener('input', updateDurationState);
presets.addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-minutes]');
    if (!button || button.disabled) return;
    duration.value = button.dataset.minutes ?? '';
    updateDurationState();
});
startButton.addEventListener('click', () => void start());
stopButton.addEventListener('click', () => void stop());

updateDurationState();
ticker = window.setInterval(() => { if (current.status === 'running') renderProgress(); }, 1_000);
void pollCurrent();
window.addEventListener('pagehide', () => {
    window.clearTimeout(poll);
    if (ticker) window.clearInterval(ticker);
});
