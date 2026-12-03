export function diagnoseWdaLaunchFailure(output: string): string | undefined {
    if (/Developer Mode.*disabled|enable Developer Mode|requires Developer Mode/i.test(output)) {
        return '请在手机的“设置 → 隐私与安全性”中开启开发者模式，重启后再次确认开启';
    }
    if (/not paired|pairing.*failed|trust.*computer|InvalidHostID/i.test(output)) {
        return '请解锁手机、重新连接 USB，并在 Mac 和手机上确认信任此电脑';
    }
    if (/invalid code signature|profile has not been explicitly trusted by the user/i.test(output)) {
        return '请在手机的“设置 → 通用 → VPN 与设备管理”中信任 WebDriverAgent 开发者描述文件';
    }
    if (/Unlock .+ to Continue|device is locked/i.test(output)) {
        return '请解锁手机后继续启动 WDA';
    }
    if (/license agreement|requires that you accept/i.test(output)) {
        return '请接受当前 Apple 开发者许可协议，然后重新准备 WDA';
    }
    if (/No profiles for|provisioning profile|does not include the selected device/i.test(output)) {
        return '请将此设备注册到已配置的 Apple 开发者团队，并更新 WDA 描述文件';
    }
    if (/No signing certificate|signing certificate.*not found|requires a development team/i.test(output)) {
        return '请在 Xcode“设置 → 账户”中登录，并安装 Apple Development 签名证书';
    }
    if (/iOS .* is not installed|platform.*not installed|Ineligible destinations/i.test(output)) {
        return '请在 Xcode“设置 → 组件”中安装对应的 iOS 平台支持';
    }
    if (/Executable Path is a Directory|Failed to install or launch the test runner/i.test(output)) {
        return 'WDA 构建文件已过期或损坏；请重新运行 `npm run wda:prepare`。'
            + '如果仍生成空的 .app，请先删除 WebDriverAgentRunner 的 DerivedData 文件夹';
    }
    return;
}

export function wdaUnavailableTooLong({
    now,
    launchedAt,
    lastReadyAt,
    timeoutMs,
}: {
    now: number;
    launchedAt: number;
    lastReadyAt?: number;
    timeoutMs: number;
}): boolean {
    return now - (lastReadyAt ?? launchedAt) > timeoutMs;
}
