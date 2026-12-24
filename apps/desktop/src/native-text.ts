import type { DesktopBackendUpdateState } from "@t3tools/contracts";

const chinese = {
  "Cox could not stop its backend": "Cox 无法停止本地后端",
  "Update the client first; Cox will be checked again after relaunch.":
    "需要先更新客户端，重新启动后将再次检查 Cox 更新。",
  "Check for updates": "检查更新",
  "Copy Email Address": "复制电子邮件地址",
  "Automatic update checks": "自动检查更新",
  "Software updates": "软件更新",
  "Software updates are available.": "发现可用更新。",
  "Updates are ready. Install when your tasks are finished.": "更新已就绪，请在任务结束后安装。",
  "The client and Cox are up to date.": "客户端和 Cox 均已是最新版本。",
  "Could not finish updating. Check for updates again.": "更新未能完成，请重新检查更新。",
  "Restart and install updates?": "重启并安装更新？",
  "Updating quits Cox and interrupts running agent tasks and terminals.":
    "更新会退出 Cox，并中断正在运行的 Agent 任务和终端。",
  "Open installer": "打开安装包",
  Settings: "设置",
  Usage: "用量",
  "Computer Control…": "电脑操控…",
  "Allow Cox to control {app}?": "允许 Cox 控制“{app}”吗？",
  "Allow Cox to control {app} and use temporary foreground for this window?":
    "允许 Cox 控制“{app}”并对此窗口使用临时前台控制吗？",
  "Allow Cox to use temporary foreground for {app}?": "允许 Cox 对“{app}”使用临时前台控制吗？",
  "Allow Cox to use temporary foreground for this window?": "允许 Cox 对此窗口使用临时前台控制吗？",
  "Continue the interrupted computer workflow?": "继续中断的电脑流程吗？",
  "Reason: {reason}": "原因：{reason}",
  "Window: {window}": "窗口：{window}",
  "Task: {task}": "任务：{task}",
  "App access applies only to this app instance and excludes destructive actions and file uploads. Foreground is temporary for this window only: it switches focus and sends pointer and keyboard input. Observe Only never grants foreground.":
    "应用访问仅限此应用实例，不包含破坏性操作或文件上传。前台控制仅对此窗口临时有效：会切换焦点并发送指针和键盘输入。仅查看不会授予前台控制。",
  "App access applies only to this app instance and excludes destructive actions and file uploads. Observe Only is view-only; foreground still needs a separate prompt.":
    "应用访问仅限此应用实例，不包含破坏性操作或文件上传。仅查看只能查看，前台控制仍需单独确认。",
  "Foreground is temporary for this window only: it switches focus to this window and sends pointer and keyboard input.":
    "前台控制仅对此窗口临时有效：会切换到该窗口并发送指针和键盘输入。",
  "Already verified steps will not be repeated. Uncertain steps are checked before continuing.":
    "不会重复已验证的步骤。继续前会核对结果未确认的步骤。",
  "Don't Allow": "不允许",
  "Allow for This Task": "允许本次任务",
  "More Options…": "更多选项…",
  Once: "仅本次",
  "This Conversation": "本次对话",
  "Observe Only": "仅查看",
  "Resume computer control?": "恢复电脑控制吗？",
  "Check the task before continuing. Previous actions will not be replayed.":
    "继续前请确认当前任务。不会重放之前的操作。",
  "Allow future computer actions. Previous actions will not be replayed.":
    "允许后续电脑操作。不会重放之前的操作。",
  Resume: "恢复",
  "Stop Computer Control": "停止电脑操控",
  Connections: "连接管理",
  Local: "本地",
  "Connect to remote server": "连接远程服务器",
  "Enter an HTTPS server origin without credentials, a path, query, or fragment.":
    "请输入不含凭据、路径、查询或片段的 HTTPS 服务器地址。",
  "Invalid remote server identity.": "远程服务器标识无效。",
  "Remote server returned HTTP {status}.": "远程服务器返回 HTTP {status}。",
  "Remote server response is too large.": "远程服务器响应过大。",
  "The server did not return a valid Cox environment descriptor.":
    "服务器未返回有效的 Cox 环境描述信息。",
  "Remote Cox servers must enable COX_AUTH_PASSWORD.":
    "远程 Cox 服务器必须启用 COX_AUTH_PASSWORD。",
  "Cloudflare Access sign-in": "Cloudflare Access 登录",
  "Sign in to Cloudflare Access to connect to this server.":
    "请先登录 Cloudflare Access 再连接此服务器。",
  "Cloudflare Access sign-in was closed before it finished.":
    "Cloudflare Access 登录窗口在完成前被关闭。",
  "Cloudflare verification failed to load. Check your network or firewall, then try again.":
    "Cloudflare 人机验证加载失败，请检查网络或防火墙后重试。",
  "Cloudflare Access sign-in page failed to load. Check your network or firewall, then try again.":
    "Cloudflare Access 登录页面加载失败，请检查网络或防火墙后重试。",
  "Remote server redirected the request. Enter the server's final HTTPS origin.":
    "远程服务器重定向了请求，请输入服务器最终的 HTTPS 地址。",
  "Updating quits Cox. Remote agent tasks and terminals continue on the server.":
    "更新会退出 Cox；远程 Agent 任务和终端会继续在服务器上运行。",
  "The client update is not ready.": "客户端更新尚未就绪。",
  "Forget remote server": "忘记远程服务器",
  "Forget this server and clear its local session and cached data?":
    "忘记此服务器并清除它的本地会话和缓存数据？",
  "Install client update": "安装客户端更新",
  "Updating the client quits Cox and interrupts running agent turns and terminals.":
    "更新客户端会退出 Cox，并中断正在运行的 Agent 任务和终端。",
  Continue: "继续",
  "Check for Client Updates": "检查客户端更新",
  "Cox Desktop {version} is available.": "发现 Cox 客户端 {version} 新版本。",
  "Client update downloaded. Choose Install client update from the {menu} menu when your tasks are finished.":
    "客户端更新已下载，请在任务结束后，从“{menu}”菜单选择“安装客户端更新”。",
  "Could not update the client.": "无法更新客户端。",
  "The client is up to date.": "客户端已是最新版本。",
  "Cox update": "Cox 更新",
  "Cox {version} is available. Download now and activate on the next launch?":
    "发现新版 Cox {version}，是否下载并在下次启动时启用？",
  Later: "稍后",
  Download: "下载",
  "Update now": "立即更新",
  "Restart and update": "重启并更新",
  "Restart and update Cox?": "立即重启并更新 Cox？",
  "Updating Cox restarts the app and interrupts running agent tasks and terminals.":
    "更新 Cox 会重启应用，并中断正在运行的 Agent 任务和终端。",
  "The Cox update is not ready.": "Cox 更新尚未就绪。",
  "Cox {version} is downloaded. Update now to restart Cox, or activate it on the next launch.":
    "Cox {version} 已下载。立即更新会重启 Cox，也可以稍后在下次启动时启用。",
  "Downloading and verifying Cox. Current tasks will not be interrupted.":
    "正在下载并校验 Cox，不会中断当前任务。",
  "Checking for Cox updates…": "正在检查 Cox 更新…",
  "Cox {version} is available.": "发现新版 Cox {version}。",
  "Cox is up to date.": "Cox 已是最新版本。",
  "No update information is available yet.": "暂时没有可用的更新信息。",
  "The Cox update failed.": "Cox 更新失败。",
  "Update checks are disabled in offline mode.": "离线模式下无法检查更新。",
  "This Cox version failed to start previously. Wait for a newer release.":
    "此 Cox 版本之前启动失败，请等待更新的版本。",
  "This Cox version requires a newer desktop client.": "此 Cox 版本需要更新的桌面客户端。",
  "Quit Cox": "退出 Cox",
  "Quitting stops the local backend and interrupts running agent turns and terminals.":
    "退出会停止本地后端，并中断正在运行的 Agent 任务和终端。",
  "Close window": "关闭窗口",
  "Closing this window stops its connection and interrupts running agent tasks and terminals.":
    "关闭此窗口会断开它的连接，并中断正在运行的 Agent 任务和终端。",
  Cancel: "取消",
  "Could not open this link in your default browser.": "无法在默认浏览器中打开此链接。",
  "Cox permission": "Cox 权限",
  "Allow Cox to read your clipboard?": "允许 Cox 读取剪贴板？",
  "Allow Cox to write to your clipboard?": "允许 Cox 写入剪贴板？",
  "Allow Cox notifications?": "允许 Cox 发送通知？",
  Deny: "拒绝",
  Allow: "允许",
  File: "文件",
  Help: "帮助",
  "Open Cox": "打开 Cox",
  "Check for Cox Updates": "检查 Cox 更新",
  "Open Logs": "打开日志",
  View: "视图",
  "About Cox": "关于 Cox",
  "Hide Cox": "隐藏 Cox",
  Edit: "编辑",
  Undo: "撤销",
  Redo: "重做",
  Cut: "剪切",
  Copy: "复制",
  Paste: "粘贴",
  "Paste and Match Style": "粘贴并匹配样式",
  Delete: "删除",
  "Select All": "全选",
  Substitutions: "替换",
  "Show Substitutions": "显示替换",
  "Smart Quotes": "智能引号",
  "Smart Dashes": "智能破折号",
  "Text Replacement": "文本替换",
  Speech: "语音",
  "Start Speaking": "开始朗读",
  "Stop Speaking": "停止朗读",
  Reload: "重新加载",
  "Toggle Developer Tools": "切换开发者工具",
  "Actual Size": "实际大小",
  "Zoom In": "放大",
  "Zoom Out": "缩小",
  "Toggle Full Screen": "切换全屏",
  Window: "窗口",
  Minimize: "最小化",
  Zoom: "缩放",
  "Bring All to Front": "前置全部窗口",
  "Ignore this version": "忽略本版本",
  "Ignore all updates": "永久忽略更新",
  "Check for Cox Updates Automatically": "自动检查 Cox 更新",
  "Cox backend stopped": "Cox 后端已停止",
  "Reopen Cox to restart.": "请重新打开 Cox 以重启。",
  Logs: "日志",
  "Cox startup": "Cox 启动",
  "Cox could not start or finish its first installation. Check your connection and retry.":
    "Cox 无法启动或完成首次安装，请检查网络后重试。",
  Quit: "退出",
  Retry: "重试",
  "Cox could not start": "Cox 启动失败",
} as const;

