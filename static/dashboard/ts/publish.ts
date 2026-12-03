export {};

interface TaskBrief {
    type: string;
    status: string;
}

interface MonitorDevice {
    udid: string;
    name: string;
    model: string;
    online: boolean;
    disabled: boolean;
    account?: string;
    currentTask?: TaskBrief | null;
}

interface MonitorPayload {
    devices: MonitorDevice[];
}

const form = document.querySelector<HTMLFormElement>('#batch-post-form')!;
const videoInput = document.querySelector<HTMLInputElement>('#post-video')!;
const captionInput = document.querySelector<HTMLTextAreaElement>('#post-caption')!;
const captionCount = document.querySelector<HTMLElement>('#caption-count')!;
const musicSelect = document.querySelector<HTMLSelectElement>('#post-music')!;
const musicField = document.querySelector<HTMLElement>('#music-url-field')!;
const musicUrl = document.querySelector<HTMLInputElement>('#post-music-url')!;
const deviceOptions = document.querySelector<HTMLElement>('#publish-devices')!;
const pickSummary = document.querySelector<HTMLElement>('#publish-pick-summary')!;
const result = document.querySelector<HTMLElement>('#batch-result')!;
const submit = document.querySelector<HTMLButtonElement>('#submit-batch')!;
const refresh = document.querySelector<HTMLButtonElement>('#refresh-publish-devices')!;
const confirm = document.querySelector<HTMLInputElement>('#publish-confirm')!;
const fileMeta = document.querySelector<HTMLElement>('#publish-file-meta')!;
const fileStat = document.querySelector<HTMLElement>('#publish-file-stat')!;
const musicStat = document.querySelector<HTMLElement>('#publish-music-stat')!;
const selectedList = document.querySelector<HTMLElement>('#publish-selected')!;
const countLabel = document.querySelector<HTMLElement>('#publish-count')!;
const summary = document.querySelector<HTMLElement>('#publish-summary')!;
const checkOnline = document.querySelector<HTMLElement>('#publish-check-online')!;
const checkBusy = document.querySelector<HTMLElement>('#publish-check-busy')!;
const selected = new Set<string>();
const navDevices = document.querySelector<HTMLElement>('#nav-device-count');
const navTasks = document.querySelector<HTMLElement>('#nav-task-count');
const healthDevices = document.querySelector<HTMLElement>('#health-devices');
let devices: MonitorDevice[] = [];
let posting = false;

function escapeHtml(value: string): string {
    return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function icon(name: string): string {
    return `<svg class="icon" aria-hidden="true"><use href="/assets/icons.svg#i-${name}"></use></svg>`;
}

async function json<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url, init);
    const body = await response.json().catch(() => ({})) as T & { error?: string };
    if (!response.ok) throw new Error(body.error ?? `请求失败 (${response.status})`);
    return body;
}

function selectable(device: MonitorDevice): boolean {
    return device.online && !device.disabled && !device.currentTask;
}

function deviceLabel(device: MonitorDevice): string {
    return `${device.name} · ${device.model || '未知机型'} · ${device.account ?? '使用手机当前登录账号'}`;
}

function renderPicker(): void {
    if (!devices.length) {
        deviceOptions.textContent = '暂无手机。请先添加手机。';
        return;
    }
    const available = devices.filter(selectable);
    deviceOptions.replaceChildren(...devices.map((device) => {
        const label = document.createElement('label');
        label.className = `pick${selectable(device) ? '' : ' offline'}`;
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.value = device.udid;
        checkbox.checked = selected.has(device.udid);
        checkbox.disabled = !selectable(device);
        checkbox.addEventListener('change', () => {
            if (checkbox.checked) selected.add(device.udid);
            else selected.delete(device.udid);
            updateSummary();
        });
        const body = document.createElement('div');
        body.className = 'pick-body';
        const name = document.createElement('b');
        name.textContent = `${device.name}${device.account ? ` · ${device.account}` : ''}`;
        const meta = document.createElement('div');
        meta.className = 'pick-meta';
        const model = document.createElement('span');
        model.textContent = device.model || '未知机型';
        meta.append(model);
        if (device.currentTask) {
            const task = document.createElement('span');
            task.className = 'pill warn';
            task.textContent = device.currentTask.type === 'autoscroll' ? '刷视频中' : '任务中';
            meta.append(task);
        }
        body.append(name, meta);
        const status = document.createElement('span');
        status.className = 'status';
        status.style.color = selectable(device) ? 'var(--ok)' : 'var(--text-3)';
        status.textContent = device.disabled ? '停用' : device.online ? (device.currentTask ? '占用' : '在线') : '离线';
        label.append(checkbox, body, status);
        return label;
    }));
    pickSummary.textContent = available.length ? `已选 ${selected.size} 台 · 可选 ${available.length} 台` : '暂无可用设备';
    checkOnline.textContent = String(available.length);
    checkBusy.textContent = devices.some((device) => device.currentTask) ? `${devices.filter((device) => device.currentTask).length} 台任务中` : '无';
}

