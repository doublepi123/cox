const messages = {
  zh: {
    "page.title": "CoCode — 把编码工作台装进口袋",
    "page.description":
      "CoCode 在 Android 手机和 iPhone 上本地运行 Cox 和编码智能体，无需电脑，也不需要 root 或越狱。",
    skip: "跳到内容",
    "theme.system": "颜色主题：跟随系统",
    "theme.light": "颜色主题：浅色",
    "theme.dark": "颜色主题：深色",
    "nav.label": "主导航",
    "nav.features": "功能",
    "nav.local": "运行方式",
    "nav.download": "下载",
    "hero.status": "手机上的 Cox",
    "hero.title": "把编码\u200b工作台<br /><span>装进口袋</span>",
    "hero.description":
      "在 Android 手机或 iPhone 上本地运行 Cox 和编码智能体。无需电脑，也不需要 root 或越狱。在 Android 上，智能体还能直接操作这台手机。",
    "hero.download": "下载 Android APK",
    "hero.ios": "下载 iOS 实验版",
    "hero.cox": "了解 Cox 桌面版",
    "hero.note":
      "Android 8.0+（v1.0.13 APK 直连下载）· iOS / iPadOS 27+ 实验版（v1.0.4 IPA，需自行签名）",
    "demo.label": "CoCode 手机工作台示意",
    "demo.project": "当前项目",
    "demo.thread": "完善首页的移动端布局",
    "demo.time": "刚刚",
    "demo.prompt": "检查手机上的间距和导航，让页面更容易使用。",
    "demo.running": "工作中",
    "demo.message": "我会先检查布局和触摸区域，再运行测试验证改动。",
    "demo.step1": "读取项目文件",
    "demo.step2": "更新移动端样式",
    "demo.step3": "运行测试",
    "demo.local": "Cox 正在本机运行",
    "demo.caption": "界面示意，实际使用 Cox 工作台与所配置的智能体。",
    "features.title": "不只是\u200b远程控制",
    "features.description":
      "CoCode 把运行环境、Cox 和智能体放在手机本地，而不是把电脑桌面投影过来。",
    "feature1.title": "一个\u200b本地的\u200b编码\u200b运行环境",
    "feature1.description":
      "Android 版通过 PRoot、iOS 版通过 Kernarium 虚拟机运行 Alpine Linux 与 Cox，无需 root 或越狱。服务仅监听本机回环地址。",
    "feature2.title": "在 Cox 中\u200b管理\u200b你的\u200b智能体",
    "feature2.description":
      "CoCode 只负责安装、更新和运行 Cox 与 Linux 环境；所有编码智能体的安装、更新、卸载与登录均在 Cox 提供商设置里完成。",
    "feature3.title": "模型服务，集中\u200b配置",
    "feature3.description":
      "从首页进入 Cox 模型中心，配置服务地址、API 密钥、协议与模型，并绑定到智能体。",
    "feature4.title": "项目\u200b与\u200b凭据，清晰\u200b隔离",
    "feature4.description":
      "默认使用 App 私有工作区；开启共享项目后仅映射项目目录，所有智能体的登录凭据与会话始终留在应用私有目录。",
    "feature5.title": "让智能体\u200b操作\u200b这台\u200b手机",
    "feature5.description":
      "在 Android 无障碍设置中开启 CoCode 后，本机 Cox 自动接入 cocode-android 工具：以紧凑文本读取屏幕、截图、点击、输入、滑动、打开链接与应用，一次连续执行最多 20 步，并自动滚动收集整个列表。遇到登录、验证码或支付时，智能体会把手机交给你，你在浮窗点“继续”后它接着做。屏幕顶部的进度浮窗显示当前步骤，可随时停止或打开对应对话；密码框和敏感内容不读取文本。",
    "control.step": "点击「发送」· 第 7 步",
    "control.stop": "停止",
    "control.open": "打开对话",
    "model.hub": "Cox 模型中心",
    "model.url": "服务地址",
    "model.key": "API 密钥",
    "model.protocol": "协议",
    "model.model": "模型",
    "model.bind": "绑定到智能体",
    "ws.private": "App 私有工作区",
    "ws.shared": "共享项目（仅项目）",
    "ws.sharedState": "明确授权",
    "ws.creds": "智能体凭据与会话",
    "ws.credsState": "仅限私有",
    "local.title": "电脑\u200b不在\u200b身边，工作\u200b也能\u200b继续",
    "local.description":
      "CoCode 统一托管 Cox 安装与更新，并在 Android 空闲时自动释放唤醒锁以省电（有代理任务、终端或定时任务时保持唤醒）；Cox 负责工作台、认证与智能体管理。运行时错误通过系统通知提醒。",
    "local.caveat":
      "本地运行不等于离线推理：智能体仍会调用你配置的模型服务，账号、订阅或 API 额度需自备。",
    "runtime.title": "在这台手机上",
    "runtime.app": "Android / iOS 应用与运行环境管理",
    "runtime.env": "Android 用 PRoot，iOS 用 Kernarium 虚拟机",
    "runtime.server": "本地服务 · 127.0.0.1:3773",
    "download.title": "下一次\u200b灵感，不必\u200b等到\u200b电脑前",
    "download.description":
      "Android：下载签名 APK，安装后按提示准备本地运行环境；Cox 更新由 CoCode 本地环境更新统一托管，覆盖升级 APK 不会中断正在运行的 Cox。iOS 实验版尚未稳定：下载未签名 IPA 并用自己的 Apple 开发者账号签名安装；首次启动会下载约 284 MB 压缩 Linux 镜像并校验 SHA-256，镜像、Cox 与智能体各自独立更新。",
    "download.button": "下载 Android APK",
    "download.ios": "下载 iOS 实验版",
    "download.releases": "查看发布说明与 SHA-256",
    "download.docs": "查看安装与使用说明",
    "download.note": "查阅发布说明，确认该安装包是否为预发布版，以及已验证的功能。",
    "ecosystem.title": "手机本地用 CoCode<br />远程多服有 Cox Mobile",
    "ecosystem.description":
      "CoCode 在 Android 手机和 iPhone 本地运行 Cox。Cox Mobile 支持从 iOS 17+ 或 Android 8+ 直连自己的服务器。两款应用可在同一台手机上安装，各自保留登录状态和数据。",
    "ecosystem.cox": "面向 macOS、Windows 与浏览器的本地编码驾驶舱",
    "ecosystem.mobile": "iOS 17+ 与 Android 8+ 的远程客户端",
    "footer.label": "页脚链接",
    "footer.credit": "Android 运行时管线基于",
    "footer.ios": "，iOS 运行时基于",
    "footer.built": "。CoCode 以 MIT 许可发布。",
    "footer.source": "源码",
    "footer.releases": "版本发布",
    "footer.note": "这是 CoCode 产品介绍页，不是远程桌面或托管的编码服务。",
  },
  en: {
    "page.title": "CoCode — Your coding workspace, in your pocket",
    "page.description":
      "Run Cox and your coding agents locally on Android or iPhone. No computer. No root or jailbreak.",
    skip: "Skip to content",
    "theme.system": "Color theme: system",
    "theme.light": "Color theme: light",
    "theme.dark": "Color theme: dark",
    "nav.label": "Main navigation",
    "nav.features": "Features",
    "nav.local": "How it works",
    "nav.download": "Download",
    "hero.status": "Cox on your phone",
    "hero.title": "Your coding workspace<br /><span>in your pocket</span>",
    "hero.description":
      "Run Cox and your coding agents locally on your Android phone or iPhone. No computer. No root or jailbreak. On Android, agents can even operate the phone itself.",
    "hero.download": "Download Android APK",
    "hero.ios": "Download iOS (experimental)",
    "hero.cox": "Explore Cox for desktop",
    "hero.note":
      "Android 8.0+ (v1.0.13 APK direct download) · Experimental iOS / iPadOS 27+ (v1.0.4 IPA, sign it yourself)",
    "demo.label": "CoCode mobile workspace illustration",
    "demo.project": "Current project",
    "demo.thread": "Polish the mobile homepage",
    "demo.time": "now",
    "demo.prompt": "Check the spacing and navigation on mobile to make the page easier to use.",
    "demo.running": "Working",
    "demo.message":
      "I’ll inspect the layout and touch targets, then run the tests to verify the changes.",
    "demo.step1": "Read project files",
    "demo.step2": "Update mobile styles",
    "demo.step3": "Run tests",
    "demo.local": "Cox running on this device",
    "demo.caption":
      "Illustrative interface. CoCode uses the Cox workspace and your configured agents.",
    "features.title": "More than remote control",
    "features.description":
      "CoCode puts the runtime, Cox, and your agents on the phone itself, not a mirrored desktop somewhere else.",
    "feature1.title": "A local coding runtime",
    "feature1.description":
      "Run Alpine Linux and Cox through PRoot on Android or a Kernarium virtual machine on iOS, without root or a jailbreak. The server listens only on loopback.",
    "feature2.title": "Manage agents inside Cox",
    "feature2.description":
      "CoCode installs, updates, and runs Cox and its Linux environment. Install, update, remove, and sign in to coding agents directly in Cox’s Provider settings.",
    "feature3.title": "Model services, in one place",
    "feature3.description":
      "Open Cox model services from Home to configure service URLs, API keys, protocols, models, and agent bindings.",
    "feature4.title": "Projects and credentials, cleanly separated",
    "feature4.description":
      "Start with the app-private workspace, or opt into Shared Projects to map only project folders while keeping all agent credentials and sessions strictly private.",
    "feature5.title": "Let agents operate this phone",
    "feature5.description":
      "Turn CoCode on in Android’s accessibility settings and local Cox picks up the cocode-android tools automatically: read the screen as compact text, take screenshots, tap, type, swipe, open links and apps, run up to 20 steps in one call, and collect whole lists. For logins, codes, or payments the agent hands the phone to you and carries on after you tap Continue. A progress pill at the top of the screen shows the current step, with Stop and Open conversation; password fields and sensitive text are never read.",
    "control.step": "Tap “Send” · step 7",
    "control.stop": "Stop",
    "control.open": "Open conversation",
    "model.hub": "Cox model services",
    "model.url": "Service URL",
    "model.key": "API key",
    "model.protocol": "Protocol",
    "model.model": "Model",
    "model.bind": "Bound to agents",
    "ws.private": "App-private workspace",
    "ws.shared": "Shared projects only",
    "ws.sharedState": "Explicit grant",
    "ws.creds": "Agent credentials & sessions",
    "ws.credsState": "Private only",
    "local.title": "Keep building, away from your computer",
    "local.description":
      "CoCode manages Cox installation and updates, and releases the Android wake lock while idle to save battery (reacquiring it for active agent turns, terminals, or scheduled tasks). Cox provides the workspace, auth, and agent management, while runtime errors arrive as system notifications.",
    "local.caveat":
      "Local execution doesn’t mean offline inference. Agents still call the model services you configure, using your own accounts, subscriptions, or API credits.",
    "runtime.title": "On this phone",
    "runtime.app": "Android / iOS app and runtime management",
    "runtime.env": "PRoot on Android, a Kernarium VM on iOS",
    "runtime.server": "Local server · 127.0.0.1:3773",
    "download.title": "Your next idea shouldn’t have to wait",
    "download.description":
      "Android: download the signed APK and follow the setup steps for the local runtime. CoCode manages Cox upgrades in-app, and upgrading the APK never interrupts a running Cox server. iOS is experimental and not yet stable: download the unsigned IPA and sign it with your own Apple developer account. First launch downloads a ~284 MB compressed Linux image and verifies its SHA-256; the image, Cox, and agents update independently.",
    "download.button": "Download Android APK",
    "download.ios": "Download iOS (experimental)",
    "download.releases": "Release notes & SHA-256",
    "download.docs": "Read the setup guide",
    "download.note": "The release notes list prerelease status and tested features.",
    "ecosystem.title": "CoCode on-device<br />Cox Mobile for remote hosts",
    "ecosystem.description":
      "CoCode runs Cox on your Android phone or iPhone. Cox Mobile connects to your own server from iOS 17+ or Android 8+. Both apps can stay installed on the same phone, with separate sessions and storage.",
    "ecosystem.cox": "The local coding cockpit for macOS, Windows, and the browser",
    "ecosystem.mobile": "Remote client for iOS 17+ and Android 8+",
    "footer.label": "Footer links",
    "footer.credit": "The Android runtime pipeline is based on",
    "footer.ios": ", and the iOS runtime on",
    "footer.built": ". CoCode is released under the MIT license.",
    "footer.source": "Source",
    "footer.releases": "Releases",
    "footer.note": "This is a product introduction, not a remote desktop or hosted coding service.",
  },
};