type TextKey = keyof typeof chinese;

export function desktopText(
  locale: string,
  key: TextKey,
  values: Readonly<Record<string, string>> = {},
): string {
  const text = /^zh(?:[-_]|$)/i.test(locale) ? chinese[key] : key;
  return text.replace(/\{([^}]+)\}/g, (placeholder, name: string) => values[name] ?? placeholder);
}

export function desktopConnectionError(locale: string, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const httpStatus = /^Remote server returned HTTP (\d+)\.$/.exec(message)?.[1];
  if (httpStatus)
    return desktopText(locale, "Remote server returned HTTP {status}.", { status: httpStatus });
  return Object.hasOwn(chinese, message) ? desktopText(locale, message as TextKey) : String(error);
}

export function desktopUpdateNotice(locale: string, state: DesktopBackendUpdateState) {
  const text = (key: TextKey) => desktopText(locale, key);
  let message: string;
  switch (state.status) {
    case "ready":
      return {
        type: "info" as const,
        message: desktopText(
          locale,
          "Cox {version} is downloaded. Update now to restart Cox, or activate it on the next launch.",
          { version: state.latestVersion ?? "" },
        ),
        buttons: [text("Later"), text("Update now")],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      };
    case "installing":
      message = text("Downloading and verifying Cox. Current tasks will not be interrupted.");
      break;
    case "checking":
      message = text("Checking for Cox updates…");
      break;
    case "available":
      message = desktopText(locale, "Cox {version} is available.", {
        version: state.latestVersion ?? "",
      });
      break;
    case "incompatible":
      message = text("This Cox version requires a newer desktop client.");
      break;
    case "error":
      message = state.message
        ? Object.hasOwn(chinese, state.message)
          ? text(state.message as TextKey)
          : text("The Cox update failed.") + "\n\n" + state.message
        : text("The Cox update failed.");
      break;
    case "idle":
      message = text(
        state.currentVersion && state.latestVersion
          ? "Cox is up to date."
          : "No update information is available yet.",
      );
      break;
  }
  return { type: state.status === "error" ? ("warning" as const) : ("info" as const), message };
}
