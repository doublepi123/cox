import type { DesktopConnectionSnapshot } from "./connections.ts";
import { escapeHtml } from "./startup-page.ts";

export function createConnectionPage(
  locale: string,
  snapshot: DesktopConnectionSnapshot,
  icon?: string,
  error?: string,
  draft?: { readonly name?: string; readonly origin?: string },
  connectedProfileIds: ReadonlySet<string> = new Set(),
  network?: {
    host: "127.0.0.1" | "0.0.0.0";
    port: number | null;
    hasPassword: boolean;
    addresses: string[];
    error?: string;
  },
) {
  const zh = /^zh(?:-|_|$)/i.test(locale);
  const labels = zh
    ? {
        title: "连接",
        subtitle: "在这台电脑上运行 Cox，或连接你自己部署的远程服务端。",
        local: "此电脑",
        localDetail: "使用本地 Cox 后端。连接远程服务器不会停止本地任务。",
        useLocal: "使用本地模式",
        remote: "远程服务器",
        add: "添加并连接",
        name: "名称（可选）",
        origin: "HTTPS 服务器地址",
        connect: "连接",
        disconnect: "断开",
        forget: "忘记",
        current: "当前",
        connected: "已连接",
        newWindow: "在新窗口打开",
        newWindowDetail: "保留当前窗口和连接管理页，单独打开远程服务器。",
        security:
          "远程服务端必须使用 HTTPS 并启用 COX_AUTH_PASSWORD。密码只在服务器登录页输入，不会保存在连接配置中。",
        network: "网络访问",
        networkDetail: "设置本机监听端口、登录密码和其他设备的访问权限。",
        currentAddresses: "当前访问地址",
        noAddresses: "暂无可用的访问地址。",
        copy: "复制",
        copied: "已复制",
        access: "监听地址",
        loopback: "仅此电脑（127.0.0.1）",
        allInterfaces: "所有网络接口（0.0.0.0）",
        port: "端口",
        automatic: "自动",
        customPort: "指定端口",
        changePassword: "访问密码",
        keepPassword: "保留当前密码",
        newPassword: "至少 8 个字符；仅本机访问时可留空",
        keepPlaceholder: "已设置密码；留空以保留",
        generate: "生成密码",
        reset: "恢复默认值",
        save: "保存网络设置",
        warningAll: "所有 IPv4 网卡都将监听，包括 VPN 和可能的公网接口。",
        warningHttp: "HTTP 连接未加密，请勿在不受信任的网络中使用。",
        warningComputer: "已登录用户可以执行命令，并在已启用时使用电脑控制功能。",
        restart: "更改将在重新启动桌面客户端后生效。",
        saved: "网络设置已保存，将在下次启动时生效。",
        restarting: "正在重新启动以应用网络设置…",
        passwordRequired: "请设置至少 8 个字符的密码，或保留已保存的密码。",
        portRequired: "请输入 1 到 65535 之间的端口，或选择自动。",
      }
    : {
        title: "Connections",
        subtitle: "Run Cox on this computer, or connect to a remote server that you operate.",
        local: "This computer",
        localDetail: "Use the local Cox backend. Connecting remotely keeps local tasks running.",
        useLocal: "Use local mode",
        remote: "Remote servers",
        add: "Add and connect",
        name: "Name (optional)",
        origin: "HTTPS server origin",
        connect: "Connect",
        disconnect: "Disconnect",
        forget: "Forget",
        current: "Current",
        connected: "Connected",
        newWindow: "Open in a new window",
        newWindowDetail:
          "Keep the current window and Connections open, and open this remote server separately.",
        security:
          "Remote servers must use HTTPS and enable COX_AUTH_PASSWORD. Passwords are entered only on the server's sign-in page and never saved in connection settings.",
        network: "Network access",
        networkDetail: "Set the port, password and access from other devices.",
        currentAddresses: "Current addresses",
        noAddresses: "No addresses are currently available.",
        copy: "Copy",
        copied: "Copied",
        access: "Listen on",
        loopback: "This computer only (127.0.0.1)",
        allInterfaces: "All network interfaces (0.0.0.0)",
        port: "Port",
        automatic: "Automatic",
        customPort: "Custom port",
        changePassword: "Access password",
        keepPassword: "Keep saved password",
        newPassword: "At least 8 characters; optional for local access",
        keepPlaceholder: "Password set; leave blank to keep",
        generate: "Generate password",
        reset: "Reset defaults",
        save: "Save network settings",
        warningAll: "Cox will listen on all IPv4 interfaces, including VPN and public interfaces.",
        warningHttp: "HTTP is not encrypted. Do not use it on untrusted networks.",
        warningComputer:
          "Signed-in users can run commands and use computer control if it is enabled.",
        restart: "Restart the desktop app to apply these changes.",
        saved: "Network settings saved for the next launch.",
        restarting: "Restarting to apply network settings…",
        passwordRequired: "Enter at least 8 characters or keep your saved password.",
        portRequired: "Enter a port from 1 to 65535, or choose automatic.",
      };
  const networkSection = network
    ? `<details id="cox-network" class="network"><summary><span><strong>${labels.network}</strong><small>${labels.networkDetail}</small></span></summary>
        <form id="cox-network-form" novalidate>
          <div class="network-current"><strong class="network-label">${labels.currentAddresses}</strong>${
            network.error
              ? `
          <p id="cox-network-current-error" class="network-error" role="alert">${escapeHtml(network.error)}</p>`
              : ""
          }${
            network.addresses.length
              ? `<ul id="cox-network-addresses">${network.addresses.map((address) => `<li><code>${escapeHtml(address)}</code><button class="secondary" type="button" data-action="network-copy" data-address="${escapeHtml(address)}" data-copy-label="${labels.copy}" data-copied-label="${labels.copied}">${labels.copy}</button></li>`).join("")}</ul>`
              : `
          <p id="cox-network-no-addresses" class="network-empty">${labels.noAddresses}</p>`
          }</div>
          <fieldset class="network-options"><legend>${labels.access}</legend><label><input type="radio" name="cox-network-host" value="127.0.0.1"${network.host === "127.0.0.1" ? " checked" : ""}><span>${labels.loopback}</span></label><label><input type="radio" name="cox-network-host" value="0.0.0.0"${network.host === "0.0.0.0" ? " checked" : ""}><span>${labels.allInterfaces}</span></label></fieldset>
          <fieldset class="network-options"><legend>${labels.port}</legend><label><input id="cox-network-port-auto" type="radio" name="cox-network-port-mode" value="auto"${network.port === null ? " checked" : ""}><span>${labels.automatic}</span></label><label class="network-custom-port"><input id="cox-network-port-custom" type="radio" name="cox-network-port-mode" value="custom"${network.port !== null ? " checked" : ""}><span>${labels.customPort}</span><input id="cox-network-port" type="number" min="1" max="65535" step="1" inputmode="numeric" value="${network.port ?? ""}" aria-label="${labels.customPort}"${network.port === null ? " disabled" : ""}></label></fieldset>
          <fieldset class="network-options network-password"><legend>${labels.changePassword}</legend><p class="network-password-hint" data-empty="${labels.newPassword}" data-set="${labels.keepPlaceholder}">${network.hasPassword ? labels.keepPlaceholder : labels.newPassword}</p>
          <div class="network-password-controls"><input id="cox-network-password" type="password" autocomplete="new-password" spellcheck="false" minlength="8" placeholder="${network.hasPassword ? labels.keepPlaceholder : labels.newPassword}" aria-label="${labels.newPassword}"><label class="network-keep"><input id="cox-network-keep" type="checkbox"${network.hasPassword ? " checked" : " disabled"}><span>${labels.keepPassword}</span></label><button id="cox-network-generate-password" class="secondary" type="button">${labels.generate}</button></div></fieldset>
          <div class="network-warnings"><p>${labels.warningAll}</p><p>${labels.warningHttp}</p><p>${labels.warningComputer}</p><p>${labels.restart}</p></div>
          <p id="cox-network-error" class="network-error" role="alert" hidden></p>
          <p id="cox-network-status" role="status" aria-live="polite" data-saved="${labels.saved}" data-restarting="${labels.restarting}" hidden></p>
          <div class="network-footer"><button id="cox-network-reset" class="secondary" type="button">${labels.reset}</button><button id="cox-network-save" type="submit">${labels.save}</button></div><span id="cox-network-validation" data-port="${labels.portRequired}" data-password="${labels.passwordRequired}" hidden></span>
        </form>
      </details>`
    : "";
  const active = snapshot.active;
  const card = (profile?: DesktopConnectionSnapshot["profiles"][number]) => {
    const current = Boolean(
      profile && active?.kind === "remote" && active.profileId === profile.id,
    );
    const connected = Boolean(profile && (current || connectedProfileIds.has(profile.id)));
    return `<article class="server" data-profile-id="${escapeHtml(profile?.id ?? "")}"><div class="server-copy"><strong>${escapeHtml(profile?.name ?? "")}</strong><span>${escapeHtml(profile?.origin ?? "")}</span><small>Cox ${escapeHtml(profile?.serverVersion ?? "")}${connected ? ` · ${current ? labels.current : labels.connected}` : ""}</small></div><div class="actions"><button type="button" data-action="connect" data-id="${escapeHtml(profile?.id ?? "")}">${labels.connect}</button>${connected ? `<button type="button" class="secondary" data-action="disconnect" data-id="${escapeHtml(profile?.id ?? "")}">${labels.disconnect}</button>` : ""}<button type="button" class="secondary" data-action="forget" data-id="${escapeHtml(profile?.id ?? "")}">${labels.forget}</button></div></article>`;
  };
  const profiles = snapshot.profiles.map(card).join("");
  return [
    '<!doctype html><meta charset="utf-8">',
    `<html lang="${zh ? "zh" : "en"}">`,
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'\">",
    `<title>Cox · ${labels.title}</title><style>`,
    ":root{color-scheme:light dark;--bg:light-dark(#f7f7f8,#151518);--fg:light-dark(#262626,#f5f5f5);--muted:light-dark(#6b6b70,#a0a0a8);--line:light-dark(#dedee2,#303036);--card:light-dark(#fff,#1c1c20);--danger:light-dark(#b42318,#ffb4ab);--danger-bg:light-dark(#fff0ee,#3a1d1d);--focus:light-dark(#2563eb,#8ab4ff)}",
    "*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:13px/1.5 system-ui}main{width:min(720px,calc(100vw - 40px));margin:0 auto;padding:52px 0}header{display:flex;align-items:center;gap:12px;margin-bottom:10px}header img{width:36px;height:36px}h1{font-size:24px;margin:0}p{color:var(--muted);margin:0 0 28px}h2{font-size:13px;margin:26px 0 10px}.local,.server{border:1px solid var(--line);background:var(--card);border-radius:12px;padding:16px}.local{display:flex;align-items:center;justify-content:space-between;gap:16px}.local strong,.server strong{display:block;font-size:14px}.local span,.server span,.server small{display:block;color:var(--muted);margin-top:3px;overflow-wrap:anywhere}.server{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-top:8px}.server-copy{min-width:0}.actions{display:flex;gap:8px;flex-shrink:0}button,input{font:inherit}button{border:1px solid var(--fg);border-radius:8px;background:var(--fg);color:var(--bg);padding:7px 12px;cursor:pointer}button.secondary{background:transparent;color:var(--fg);border-color:var(--line)}button:disabled{opacity:.5;cursor:wait}form{display:grid;grid-template-columns:1fr 1.5fr auto;gap:8px;margin-top:12px}input{min-width:0;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--fg);padding:8px 10px}input:focus{outline:2px solid color-mix(in srgb,var(--fg) 30%,transparent);outline-offset:1px}.security{font-size:12px;margin:18px 0 0}.error{color:light-dark(#b42318,#ffb4ab);background:light-dark(#fff0ee,#3a1d1d);padding:10px 12px;border-radius:8px;margin-bottom:16px;overflow-wrap:anywhere}@media(max-width:620px){form{grid-template-columns:1fr}.local,.server{align-items:flex-start;flex-direction:column}.actions{width:100%}main{padding-top:32px}}",
    ".window-choice{display:flex;align-items:flex-start;gap:8px;margin:12px 0 16px;cursor:pointer}.window-choice input{margin-top:3px;padding:0;flex:none}.window-choice small{display:block;color:var(--muted);margin-top:2px}",
    "[hidden]{display:none!important}",
    ".network{margin-top:24px;border:1px solid var(--line);background:var(--card);border-radius:12px}",
    ".network summary{display:flex;align-items:center;gap:12px;padding:16px;cursor:pointer;border-radius:inherit;line-height:1.5}",
    ".network summary::after{content:'';border:solid var(--muted);border-width:0 2px 2px 0;width:7px;height:7px;transform:rotate(45deg);margin-right:4px}",
    ".network[open] summary::after{transform:rotate(225deg)}",
    ".network summary span{flex:1;min-width:0}",
    ".network summary strong{display:block;font-size:14px}",
    ".network summary small{display:block;color:var(--muted);margin-top:2px}",
    ".network form{margin:0;padding:16px;border-top:1px solid var(--line);display:block}",
    ".network-current{border-bottom:1px solid var(--line);padding-bottom:16px;margin-bottom:16px}",
    ".network-label{font-size:12px}",
    ".network-current ul{list-style:none;margin:8px 0 0;padding:0;display:grid;gap:8px}",
    ".network-current li{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 12px;border:1px solid var(--line);border-radius:8px}",
    ".network-current code{overflow-wrap:anywhere;font-size:12px}",
    ".network-current button{flex-shrink:0;padding:4px 8px}",
    ".network-options{border:0;padding:0;margin:0 0 16px;display:grid;gap:8px}",
    ".network-options legend{padding:0;margin-bottom:8px;font-size:12px;font-weight:600}",
    ".network-options>label{display:flex;align-items:center;gap:8px;cursor:pointer}",
    ".network-options input[type=radio]{flex:none;width:16px;height:16px;margin:0;padding:0;accent-color:var(--fg)}",
    ".network-custom-port input[type=number]{width:128px;margin-left:auto}",
    ".network-password-controls{display:grid;grid-template-columns:1fr auto auto;gap:8px;align-items:center}",
    ".network-keep{display:flex;align-items:center;gap:8px;font-size:12px;cursor:pointer}",
    ".network-keep input{flex:none;width:16px;height:16px;margin:0;padding:0;accent-color:var(--fg)}",
    ".network-password-hint{font-size:12px;margin:0}",
    ".network-warnings{padding:12px;border-left:3px solid var(--line);background:color-mix(in srgb,var(--muted) 8%,transparent);border-radius:0 8px 8px 0}",
    ".network-warnings[data-sharing=true]{border-left-color:var(--danger);background:var(--danger-bg)}",
    ".network-warnings p{margin:0;font-size:12px;color:var(--fg)}",
    ".network-warnings[data-sharing=true] p:first-child{color:var(--danger)}",
    ".network-warnings[data-sharing=false] p:not(:last-child){display:none}",
    ".network-warnings p+p{margin-top:4px}",
    ".network-error{color:var(--danger);background:var(--danger-bg);padding:8px 12px;border-radius:8px;overflow-wrap:anywhere;font-size:12px}",
    ".network-error:not([hidden]){margin:12px 0}",
    ".network-current .network-error{margin:8px 0}",
    ".network-empty{font-size:12px;margin:8px 0 0}",
    ".network-footer{display:flex;justify-content:space-between;gap:12px;margin-top:16px}",
    ".network #cox-network-status{color:var(--fg);font-size:12px;margin:12px 0 0}",
    ".network :focus-visible{outline:2px solid var(--focus);outline-offset:2px}",
    "@media(max-width:620px){.network-password-controls{grid-template-columns:1fr 1fr}",
    ".network-password-controls input{grid-column:1/-1}",
    ".network-current li{align-items:flex-start}",
    ".network-custom-port{flex-wrap:wrap}",
    ".network-custom-port input[type=number]{width:100%;margin:0 0 0 24px}",
    ".network-footer button{flex:1}}",
    `</style><body><main id="cox-connections"><header>${icon ? `<img alt="" src="${escapeHtml(icon)}">` : ""}<h1>${labels.title}</h1></header><p>${labels.subtitle}</p>`,
    `<div id="cox-connection-error" class="error" role="alert" ${error ? "" : "hidden"}>${escapeHtml(error ?? "")}</div>`,
    `<section><h2>${labels.local}</h2><div class="local"><div><strong>${labels.local}</strong><span>${labels.localDetail}</span></div><button type="button" data-action="local">${labels.useLocal}</button></div></section>`,
    networkSection,
    `<section><h2>${labels.remote}</h2><label class="window-choice"><input id="cox-connection-new-window" type="checkbox"${snapshot.openInNewWindow ? " checked" : ""}><span>${labels.newWindow}<small>${labels.newWindowDetail}</small></span></label><div id="cox-connection-profiles" data-active-profile-id="${active?.kind === "remote" ? escapeHtml(active.profileId) : ""}" data-current-label="${labels.current}">${profiles}</div><template id="cox-connection-profile">${card()}</template>`,
    `<form id="cox-connection-form"><input id="cox-connection-name" aria-label="${labels.name}" placeholder="${labels.name}" value="${escapeHtml(draft?.name ?? "")}" autocomplete="off"><input id="cox-connection-origin" aria-label="${labels.origin}" placeholder="https://cox.example.com" value="${escapeHtml(draft?.origin ?? "")}" type="url" required autocomplete="url"><button type="submit">${labels.add}</button></form>`,
    `<p class="security">${labels.security}</p></section></main></body></html>`,
  ].join("");
}