function updateSummary(): void {
    const chosen = devices.filter((device) => selected.has(device.udid) && selectable(device));
    countLabel.textContent = `${chosen.length} 台`;
    summary.innerHTML = `<span class="dot ${chosen.length ? 'ok' : ''}"></span><b>${chosen.length} 台</b>设备 · 公开`;
    pickSummary.textContent = devices.filter(selectable).length ? `已选 ${chosen.length} 台 · 可选 ${devices.filter(selectable).length} 台` : '暂无可用设备';
    if (!chosen.length) {
        selectedList.innerHTML = '<p class="tiny muted">尚未选择设备</p>';
        return;
    }
    selectedList.innerHTML = chosen.map((device) => `<div class="selected">
        <div class="avatar">${escapeHtml(device.name.slice(0, 2))}</div>
        <div class="selected-body"><b>${escapeHtml(device.name)}</b><span>${escapeHtml(device.account ?? '当前登录账号')} · 在线</span></div>
        <button class="x" type="button" data-remove="${escapeHtml(device.udid)}" aria-label="移除">${icon('x')}</button>
    </div>`).join('');
    for (const button of selectedList.querySelectorAll<HTMLButtonElement>('[data-remove]')) {
        button.addEventListener('click', () => {
            selected.delete(button.dataset.remove ?? '');
            const checkbox = deviceOptions.querySelector<HTMLInputElement>(`input[value="${CSS.escape(button.dataset.remove ?? '')}"]`);
            if (checkbox) checkbox.checked = false;
            updateSummary();
        });
    }
}

async function loadDevices(): Promise<void> {
    try {
        const payload = await json<MonitorPayload>('/api/monitor');
        devices = payload.devices;
        if (navDevices) navDevices.textContent = String(devices.length);
        if (navTasks) navTasks.textContent = '';
        if (healthDevices) healthDevices.textContent = String(devices.filter((device) => device.online && !device.disabled).length) + '/' + devices.length;
        for (const udid of [...selected]) {
            if (!devices.some((device) => device.udid === udid && selectable(device))) selected.delete(udid);
        }
        renderPicker();
        updateSummary();
    } catch (error) {
        deviceOptions.textContent = error instanceof Error ? error.message : String(error);
    }
}

function updateMusicField(): void {
    const custom = musicSelect.value === 'url';
    musicField.hidden = !custom;
    musicUrl.disabled = !custom;
    musicUrl.required = custom;
    musicStat.textContent = custom ? '指定链接' : musicSelect.value === 'original' ? '保留原声' : '默认推荐';
}

videoInput.addEventListener('change', () => {
    const file = videoInput.files?.[0];
    if (!file) {
        fileMeta.hidden = true;
        fileStat.textContent = '未选择';
        return;
    }
    fileMeta.hidden = false;
    fileMeta.textContent = `${file.name} · ${(file.size / 1024 / 1024).toFixed(1)} MB`;
    fileStat.textContent = `${(file.size / 1024 / 1024).toFixed(1)} MB`;
});

captionInput.addEventListener('input', () => {
    captionCount.textContent = `${captionInput.value.length} / 2200`;
});
musicSelect.addEventListener('change', updateMusicField);

form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (posting) return;
    const chosen = devices.filter((device) => selected.has(device.udid) && selectable(device));
    if (!chosen.length) { result.textContent = '请至少选择一台在线手机。'; return; }
    const video = videoInput.files?.[0];
    if (!video || !video.type.startsWith('video/')) { result.textContent = '请选择视频文件。'; return; }
    const caption = captionInput.value.trim();
    if (!caption) { result.textContent = '请填写文案。'; return; }
    if (!confirm.checked) { result.textContent = '请确认公开发布。'; return; }

    posting = true;
    submit.disabled = true;
    const batchId = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const failed: string[] = [];
    let succeeded = 0;
    try {
        for (const [index, device] of chosen.entries()) {
            result.textContent = `正在提交 ${index + 1}/${chosen.length}：${device.name}`;
            const body = new FormData();
            body.append('media', video, video.name);
            body.append('destination', 'publish');
            body.append('caption', caption);
            body.append('musicMode', musicSelect.value);
            body.append('batchId', batchId);
            if (musicSelect.value === 'url') body.append('musicUrl', musicUrl.value.trim());
            if (device.account) body.append('account', device.account);
            try {
                await json(`/api/devices/${encodeURIComponent(device.udid)}/posts`, { method: 'POST', body });
                succeeded += 1;
            } catch (error) {
                failed.push(`${device.name}: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
        result.textContent = `已提交 ${succeeded}/${chosen.length} 台。${failed.length ? `失败：${failed.join('；')}` : '可在任务页查看进度。'}`;
        if (succeeded) {
            form.reset();
            selected.clear();
            captionCount.textContent = '0 / 2200';
            fileMeta.hidden = true;
            fileStat.textContent = '未选择';
            musicField.hidden = true;
            musicUrl.disabled = true;
            updateMusicField();
            await loadDevices();
        }
    } finally {
        posting = false;
        submit.disabled = false;
    }
});

refresh.addEventListener('click', () => void loadDevices());
updateMusicField();
void loadDevices();