function resolveLanguage(preference, languages) {
  if (preference === "zh" || preference === "en") return preference;
  return languages
    .find((language) => /^(zh|en)(-|$)/i.test(language))
    ?.toLowerCase()
    .startsWith("zh")
    ? "zh"
    : "en";
}

const toggle = document.querySelector("[data-language-toggle]");
let preference;
try {
  preference = localStorage.getItem("cocode.site.language");
} catch {
  preference = null;
}
let language = resolveLanguage(preference, navigator.languages ?? [navigator.language]);

function applyLanguage() {
  const copy = messages[language];
  document.documentElement.lang = language === "zh" ? "zh-CN" : "en";
  document.title = copy["page.title"];
  document.querySelector('meta[name="description"]').content = copy["page.description"];
  document.querySelector('meta[property="og:title"]').content = copy["page.title"];
  document.querySelector('meta[property="og:description"]').content = copy["page.description"];
  for (const element of document.querySelectorAll("[data-i18n]")) {
    const text = copy[element.dataset.i18n];
    if (typeof text === "string" && text.trim()) element.innerHTML = text;
  }
  for (const element of document.querySelectorAll("[data-i18n-aria]")) {
    const label = copy[element.dataset.i18nAria];
    if (typeof label === "string" && label.trim()) element.setAttribute("aria-label", label);
  }
  toggle.querySelector("[data-language-label]").textContent = language === "zh" ? "EN" : "中文";
  toggle.lang = language === "zh" ? "en" : "zh-CN";
  toggle.setAttribute("aria-label", language === "zh" ? "Switch to English" : "切换为简体中文");
  applyTheme();
}

const themeToggle = document.querySelector("[data-theme-toggle]");
const themeModes = ["system", "light", "dark"];
let theme;
try {
  theme = localStorage.getItem("cocode.site.theme");
} catch {
  theme = null;
}
if (!themeModes.includes(theme)) theme = "system";

function applyTheme() {
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  const label = messages[language][`theme.${theme}`];
  themeToggle.dataset.themeMode = theme;
  themeToggle.setAttribute("aria-label", label);
  themeToggle.title = label;
}

themeToggle.addEventListener("click", () => {
  theme = themeModes[(themeModes.indexOf(theme) + 1) % themeModes.length];
  applyTheme();
  try {
    if (theme === "system") localStorage.removeItem("cocode.site.theme");
    else localStorage.setItem("cocode.site.theme", theme);
  } catch {}
});

const spotlight = document.querySelector("[data-spotlight]");
const finePointer = matchMedia("(hover: hover) and (pointer: fine)");
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
let spotlightEvent = null;
let spotlightFrame = 0;

function paintSpotlight() {
  spotlightFrame = 0;
  const card = spotlightEvent?.target.closest?.("[data-spotlight] > *");
  if (!card) return;
  const bounds = card.getBoundingClientRect();
  card.style.setProperty("--mx", `${spotlightEvent.clientX - bounds.left}px`);
  card.style.setProperty("--my", `${spotlightEvent.clientY - bounds.top}px`);
}

function trackSpotlight(event) {
  spotlightEvent = event;
  if (!spotlightFrame) spotlightFrame = requestAnimationFrame(paintSpotlight);
}

function syncSpotlight() {
  spotlight.removeEventListener("pointermove", trackSpotlight);
  cancelAnimationFrame(spotlightFrame);
  spotlightFrame = 0;
  if (finePointer.matches && !reducedMotion.matches) {
    spotlight.addEventListener("pointermove", trackSpotlight, { passive: true });
  }
}

if (spotlight) {
  finePointer.addEventListener("change", syncSpotlight);
  reducedMotion.addEventListener("change", syncSpotlight);
  syncSpotlight();
}

const header = document.querySelector("[data-header]");
const updateHeader = () => header.classList.toggle("is-scrolled", scrollY > 8);
addEventListener("scroll", updateHeader, { passive: true });
updateHeader();

toggle.addEventListener("click", () => {
  language = language === "zh" ? "en" : "zh";
  applyLanguage();
  try {
    localStorage.setItem("cocode.site.language", language);
  } catch {}
});

applyLanguage();
