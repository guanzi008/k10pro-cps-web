(() => {
  "use strict";

  const BAND_LABELS = [
    "25–76 MHz",
    "108–136 MHz",
    "136–174 MHz",
    "174–350 MHz",
    "350–400 MHz",
    "400–470 MHz",
    "470–580 MHz",
  ];
  const AUDIO_LABELS = ["FM", "AM", "SSB", "CW"];
  const POWER_LABELS = ["低功率", "高功率", "超高功率"];
  const LEVEL_LABELS = { info: "记录", success: "完成", warning: "提醒", error: "错误" };
  const MAX_LOG_ROWS = 1200;

  const state = {
    boot: null,
    regionIndex: new Map(),
    ports: [],
    status: {},
    bluetoothPanel: null,
    deviceInfo: null,
    calibration: null,
    reconnectPort: null,
    portBusy: false,
    statusPolling: false,
    pollTimer: 0,
    backendBusy: false,
    backendOperation: "",
    busyRevision: 0,
    localActions: 0,
    localOperation: "",
    currentTab: "overview",
    project: null,
    projectLoaded: false,
    datExport: null,
    channels: [],
    channelsLoaded: false,
    channelSlotCount: 0,
    channelToken: "",
    channelOriginals: new Map(),
    channelIssueMap: new Map(),
    channelDrafts: new Map(),
    channelClipboard: [],
    channelDrag: 0,
    channelPage: 1,
    channelPageCount: 1,
    channelPageNumbers: [],
    channelVisibleSlots: [],
    selectedChannels: new Set(),
    editingVFO: null,
    vfos: [],
    vfosLoaded: false,
    settings: { groups: [], fields: [], group: "", loaded: false, original: new Map() },
    scanLists: [],
    scanListsLoaded: false,
    contacts: { kind: "dtmf", label: "DTMF 联系人", list: [], loaded: false },
    messages: [],
    messagesLoaded: false,
    dataPane: "scan",
    broadcast: newBroadcastState(),
    bands: { plan: null, scope: "active", group: 0, band: null },
    selectedRegionId: "",
    region: null,
    regionPreview: null,
    backup: null,
    firmware: null,
    firmwareWizard: null,
    resource: null,
    resourceBackup: null,
    picturePending: null,
    currentPicture: null,
    logs: [],
    unreadLogs: 0,
    confirmDialog: null,
    progressStage: "",
    progressResetTimer: 0,
  };

  const $ = (id) => document.getElementById(id);
  let titleBarInfo;

  window.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    return false;
  }, true);

  function make(tag, className = "", text = null) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== null && text !== undefined) node.textContent = String(text);
    return node;
  }

  function clearNode(node) {
    if (node) node.replaceChildren();
  }

  function setText(id, value) {
    const node = typeof id === "string" ? $(id) : id;
    if (node) node.textContent = value === null || value === undefined ? "" : String(value);
  }

  function setHidden(target, hidden) {
    const node = typeof target === "string" ? $(target) : target;
    if (node) node.classList.toggle("hidden", Boolean(hidden));
  }

  function fmtInt(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number.toLocaleString("zh-CN") : "—";
  }

  function fmtBytes(value) {
    const bytes = Number(value);
    if (!Number.isFinite(bytes) || bytes < 0) return "—";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes % 1024 === 0 ? 0 : 1)} KiB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  }

  function fmtAddress(value, width = 6) {
    const number = Number(value);
    return Number.isFinite(number) ? `0x${Math.max(0, number).toString(16).toUpperCase().padStart(width, "0")}` : "—";
  }

  function fmtMHz(hz) {
    const value = Number(hz);
    return Number.isFinite(value) ? (value / 1e6).toFixed(5) : "0.00000";
  }

  function fmtStep(hz) {
    const value = Number(hz);
    if (!Number.isFinite(value)) return "—";
    if (value % 1000 === 0) return `${value / 1000} kHz`;
    return `${(value / 1000).toFixed(3)} kHz`;
  }

  function toneEditorValue(tone) {
    const kind = Number(tone?.kind || 0);
    const value = Number(tone?.value || 0);
    if (kind === 0) return "";
    if (kind === 1) return (value / 10).toFixed(1);
    if (kind === 2 || kind === 3) return value.toString(8).padStart(3, "0");
    if (kind === 4 || kind === 5) return `0x${value.toString(16).toUpperCase().padStart(kind === 4 ? 6 : 6, "0")}`;
    return String(value);
  }

  function parseToneEditor(typeId, valueId, label) {
    const kind = Number.parseInt($(typeId).value, 10);
    return parseToneValues(kind, $(valueId).value, label);
  }

  function parseToneValues(kind, raw, label) {
    const text = String(raw || "").trim();
    if (kind === 0) return { kind: 0, value: 0 };
    if (!text) throw new Error(`${label}值不能为空。`);
    let value = 0;
    if (kind === 1) {
      if (!/^\d{1,3}(?:\.\d)?$/.test(text)) throw new Error(`${label} CTCSS 必须是带一位小数的 Hz 值。`);
      value = Math.round(Number.parseFloat(text) * 10);
      if (value < 600 || value > 2600) throw new Error(`${label} CTCSS 必须在 60.0–260.0 Hz。`);
    } else if (kind === 2 || kind === 3) {
      if (!/^[0-7]{1,3}$/.test(text)) throw new Error(`${label} DCS 必须是 000–777 八进制码。`);
      value = Number.parseInt(text, 8);
      if (value > 0x1ff) throw new Error(`${label} DCS 超出范围。`);
    } else if (kind === 4 || kind === 5) {
      const bits = kind === 4 ? 23 : 24;
      const normalized = text.replace(/^0x/i, "");
      if (!new RegExp(`^[0-9a-fA-F]{1,${Math.ceil(bits / 4)}}$`).test(normalized)) throw new Error(`${label} RAW 码无效。`);
      value = Number.parseInt(normalized, 16);
      if (value > (bits === 23 ? 0x7fffff : 0xffffff)) throw new Error(`${label} RAW 码超出范围。`);
    } else {
      throw new Error(`${label}类型无效。`);
    }
    return { kind, value };
  }

  function shortHash(value, size = 12) {
    const text = String(value || "");
    return text.length > size ? text.slice(0, size) : text || "—";
  }

  function basename(path) {
    const text = String(path || "");
    const parts = text.split(/[\\/]/);
    return parts[parts.length - 1] || text || "—";
  }

  function nowTime() {
    return new Date().toLocaleTimeString("zh-CN", { hour12: false });
  }

  function deviceBusy() {
    return state.backendBusy || state.localActions > 0;
  }

  function connected() {
    return Boolean(state.status && state.status.connected);
  }

  function needsAuthentication() {
    const status = state.status || {};
    return connected() && !status.offline && Boolean(status.authenticationRequired) && !Boolean(status.authenticated);
  }

  function readable() {
    return connected() && !needsAuthentication();
  }

  function writable() {
    return connected() && Boolean(state.status.canWrite);
  }

  function bridgeAvailable() {
    return Boolean(window.guigo && typeof window.guigo.call === "function");
  }

  const portableHost = window.k10Host;

  function call(name, args = {}, options = {}) {
    if (!bridgeAvailable()) {
      return Promise.reject(new Error("未检测到 guigo 桥接。请从 CPS 主程序启动界面。"));
    }
    return window.guigo.call(name, args, options);
  }

  function applyTitleBarInfo(info) {
    if (!info || !(info.height > 0)) return;
    titleBarInfo = info;
    layoutTitleBar();
  }

  function layoutTitleBar() {
    const info = titleBarInfo;
    if (!info) return;
    // WebKitGTK 对页面应用字体 DPI。outerWidth 是原生窗口宽度，innerWidth 是页面宽度。
    const scale = state.boot?.platform === "linux" && window.innerWidth > 0 && window.outerWidth > 0
      ? window.innerWidth / window.outerWidth : 1;
    const cssScale = Math.abs(scale - 1) < 0.02 ? 1 : scale;
    const bar = $("appTitleBar");
    document.documentElement.style.setProperty("--titlebar-height", `${info.height * cssScale}px`);
    bar.style.setProperty("--titlebar-left", `${info.left * cssScale}px`);
    bar.style.setProperty("--titlebar-right", `${info.right * cssScale}px`);
    bar.dataset.active = String(info.active);
  }

  function errorMessage(error) {
    if (!error) return "未知错误";
    if (typeof error === "string") return error;
    return String(error.message || error.error || error);
  }

  function isCanceled(error) {
    if (!error) return false;
    const message = errorMessage(error);
    return error.name === "AbortError" || /dialog canceled|context canceled|operation canceled|已取消/i.test(message);
  }

  function toast(kind, title, message, timeout = 5200) {
    const normalized = ["info", "success", "warning", "error"].includes(kind) ? kind : "info";
    const stack = $("toastStack");
    if (!stack) return;
    while (stack.children.length >= 4) stack.firstElementChild.remove();
    const item = make("div", `toast toast-${normalized}`);
    const body = make("div", "toast-body");
    body.append(make("span", "toast-title", title || "提示"), document.createTextNode(message || ""));
    const close = make("button", "toast-close", "×");
    close.type = "button";
    close.setAttribute("aria-label", "关闭通知");
    close.addEventListener("click", () => item.remove());
    item.append(body, close);
    stack.append(item);
    const dismiss = () => item.remove();
    const timer = window.setTimeout(dismiss, timeout);
    close.addEventListener("click", () => window.clearTimeout(timer), { once: true });
  }

  function addLog(level, message) {
    const normalized = ["info", "success", "warning", "error"].includes(level) ? level : "info";
    const entry = { level: normalized, message: String(message || ""), time: nowTime() };
    state.logs.push(entry);
    if (state.logs.length > MAX_LOG_ROWS) state.logs.splice(0, state.logs.length - MAX_LOG_ROWS);
    const list = $("logList");
    if (!list) return;
    const empty = list.querySelector(".empty-state");
    if (empty) empty.remove();
    list.append(logRow(entry));
    while (list.children.length > MAX_LOG_ROWS) list.firstElementChild.remove();
    if (state.currentTab === "logs") {
      list.scrollTop = list.scrollHeight;
      setLogBadge(0);
    } else {
      setLogBadge(state.unreadLogs + 1);
    }
  }

  function logRow(entry) {
    const row = make("div", `log-entry log-${entry.level}`);
    row.append(
      make("span", "log-time", entry.time),
      make("span", "log-level", LEVEL_LABELS[entry.level] || entry.level.toUpperCase()),
      make("span", "log-message", entry.message),
    );
    return row;
  }

  function renderLogs() {
    const list = $("logList");
    if (!list) return;
    clearNode(list);
    if (!state.logs.length) {
      list.append(make("div", "empty-state", "暂无日志。"));
      return;
    }
    const fragment = document.createDocumentFragment();
    state.logs.forEach((entry) => fragment.append(logRow(entry)));
    list.append(fragment);
    list.scrollTop = list.scrollHeight;
  }

  function setLogBadge(count) {
    state.unreadLogs = Math.max(0, Number(count) || 0);
    const badge = $("logBadge");
    if (!badge) return;
    badge.textContent = state.unreadLogs > 99 ? "99+" : String(state.unreadLogs);
    badge.classList.toggle("hidden", state.unreadLogs === 0);
  }

  function reportError(error, action = "") {
    if (isCanceled(error)) return;
    const message = errorMessage(error);
    const prefix = action ? `${action}：` : "";
    addLog("error", prefix + message);
    if (error?.code === "hidden_unlock_required") {
      openHiddenAuth();
    } else if (error && error.code === "busy") {
      toast("warning", "操作冲突", message);
    } else if (error && error.code === "confirmation_required") {
      toast("warning", "需要确认", message);
    } else {
      toast("error", action || "操作失败", message);
    }
  }

  async function runExclusive(label, task, { inlineError = false } = {}) {
    if (state.localActions > 0) {
      toast("warning", "当前繁忙", "另一项操作正在进行。");
      return { ok: false, canceled: false, error: new Error("busy") };
    }
    state.localActions += 1;
    state.localOperation = label;
    if (!state.backendBusy) resetProgress();
    applyBusyState();
    syncAvailability();
    try {
      const value = await task();
      return { ok: true, canceled: false, value };
    } catch (error) {
      if (isCanceled(error)) return { ok: false, canceled: true, error };
      if (inlineError) addLog("error", `${label}：${errorMessage(error)}`);
      else reportError(error, label);
      return { ok: false, canceled: false, error };
    } finally {
      state.localActions = Math.max(0, state.localActions - 1);
      if (state.localActions === 0) state.localOperation = "";
      applyBusyState();
      syncAvailability();
    }
  }

  function applyBusyState() {
    const busy = deviceBusy();
    const strip = $("busyStrip");
    setHidden(strip, !busy || firmwareStepRunning());
    strip.setAttribute("aria-busy", String(busy));
    setText("busyTitle", busy ? state.backendOperation || state.localOperation || "处理中" : "");
    const dot = $("connectionDot");
    if (dot) dot.classList.toggle("busy", busy);
  }

  function updateBackendBusy(payload) {
    const busy = Boolean(payload?.busy);
    const operation = busy ? String(payload?.operation || "") : "";
    const changed = busy !== state.backendBusy || operation !== state.backendOperation;
    state.backendBusy = busy;
    state.backendOperation = operation;
    if (changed && !busy) {
      window.clearTimeout(state.progressResetTimer);
      state.progressResetTimer = window.setTimeout(() => {
        if (!deviceBusy()) resetProgress();
      }, 900);
    }
    return changed;
  }

  function resetProgress() {
    state.progressStage = "";
    for (const [fill, label] of [["progressFill", "progressLabel"], ["firmwareProgressFill", "firmwareProgressLabel"]]) {
      $(fill).classList.remove("indeterminate");
      $(fill).style.width = "0%";
      setText(label, "");
    }
  }

  function applyProgress(payload) {
    if (!payload) return;
    window.clearTimeout(state.progressResetTimer);
    const stage = String(payload.stage || "");
    const done = Number(payload.done) || 0;
    const total = Number(payload.total) || 0;
    if (stage !== state.progressStage) state.progressStage = stage;
    const inWizard = firmwareStepRunning();
    if (inWizard && state.firmwareWizard.controller?.signal.aborted) return;
    const fill = $(inWizard ? "firmwareProgressFill" : "progressFill");
    const label = inWizard ? "firmwareProgressLabel" : "progressLabel";
    if (total > 0) {
      const percent = Math.max(0, Math.min(100, (done / total) * 100));
      fill.classList.remove("indeterminate");
      fill.style.width = `${percent.toFixed(2)}%`;
      setText(label, `${payload.message || stage} · ${fmtInt(done)} / ${fmtInt(total)}`);
    } else {
      fill.classList.add("indeterminate");
      setText(label, payload.message || stage || "处理中…");
    }
  }

  function writableNote(status = state.status || {}) {
    if (!status.connected) return "连接设备后显示";
    if (status.offline) return "离线工程 · 不写设备";
    if (status.canWrite) return "可写 · 凭据区在认证页修改";
    if (status.authenticationRequired && !status.authenticated) return "需要编程密码";
    if (Number(status.passwordValid) !== 0 && Number(status.passwordValid) !== 1) return `密码状态 0x${Number(status.passwordValid || 0).toString(16).toUpperCase().padStart(2, "0")} · 不发送猜测密码`;
    if (!status.writeVersionSupported) return "当前版本只允许读取，写频支持 8.01.xx 和 8.02.xx";
    return "当前状态不可写";
  }

  function renderSecurityStatus() {
    const status = state.status || {};
    const isConnected = connected();
    const offline = Boolean(isConnected && status.offline);
    const authRequired = needsAuthentication();
    const passwordValid = Number(status.passwordValid || 0);
    const startLock = Number(status.startLockFlag || 0);
    setText("securityPasswordState", !isConnected || offline ? "不适用" : passwordValid === 0 ? "未设置" : passwordValid === 1 ? (status.authenticated ? "已设置 · 已认证" : "已设置 · 需认证") : `未知 0x${passwordValid.toString(16).toUpperCase().padStart(2, "0")}`);
    setText("securityAuthState", !isConnected ? "未连接" : offline ? "离线工程不适用" : authRequired ? "需要认证" : status.authenticated ? "已认证 · 本次会话有效" : "无需认证");
    setText("securityLockState", !isConnected || offline ? "不适用" : startLock === 0 ? "未报告锁定" : `保护中（0x${startLock.toString(16).toUpperCase().padStart(2, "0")}）`);
    setText("securityVersionState", !isConnected ? "未知" : `${status.version || "?"} · 参数版本 ${Number(status.paramsVersion || 0)}`);
    setText("securityWriteState", !isConnected ? "未知" : offline ? "离线可编辑" : status.writeVersionSupported ? (status.canWrite ? "可写" : "等待权限") : "只读版本");
    setText("securityWritableNote", writableNote(status));
    let startupHint = "连接电台后查看保护状态。";
    if (isConnected && !offline) {
      if (startLock === 1) startupHint = "电台正等待开机解锁。请在电台上输入原来的 6 位密码，进入主屏后重新连接 CPS。";
      else if (startLock !== 0) startupHint = "电台报告未知的开机保护状态。请在电台上确认状态后重连。";
      else startupHint = status.canWrite ? "设置时请输入完整的 6 位数字，包括开头的 0。" : writableNote(status);
    }
    setText("startupPasswordHint", startupHint);
    setText("authHint", !isConnected ? "连接电台后可验证编程密码。" : offline ? "当前正在编辑离线工程。" : authRequired ? "输入电台的编程密码。验证失败后请重新连接。" : status.authenticated ? "当前连接已通过验证。" : "电台无需编程密码。");
    setHidden("authBadge", !authRequired);
  }

  function applyStatus(status, { keepDeviceDrafts = false } = {}) {
    if (!status || typeof status !== "object") return;
    // Operation replies may still carry a snapshot captured before their busy-false event.
    const wasConnected = connected();
    const wasAuthenticationRequired = needsAuthentication();
    state.status = status;
    const dot = $("connectionDot");
    if (dot) {
      dot.classList.toggle("connected", Boolean(status.connected));
      dot.classList.toggle("busy", deviceBusy());
    }
    const offline = Boolean(status.connected && status.offline);
    const authRequired = needsAuthentication();
    const connectionSuffix = authRequired ? " · 待认证" : !status.canWrite ? " · 只读" : "";
    const bluetooth = status.transport === "bluetooth";
    setText("connectionText", offline ? "离线工程" : status.connected ? `${bluetooth ? "蓝牙已连接" : "已连接"}${connectionSuffix}` : "未连接");
    const port = status.port || status.device || "";
    setText("connectionProject", offline ? status.project || "未命名工程" : "");
    setText("deviceVersion", offline ? "离线工程" : status.connected ? "已连接电台" : "未连接电台");
    let deviceHint = "可用数据线或低功耗蓝牙连接。";
    if (portableHost?.mode === "android") deviceHint = "使用机身 USB OTG，或在手台进入蓝牙写频页后搜索。";
    else if (portableHost) {
      if (portableHost.serialAvailable) deviceHint = portableHost.bluetoothAvailable
        ? "接好数据线并授权 USB，或在浏览器中选择蓝牙电台。"
        : "接好数据线后，点「授权 USB…」选择电台串口。";
      else if (portableHost.bluetoothAvailable) deviceHint = "在手台进入蓝牙写频页后，点「蓝牙连接…」选择电台。";
      else deviceHint = "可打开 DAT 离线工程。连接电台需使用支持 Web Serial 或 Web Bluetooth 的浏览器。";
    }
    setText("deviceMeta", offline ? status.project || "未命名工程" : status.connected
      ? (bluetooth ? status.bluetooth?.name || "蓝牙写频" : port)
      : deviceHint);
    renderDeviceDetails();
    const flags = $("deviceFlags");
    clearNode(flags);
    if (status.connected && !offline) {
      if (authRequired) flags.append(make("span", "chip chip-warning", "需要编程密码"));
      if (Number(status.startLockFlag || 0) !== 0) flags.append(make("span", "chip chip-warning", "开机密码保护"));
    }
    setText("disconnectBtn", offline ? "关闭工程" : "断开连接");
    renderProjectStatus();
    if (wasConnected && !status.connected) {
      if ($("hiddenAuthDialog").open) $("hiddenAuthDialog").close();
      if (!keepDeviceDrafts) resetDeviceState();
    }
    renderSecurityStatus();
    if (authRequired && !wasAuthenticationRequired && !state.firmwareWizard) switchTab("security");
    applyBusyState();
    syncAvailability();
  }

  function setSelectOptions(select, items, placeholder = "", preferred = "") {
    if (!select) return "";
    const fragment = document.createDocumentFragment();
    const first = make("option", "", placeholder);
    first.value = "";
    fragment.append(first);
    for (const item of items) {
      const option = make("option", "", item.label);
      option.value = item.value;
      fragment.append(option);
    }
    const values = new Set(items.map((item) => item.value));
    const selected = values.has(preferred) ? preferred : "";
    select.replaceChildren(fragment);
    select.value = selected;
    return selected;
  }

  function renderPortSelects({ initial = false } = {}) {
    const ports = Array.isArray(state.ports) ? state.ports : [];
    const appItems = ports.map((port) => ({
      value: String(port.path || port.device || ""),
      label: port.normalRadio ? `${port.path || port.device} · 电台 USB` : String(port.path || port.device || "串口"),
    }));
    const previous = state.reconnectPort;
    let appPreferred = $("portSelect")?.value || "";
    if (previous) {
      const matches = ports.filter((port) => previous.serial
        ? port.serial === previous.serial && port.vid === previous.vid && port.pid === previous.pid
        : port.path === previous.path || (previous.normalRadio && port.normalRadio));
      appPreferred = (matches.find((port) => port.path === previous.path) || (matches.length === 1 ? matches[0] : null))?.path || "";
    }
    const appSelected = setSelectOptions($("portSelect"), appItems, ports.length ? "请选择串口" : "尚未发现串口", appPreferred);
    if (!previous && (!appSelected || initial) && ports.length) {
      const normal = ports.find((port) => port.normalRadio);
      const candidate = normal || ports[0];
      $("portSelect").value = String(candidate.path || candidate.device || "");
    }

    const firmwareItems = ports.map((port) => ({
      value: String(port.path || port.device || ""),
      label: port.product ? `${port.path || port.device} · ${port.product}` : String(port.path || port.device || "串口"),
    }));
    const firmwarePreferred = $("firmwarePort")?.value || "";
    setSelectOptions($("firmwarePort"), firmwareItems, "自动检测", firmwarePreferred);
    syncAvailability();
  }

  function updatePortList(ports, { initial = false, force = false } = {}) {
    if (!initial && !force && JSON.stringify(state.ports) === JSON.stringify(ports)) return;
    state.ports = ports;
    renderPortSelects({ initial });
  }

  async function refreshPorts({ initial = false, silent = false } = {}) {
    if (state.portBusy) return;
    state.portBusy = true;
    syncAvailability();
    try {
      const result = await call("listPorts", {});
      updatePortList(Array.isArray(result?.ports) ? result.ports : [], { initial });
      if (!silent) {
        const count = state.ports.length;
        toast(count ? "success" : "info", count ? "串口已刷新" : "未发现串口", count ? `发现 ${count} 个串口。` : "请检查 USB 连接和系统串口权限。");
      }
    } catch (error) {
      if (!silent) reportError(error, "刷新串口");
    } finally {
      state.portBusy = false;
      syncAvailability();
    }
  }

  async function chooseWebPort(selectID) {
    if (!portableHost?.chooseSerial) return;
    const result = await runExclusive("授权 USB", () => portableHost.chooseSerial());
    if (!result.ok) return;
    await refreshPorts({ silent: true });
    $(selectID).value = result.value;
    if (selectID === "firmwarePort") clearFirmwareProbeFeedback();
    else state.reconnectPort = null;
    syncAvailability();
  }

  async function refreshStatus({ silent = true } = {}) {
    if (state.statusPolling) return;
    const previous = state.status;
    const revision = state.busyRevision;
    state.statusPolling = true;
    try {
      const status = await call("status", {});
      if (state.status !== previous || state.busyRevision !== revision || state.localActions > 0) return;
      updateBackendBusy(status);
      applyStatus(status);
    } catch (error) {
      if (!silent) reportError(error, "读取状态");
    } finally {
      state.statusPolling = false;
    }
  }

  async function pollConnection() {
    if (document.hidden || state.statusPolling || state.portBusy || state.localActions > 0) return;
    const previous = state.status;
    const revision = state.busyRevision;
    state.statusPolling = true;
    try {
      const result = await call("pollConnection", {});
      if (state.status !== previous || state.busyRevision !== revision || state.portBusy || state.localActions > 0) return;
      const busyChanged = result.status && updateBackendBusy(result.status);
      const lost = previous.connected && previous.transport === "serial" && result.status && !result.status.connected;
      if (lost) {
        state.reconnectPort = state.ports.find((port) => port.path === previous.port) || { path: previous.port, normalRadio: previous.normalRadio };
        const keepDeviceDrafts = hasDeviceDrafts();
        if (state.confirmDialog) settleConfirm(false);
        applyStatus(result.status, { keepDeviceDrafts });
        toast("info", "串口已断开", keepDeviceDrafts ? "草稿暂留在当前页面。插回后可建立新连接。" : "插回数据线后可直接点击连接。");
      } else if (result.status && (busyChanged || JSON.stringify(previous) !== JSON.stringify(result.status))) {
        applyStatus(result.status);
      }
      if (Array.isArray(result.ports)) updatePortList(result.ports, { force: Boolean(lost) });
    } catch (error) {
      console.warn("串口状态读取失败", error);
    } finally {
      state.statusPolling = false;
    }
  }

  function clearSecurityInputs() {
    for (const id of ["authPassword", "startupPassword", "programmingCurrentPassword", "programmingNewPassword", "programmingConfirmPassword"]) {
      const input = $(id);
      if (input) input.value = "";
    }
    if ($("startupPasswordDisable")) $("startupPasswordDisable").checked = false;
    if ($("programmingPasswordDisable")) $("programmingPasswordDisable").checked = false;
    setFormError("authError", "");
    setFormError("startupPasswordError", "");
    setFormError("programmingPasswordError", "");
    syncAvailability();
  }

  function resetDeviceState() {
    state.deviceInfo = null;
    state.calibration = null;
    renderDeviceDetails();
    renderCalibration();
    clearSecurityInputs();
    state.projectLoaded = false;
    state.datExport = null;
    state.channels = [];
    state.channelsLoaded = false;
    state.channelSlotCount = 0;
    state.channelToken = "";
    state.channelOriginals.clear();
    state.channelIssueMap.clear();
    state.channelPage = 1;
    state.channelPageCount = 1;
    state.channelPageNumbers = [];
    state.channelVisibleSlots = [];
    state.channelDrag = 0;
    clearChannelDraftState();
    closeChannelEditor();
    $("channelSearch").value = "";
    $("channelBandFilter").value = "";
    $("channelScope").value = "all";
    state.vfos = [];
    state.vfosLoaded = false;
    state.settings = { groups: [], fields: [], group: "", loaded: false, original: new Map() };
    state.scanLists = [];
    state.scanListsLoaded = false;
    state.contacts = { kind: String($("contactKind")?.value || "dtmf"), label: "", list: [], loaded: false };
    state.messages = [];
    state.messagesLoaded = false;
    state.broadcast = newBroadcastState($("broadcastChip").value);
    state.bands = { plan: null, scope: "active", group: 0, band: null };
    state.currentPicture = null;
    if (state.region) {
      state.region.original = null;
      state.region.draft = null;
      state.region.sha256 = "";
      state.region.blocks = 0;
      state.region.preview = null;
      state.region.parseValid = false;
      state.region.dirty = false;
    }
    state.regionPreview = null;
    renderChannelTable();
    renderRegionPanel();
    renderPictureFrame($("currentPictureFrame"), null, "未读取");
    renderVFOs();
    renderSettings();
    renderScanLists();
    renderContacts();
    renderMessages();
    renderBroadcast();
    renderBands();
    setHidden("channelCsvSummary", true);
    setHidden("projectSummary", true);
    setHidden("projectWarnings", true);
    renderProjectStatus();
  }

  function applyBootstrap(boot) {
    state.boot = boot || {};
    layoutTitleBar();
    state.regionIndex.clear();
    for (const region of Array.isArray(boot.regions) ? boot.regions : []) state.regionIndex.set(region.id, region);

    const stepSelect = $("chStep");
    if (stepSelect) {
      clearNode(stepSelect);
      const steps = Array.isArray(boot.steps) ? boot.steps : [];
      steps.forEach((step, index) => {
        const option = make("option", "", `${index} · ${fmtStep(step)}`);
        option.value = String(index);
        stepSelect.append(option);
      });
    }
    const scanSelect = $("chScanList");
    if (scanSelect) {
      clearNode(scanSelect);
      const nullOption = make("option", "", "无（Null）");
      nullOption.value = "255";
      scanSelect.append(nullOption);
      const allOption = make("option", "", "扫描所有信道");
      allOption.value = "32";
      scanSelect.append(allOption);
      for (let index = 0; index < 32; index += 1) {
        const option = make("option", "", `扫描列表 ${index + 1}`);
        option.value = String(index);
        scanSelect.append(option);
      }
    }
    const bandFilter = $("channelBandFilter");
    if (bandFilter) {
      clearNode(bandFilter);
      const all = make("option", "", "全部频段");
      all.value = "";
      bandFilter.append(all);
      BAND_LABELS.forEach((label, index) => {
        const option = make("option", "", label);
        option.value = String(index);
        bandFilter.append(option);
      });
    }
    renderRegionList();
    const firstRegion = (Array.isArray(boot.regions) ? boot.regions : [])[0];
    if (firstRegion) {
      void selectRegion(firstRegion.id, { skipGuard: true });
    }
    if (boot.status) {
      updateBackendBusy(boot.status);
      applyStatus(boot.status);
    }
  }

  function switchTab(name) {
    const previousTab = state.currentTab;
    const valid = document.querySelector(`.view[data-view="${name}"]`);
    if (!valid) return;
    if (previousTab === "security" && name !== "security") clearSecurityInputs();
    state.currentTab = name;
    if (portableHost) $("mobileNavigation").value = name;
    document.querySelectorAll(".nav-item[data-tab]").forEach((button) => {
      const selected = button.dataset.tab === name;
      button.classList.toggle("active", selected);
      if (selected) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });
    document.querySelectorAll(".view[data-view]").forEach((view) => {
      view.classList.toggle("active", view.dataset.view === name);
    });
    if (name !== previousTab) {
      document.querySelector(".main-area").scrollTop = 0;
      if (portableHost) document.querySelector(".app-shell").scrollTop = 0;
    }
    if (name === "logs") {
      setLogBadge(0);
      const list = $("logList");
      if (list) list.scrollTop = list.scrollHeight;
    }
    syncAvailability();
  }

  function channelLabel(number) {
    return `CH${String(number).padStart(3, "0")}`;
  }

  function aprsTxChannelChoices() {
    const choices = [[0, "当前信道"], ...Array.from({ length: 8 }, (_, index) => [index + 1, `APRS 频率 ${index + 1}`])];
    if (state.status?.aprsTxChannelABSupported) choices.push([9, "对应信道 A"], [10, "对应信道 B"]);
    return choices;
  }

  function channelColumns() {
    const options = (labels) => labels.map((label, index) => [index, label]);
    return [
      { key: "name", label: "名称", wide: true },
      { key: "rxMHz", label: "接收 MHz", decimal: true },
      { key: "txMHz", label: "发射 MHz", decimal: true },
      { key: "narrow", label: "带宽", choices: [["false", "宽带"], ["true", "窄带"]] },
      { key: "power", label: "功率", choices: options(POWER_LABELS) },
      { key: "audio", label: "解调", choices: options(AUDIO_LABELS) },
      { key: "step", label: "步进", choices: options((state.boot?.steps || []).map(fmtStep)) },
      { key: "rxKind", label: "接收亚音类型", choices: options(["无", "CTCSS", "DCS-N", "DCS-I", "RAW23", "RAW24"]) },
      { key: "rxValue", label: "接收亚音值" },
      { key: "txKind", label: "发射亚音类型", choices: options(["无", "CTCSS", "DCS-N", "DCS-I", "RAW23", "RAW24"]) },
      { key: "txValue", label: "发射亚音值" },
      { key: "scanList", label: "扫描列表", choices: [[255, "无"], ...options(Array.from({ length: 32 }, (_, i) => "列表 " + (i + 1))), [32, "全部"]] },
      { key: "squelch", label: "静噪", choices: options(Array.from({ length: 10 }, (_, i) => i)) },
      { key: "scrambler", label: "扰频", choices: options(["关闭", ...Array.from({ length: 10 }, (_, i) => i + 1)]) },
      { key: "reverse", label: "倒频", checkbox: true },
      { key: "busyLockout", label: "繁忙禁发", checkbox: true },
      { key: "signaling", label: "接收选呼", checkbox: true },
      { key: "pttId", label: "PTT-ID", choices: options(["关闭", "开始", "结束", "开始和结束"]) },
      { key: "signalingSystem", label: "信令", choices: options(["DTMF", "5TONE"]) },
      { key: "aprsPtt", label: "APRS PTT", choices: options(["关闭", "开始", "结束"]) },
      { key: "aprsTxChannel", label: "APRS 发射", choices: aprsTxChannelChoices() },
      { key: "aprsReceive", label: "APRS 接收", checkbox: true },
    ];
  }

  function channelCellValues(base) {
    const receive = Number(base?.frequencyHz || 0);
    const direction = Number(base?.direction || 0) & 15;
    const offset = Number(base?.offsetHz || 0);
    const transmit = receive + (direction === 1 ? offset : direction === 2 ? -offset : 0);
    return {
      name: base?.name || "",
      rxMHz: receive ? fmtMHz(receive) : "",
      txMHz: transmit > 0 ? fmtMHz(transmit) : "",
      narrow: String(Boolean(base?.narrow)),
      power: String(base?.power ?? 1),
      audio: String(base?.audio ?? 0),
      step: String(base?.step ?? 0),
      rxKind: String(base?.rxTone?.kind ?? 0),
      rxValue: toneEditorValue(base?.rxTone),
      txKind: String(base?.txTone?.kind ?? 0),
      txValue: toneEditorValue(base?.txTone),
      scanList: String(base?.scanList ?? 255),
      squelch: String(base?.squelch ?? 1),
      scrambler: String(base?.scrambler ?? 0),
      reverse: Boolean(base?.reverse),
      busyLockout: Boolean(base?.busyLockout),
      signaling: Boolean(base?.signaling),
      pttId: String(base?.pttId ?? 0),
      signalingSystem: String(base?.signalingSystem ?? 0),
      aprsPtt: String(base?.aprsPtt ?? 0),
      aprsTxChannel: String(base?.aprsTxChannel ?? 0),
      aprsReceive: Boolean(base?.aprsReceive),
    };
  }

  function channelSlotDraft(number) {
    const existing = state.channelDrafts.get(number);
    if (existing) return { ...existing, fields: { ...existing.fields } };
    return state.channelOriginals.has(number)
      ? { source: number, clear: false, fields: {} }
      : { source: 0, clear: true, fields: {} };
  }

  function setChannelSlotDraft(number, draft) {
    const hadRecord = state.channelOriginals.has(number) || state.channelIssueMap.has(number);
    if ((draft.clear && !hadRecord) || (draft.source === number && !Object.keys(draft.fields).length)) {
      state.channelDrafts.delete(number);
    } else {
      state.channelDrafts.set(number, draft);
    }
    if (draft.clear) state.selectedChannels.delete(number);
  }

  function channelGridRow(number) {
    const draft = state.channelDrafts.get(number);
    const source = draft ? draft.source : number;
    const base = state.channelOriginals.get(source);
    const values = { ...channelCellValues(base), ...draft?.fields };
    const issue = !draft ? state.channelIssueMap.get(number) : "";
    const active = Boolean(!draft?.clear && (base || Object.keys(draft?.fields || {}).length));
    return {
      number,
      values,
      active,
      issue,
      band: base?.band,
      status: draft ? (draft.clear ? "待清空" : "待写入") : issue || (base ? base.bandName : "空槽"),
    };
  }

  function changeChannelPage(page) {
    state.channelPage = page;
    $("channelTableScroll").scrollTop = 0;
    renderChannelTable();
  }

  function makeGridControl(field, current) {
    const control = make(field.choices ? "select" : "input");
    if (field.choices) {
      for (const [value, label] of field.choices) {
        const option = make("option", "", String(label));
        option.value = String(value);
        control.append(option);
      }
      if (!field.choices.some(([value]) => String(value) === current)) {
        const option = make("option", "", "原值 " + current);
        option.value = current;
        control.append(option);
      }
    } else {
      control.type = field.checkbox ? "checkbox" : "text";
      if (field.decimal) control.inputMode = "decimal";
    }
    if (field.checkbox) control.checked = current;
    else control.value = current;
    return control;
  }

  function addChannelCell(row, number, field, current) {
    const cell = make("td", field.wide ? "channel-cell channel-cell-wide" : "channel-cell");
    const control = makeGridControl(field, current);
    if (field.key === "name") control.maxLength = 16;
    control.dataset.channelField = field.key;
    control.setAttribute("aria-label", channelLabel(number) + " " + field.label);
    control.addEventListener(field.choices || field.checkbox ? "change" : "input", () => {
      const draft = channelSlotDraft(number);
      const previous = channelCellValues(state.channelOriginals.get(draft.source))[field.key];
      const value = field.checkbox ? control.checked : control.value;
      draft.clear = false;
      if (value === previous) delete draft.fields[field.key];
      else draft.fields[field.key] = value;
      if (draft.source === 0 && !Object.keys(draft.fields).length) {
        state.channelDrafts.delete(number);
        if (state.channelOriginals.has(number) || state.channelIssueMap.has(number)) {
          renderChannelTable();
          return;
        }
      } else {
        setChannelSlotDraft(number, draft);
      }

      const updated = channelGridRow(number);
      row.classList.toggle("channel-row-draft", state.channelDrafts.has(number));
      row.querySelector(".channel-slot-status").textContent = updated.status || "";
      const select = row.querySelector("input[data-channel-select]");
      select.dataset.hasRecord = String(updated.active);
      if (!updated.active) state.selectedChannels.delete(number);
      row.querySelector(".channel-clear").dataset.hasRecord = String(updated.active || Boolean(updated.issue));
      state.channelPageNumbers = [...$("channelTableBody").querySelectorAll('input[data-channel-select][data-has-record="true"]')].map((item) => Number(item.dataset.channelSelect));
      syncAvailability();
    });
    cell.append(control);
    row.append(cell);
  }

  function moveChannelDraft(from, to) {
    const slots = state.channelVisibleSlots;
    const start = slots.indexOf(from);
    const end = slots.indexOf(to);
    if (!writable() || start < 0 || end < 0 || start === end) return;
    const low = Math.min(start, end);
    const high = Math.max(start, end);
    const affected = slots.slice(low, high + 1);
    if (affected.some((number) => channelGridRow(number).issue)) {
      toast("warning", "当前范围有异常槽位", "先处理这些槽位再拖动排序。");
      return;
    }
    const entries = affected.map(channelSlotDraft);
    const [moved] = entries.splice(start - low, 1);
    entries.splice(end - low, 0, moved);
    affected.forEach((number, i) => setChannelSlotDraft(number, entries[i]));
    state.selectedChannels.clear();
    renderChannelTable();
  }

  function renderChannelTable() {
    const body = $("channelTableBody");
    const columns = channelColumns();
    const head = $("channelTableHead");
    if (head.children.length === 3) {
      for (const field of columns) head.append(make("th", "", field.label));
      head.append(make("th", "", "状态"), make("th", "", "操作"));
    }
    clearNode(body);
    if (!state.channelsLoaded) {
      const row = body.insertRow();
      const cell = row.insertCell();
      cell.colSpan = head.children.length;
      cell.append(make("div", "empty-state", connected() ? "点击「读取信道」载入表格。" : "连接电台或打开工程后读取信道。"));
      setText("channelCount", "尚未读取");
      setText("channelPageStatus", "第 1 / 1 页");
      return;
    }

    const all = $("channelScope").value === "all";
    const query = $("channelSearch").value.trim().toLocaleLowerCase();
    const band = $("channelBandFilter").value;
    const rows = Array.from({ length: state.channelSlotCount }, (_, i) => channelGridRow(i + 1)).filter((row) => {
      if (!all && !row.active) return false;
      if (band !== "" && String(row.band) !== band) return false;
      return !query || [channelLabel(row.number), row.values.name, row.values.rxMHz, row.values.txMHz, row.status]
        .join(" ").toLocaleLowerCase().includes(query);
    });
    const pageSize = Number($("channelPageSize").value);
    const total = Math.max(1, Math.ceil(rows.length / pageSize));
    state.channelPageCount = total;
    state.channelPage = Math.min(Math.max(1, state.channelPage), total);
    const first = (state.channelPage - 1) * pageSize;
    const page = rows.slice(first, first + pageSize);
    state.channelVisibleSlots = page.map((row) => row.number);
    state.channelPageNumbers = page.filter((row) => row.active).map((row) => row.number);
    const range = page.length ? ` · ${first + 1}–${first + page.length} / ${rows.length} 行` : "";
    setText("channelPageStatus", `第 ${state.channelPage} / ${total} 页${range}`);
    setText("channelCount", `${fmtInt(state.channelSlotCount)} 槽 · 已读有效 ${fmtInt(state.channels.length)} 条`);

    if (!page.length) {
      const row = body.insertRow();
      const cell = row.insertCell();
      cell.colSpan = head.children.length;
      cell.append(make("div", "empty-state", "没有符合条件的信道。"));
    }
    const tableRows = document.createDocumentFragment();
    for (const item of page) {
      const { number, values, active, issue, status } = item;
      const row = make("tr", state.channelDrafts.has(number) ? "channel-row-draft" : "");
      const dragCell = make("td", "channel-drag-col");
      const handle = make("span", "channel-drag-handle", "↕");
      handle.title = "拖动本页信道排序";
      handle.draggable = writable();
      handle.addEventListener("dragstart", (event) => {
        if (!writable() || deviceBusy()) {
          event.preventDefault();
          return;
        }
        state.channelDrag = number;
        event.dataTransfer.setData("text/plain", String(number));
        event.dataTransfer.effectAllowed = "move";
      });
      handle.addEventListener("dragend", () => { state.channelDrag = 0; });
      row.addEventListener("dragover", (event) => {
        if (state.channelDrag && state.channelDrag !== number) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
        }
      });
      row.addEventListener("drop", (event) => {
        if (!state.channelDrag) return;
        event.preventDefault();
        moveChannelDraft(state.channelDrag, number);
        state.channelDrag = 0;
      });
      dragCell.append(handle);
      const selectionCell = make("td", "channel-select-col");
      const select = make("input");
      select.type = "checkbox";
      select.dataset.channelSelect = String(number);
      select.dataset.hasRecord = String(active);
      select.checked = state.selectedChannels.has(number);
      select.setAttribute("aria-label", "选择 " + channelLabel(number));
      select.addEventListener("change", () => {
        if (select.checked) state.selectedChannels.add(number);
        else state.selectedChannels.delete(number);
        syncAvailability();
      });
      selectionCell.append(select);
      row.append(dragCell, selectionCell, make("td", "channel-slot-col channel-number", channelLabel(number)));
      for (const field of columns) addChannelCell(row, number, field, values[field.key]);
      row.append(make("td", "channel-slot-status", status || ""));
      const action = make("td");
      const clear = make("button", "row-btn channel-clear", "清空");
      clear.type = "button";
      clear.dataset.hasRecord = String(active || Boolean(issue));
      clear.addEventListener("click", () => {
        setChannelSlotDraft(number, { clear: true, source: 0, fields: {} });
        renderChannelTable();
      });
      action.append(clear);
      row.append(action);
      tableRows.append(row);
    }
    body.append(tableRows);
    syncAvailability();
  }

  async function readChannels({ skipDraftCheck = false, keepPage = false } = {}) {
    if (!skipDraftCheck && state.channelDrafts.size && !await askConfirm({
      title: "重新读取信道",
      body: "重新读取会撤销当前表格中的草稿。",
      okLabel: "撤销并读取",
    })) return false;
    const result = await runExclusive("读取信道", () => call("readChannelGrid", {}));
    if (!result.ok) return false;
    state.channels = Array.isArray(result.value?.channels) ? result.value.channels : [];
    state.channelSlotCount = Number(result.value?.slotCount);
    state.channelToken = String(result.value?.token || "");
    state.channelOriginals = new Map(state.channels.map((channel) => [Number(channel.number), channel]));
    state.channelIssueMap = new Map((result.value?.issues || []).map((issue) => [Number(issue.number), issue.reason]));
    clearChannelDraftState();
    state.channelsLoaded = true;
    changeChannelPage(keepPage ? state.channelPage : 1);
    toast("success", "信道读取完成", `${fmtInt(state.channelSlotCount)} 个槽位 · 有效 ${fmtInt(state.channels.length)} 条。`);
    return true;
  }

  function clearChannelDraftState() {
    state.channelDrafts.clear();
    state.selectedChannels.clear();
    state.channelClipboard = [];
    setHidden("channelCopyForm", true);
  }

  function channelCopyRange() {
    const first = $("channelCopyFirst").valueAsNumber;
    const count = state.channelClipboard.length;
    const last = first + count - 1;
    return count && Number.isInteger(first) && first >= 1 && last <= state.channelSlotCount ? { first, last } : null;
  }

  function openChannelCopy() {
    state.channelClipboard = [...state.selectedChannels].sort((a, b) => a - b).map(channelSlotDraft);
    $("channelCopyFirst").value = "";
    setHidden("channelCopyForm", false);
    syncAvailability();
    $("channelCopyFirst").focus();
  }

  function pasteChannelDrafts(event) {
    event.preventDefault();
    const range = channelCopyRange();
    if (!range || !writable()) return;
    state.channelClipboard.forEach((draft, index) => {
      setChannelSlotDraft(range.first + index, { ...draft, fields: { ...draft.fields } });
    });
    setHidden("channelCopyForm", true);
    $("channelScope").value = "all";
    $("channelBandFilter").value = "";
    $("channelSearch").value = "";
    changeChannelPage(Math.ceil(range.first / Number($("channelPageSize").value)));
  }

  function channelFrequencyHz(text) {
    const value = text.trim();
    if (!/^\d{1,3}(?:\.\d{1,5})?$/.test(value) || Number(value) <= 0) {
      throw new Error("频率需为有效的 MHz 数值，最多五位小数");
    }
    return Math.round(Number(value) * 100000) * 10;
  }

  function encodeChannelDraft(number, draft) {
    if (draft.clear) return { number, clear: true };
    const fields = {};
    const values = channelGridRow(number).values;
    const edit = draft.fields;
    if ("rxMHz" in edit || "txMHz" in edit || draft.source === 0) {
      const rx = channelFrequencyHz(values.rxMHz);
      const tx = values.txMHz.trim() ? channelFrequencyHz(values.txMHz) : rx;
      if ("rxMHz" in edit || draft.source === 0) fields.frequencyHz = rx;
      fields.direction = tx === rx ? 0 : (tx > rx ? 1 : 2);
      fields.offsetHz = Math.abs(tx - rx);
    }
    if ("rxKind" in edit || "rxValue" in edit) {
      fields.rxTone = parseToneValues(Number(values.rxKind), values.rxValue, "接收亚音");
    }
    if ("txKind" in edit || "txValue" in edit) {
      fields.txTone = parseToneValues(Number(values.txKind), values.txValue, "发射亚音");
    }
    for (const key of ["power", "audio", "step", "scanList", "squelch", "scrambler", "pttId", "signalingSystem", "aprsPtt", "aprsTxChannel"]) {
      if (key in edit) fields[key] = Number(values[key]);
    }
    for (const key of ["reverse", "busyLockout", "signaling", "aprsReceive", "name"]) {
      if (key in edit) fields[key] = values[key];
    }
    if ("narrow" in edit) fields.narrow = values.narrow === "true";
    return { number, source: draft.source, fields };
  }

  async function writeChannelGrid() {
    const changes = [];
    for (const [number, draft] of state.channelDrafts) {
      try {
        changes.push(encodeChannelDraft(number, draft));
      } catch (error) {
        toast("error", channelLabel(number), errorMessage(error));
        return;
      }
    }
    if (!changes.length) return;
    const preview = await runExclusive("预检信道表", () => call("previewChannelGrid", { token: state.channelToken, changes }));
    if (!preview.ok) return;
    const result = await runTransaction(preview.value, {
      title: "写入信道表",
      detail: `将写入 ${fmtInt(changes.length)} 个有草稿的槽位。`,
    });
    if (!result.ok) return;
    clearChannelDraftState();
    const refreshed = await readChannels({ skipDraftCheck: true, keepPage: true });
    if (!refreshed) {
      state.channelsLoaded = false;
      state.channelToken = "";
      renderChannelTable();
      syncAvailability();
    }
    toast("success", "信道表已写入并校验", `${fmtInt(changes.length)} 个槽位。`);
  }

  function openVFOEditor(vfo) {
    if (!connected() || !writable()) {
      toast("warning", "只读状态", "当前版本或锁定状态不允许修改 VFO。");
      return;
    }
    state.editingVFO = vfo;
    setText("channelModalTitle", `编辑 VFO ${vfo.label || `B${Number(vfo.band) + 1}${vfo.side === 0 ? "A" : "B"}`}`);
    setText("channelError", "");
    setHidden("channelError", true);
    $("chNumber").required = false;
    $("chNumber").disabled = true;
    $("chNumber").value = "";
    $("chNumberField").classList.add("hidden");
    const channel = vfo?.channel || {};
    $("chFrequency").value = channel.frequencyHz ? (Number(channel.frequencyHz) / 1e6).toFixed(5) : "145.50000";
    $("chName").value = channel.name || "";
    $("chOffset").value = channel.offsetHz ? (Number(channel.offsetHz) / 1e6).toFixed(5) : "0.00000";
    $("chDirection").value = String(channel.direction ?? 0);
    $("chStep").value = String(channel.step ?? 0);
    $("chAudio").value = String(channel.audio ?? 0);
    $("chPower").value = String(channel.power ?? 1);
    $("chNarrow").value = String(Boolean(channel.narrow));
    $("chScrambler").value = String(channel.scrambler ?? 0);
    $("chScanList").value = String(channel.scanList ?? 255);
    $("chSquelch").value = String(channel.squelch ?? 1);
    $("chRxToneType").value = String(channel.rxTone?.kind ?? 0);
    $("chRxToneValue").value = toneEditorValue(channel.rxTone);
    $("chTxToneType").value = String(channel.txTone?.kind ?? 0);
    $("chTxToneValue").value = toneEditorValue(channel.txTone);
    $("chPttId").value = String(channel.pttId ?? 0);
    $("chSignalingSystem").value = String(channel.signalingSystem ?? 0);
    $("chAprsPtt").value = String(channel.aprsPtt ?? 0);
    const aprsChannel = String(channel.aprsTxChannel ?? 0);
    const choices = makeGridControl({ choices: aprsTxChannelChoices() }, aprsChannel);
    $("chAprsTxChannel").replaceChildren(...choices.options);
    $("chAprsTxChannel").value = aprsChannel;
    $("chBusyLockout").checked = Boolean(channel.busyLockout);
    $("chReverse").checked = Boolean(channel.reverse);
    $("chSignaling").checked = Boolean(channel.signaling);
    $("chAprsReceive").checked = Boolean(channel.aprsReceive);
    setHidden("channelModal", false);
    window.setTimeout(() => $("chFrequency").focus(), 20);
  }

  function closeChannelEditor() {
    setHidden("channelModal", true);
    setHidden("channelError", true);
    state.editingVFO = null;
  }

  function showChannelError(message) {
    setText("channelError", message);
    setHidden("channelError", !message);
  }

  async function submitChannelForm(event) {
    event.preventDefault();
    const vfo = state.editingVFO;
    if (!vfo) return;
    const frequencyMHz = Number.parseFloat($("chFrequency").value);
    const offsetMHz = Number.parseFloat($("chOffset").value || "0");
    if (!Number.isFinite(frequencyMHz) || frequencyMHz <= 0) {
      showChannelError("接收频率无效。");
      return;
    }
    if (!Number.isFinite(offsetMHz) || offsetMHz < 0) {
      showChannelError("差频无效。");
      return;
    }
    let rxTone;
    let txTone;
    try {
      rxTone = parseToneEditor("chRxToneType", "chRxToneValue", "接收亚音");
      txTone = parseToneEditor("chTxToneType", "chTxToneValue", "发射亚音");
    } catch (error) {
      showChannelError(errorMessage(error));
      return;
    }
    const request = {
      number: 0,
      frequencyHz: Math.round(frequencyMHz * 100000) * 10,
      name: String($("chName").value || ""),
      offsetHz: Math.round(offsetMHz * 100000) * 10,
      direction: Number.parseInt($("chDirection").value, 10),
      narrow: $("chNarrow").value === "true",
      step: Number.parseInt($("chStep").value, 10),
      scrambler: Number.parseInt($("chScrambler").value, 10),
      power: Number.parseInt($("chPower").value, 10),
      busyLockout: $("chBusyLockout").checked,
      reverse: $("chReverse").checked,
      signaling: $("chSignaling").checked,
      pttId: Number.parseInt($("chPttId").value, 10),
      audio: Number.parseInt($("chAudio").value, 10),
      scanList: Number.parseInt($("chScanList").value, 10),
      squelch: Number.parseInt($("chSquelch").value, 10),
      rxTone,
      txTone,
      signalingSystem: Number.parseInt($("chSignalingSystem").value, 10),
      aprsPtt: Number.parseInt($("chAprsPtt").value, 10),
      aprsTxChannel: Number.parseInt($("chAprsTxChannel").value, 10),
      aprsReceive: $("chAprsReceive").checked,
    };
    const submit = $("channelForm").querySelector('button[type="submit"]');
    if (submit) submit.disabled = true;
    const preview = await runExclusive("预检 VFO 写入", () => call("previewVFO", {
      edit: { band: Number(vfo.band), side: Number(vfo.side), channel: request },
    }));
    if (submit) submit.disabled = false;
    if (!preview.ok) {
      showChannelError(errorMessage(preview.error));
      return;
    }
    closeChannelEditor();
    const transaction = await runTransaction(preview.value, { title: "VFO 写入" });
    if (!transaction.ok) return;
    await readVFOs({ silent: true });
    toast("success", "VFO 保存完成", (vfo.label || "VFO") + " 已写入并重新读取核对。");
  }

  function renderRegionList() {
    const list = $("regionList");
    if (!list) return;
    clearNode(list);
    const picker = $("mobileRegion");
    picker?.replaceChildren(new Option("选择区域", ""));
    picker?.closest(".mobile-region-field").classList.remove("hidden");
    const regions = Array.isArray(state.boot?.regions) ? state.boot.regions : [];
    const groups = new Map();
    for (const region of regions) {
      const category = region.category || "其他区域";
      if (!groups.has(category)) groups.set(category, []);
      groups.get(category).push(region);
    }
    for (const [category, items] of groups) {
      const group = make("div", "region-group");
      group.append(make("div", "region-group-title", category));
      const options = document.createElement("optgroup");
      options.label = category;
      for (const region of items) {
        const button = make("button", "region-item", "");
        button.type = "button";
        button.dataset.region = region.id;
        const main = make("span", "region-item-main");
        main.append(
          make("span", "region-name", region.name),
          make("span", "region-meta-line", `${fmtAddress(region.address)} · ${fmtBytes(region.size)}`),
        );
        button.append(main);
        if (region.expert) button.append(make("span", "region-badge", "工程"));
        button.addEventListener("click", () => void selectRegion(region.id));
        group.append(button);
        options.append(new Option(region.name, region.id));
      }
      list.append(group);
      picker?.append(options);
    }
    highlightRegion();
  }

  function highlightRegion() {
    const picker = $("mobileRegion");
    if (picker) picker.value = state.selectedRegionId || "";
    document.querySelectorAll(".region-item[data-region]").forEach((button) => {
      button.classList.toggle("selected", button.dataset.region === state.selectedRegionId);
    });
  }

  function regionDirty() {
    return Boolean(state.region?.dirty);
  }

  async function selectRegion(id, { skipGuard = false } = {}) {
    const info = state.regionIndex.get(id);
    if (!info || id === state.selectedRegionId) return;
    if (!skipGuard && regionDirty()) {
      const confirmed = await askConfirm({
        title: "放弃未写入的修改",
        body: "当前区域有尚未写入电台的十六进制修改。切换区域会丢失这些修改。",
        okLabel: "放弃并切换",
      });
      if (!confirmed) return;
    }
    state.selectedRegionId = id;
    state.region = {
      info,
      original: null,
      draft: null,
      sha256: "",
      blocks: 0,
      preview: null,
      parseValid: false,
      dirty: false,
    };
    state.regionPreview = null;
    renderRegionPanel();
    highlightRegion();
    syncAvailability();
  }

  function renderRegionPanel() {
    const info = state.region?.info || null;
    setText("regionCategory", info ? info.category || "配置区域" : "选择区域");
    setText("regionTitle", info ? info.name : "尚未读取");
    setText("regionDescription", info ? info.description : "选择区域后读取当前字节。");
    const editor = $("regionHex");
    if (!editor) return;
    if (!info) {
      editor.value = "";
      editor.disabled = true;
      setText("regionByteInfo", "0 B");
      renderRegionMeta();
      setRegionMode("未载入", "");
      return;
    }
    if (state.region.draft) {
      if (editor.value !== formatHex(state.region.draft, state.region.info.address)) {
        editor.value = formatHex(state.region.draft, state.region.info.address);
      }
    } else if (!state.region.original) {
      editor.value = "";
    }
    editor.disabled = !state.region.original;
    editor.readOnly = !writable() || deviceBusy();
    renderRegionMeta();
    updateRegionByteInfo();
    if (state.region.preview) setRegionMode("已预检", "chip-warning");
    else if (state.region.dirty) setRegionMode("已修改", "chip-warning");
    else if (state.region.draft) setRegionMode(writable() ? "已载入 · 可编辑" : "已载入 · 只读", writable() ? "chip-ok" : "chip-muted");
    else setRegionMode("未读取", "");
  }

  function renderRegionMeta() {
    const meta = $("regionMeta");
    if (!meta) return;
    clearNode(meta);
    const info = state.region?.info;
    if (!info) return;
    meta.append(
      make("span", "chip", fmtAddress(info.address)),
      make("span", "chip", `${fmtInt(info.size)} B`),
      make("span", "chip", `${fmtInt((Number(info.size) + 127) >> 7)} 块`),
    );
    if (info.expert) meta.append(make("span", "chip chip-warning", "工程区域"));
    if (state.region?.sha256) {
      const digest = make("span", "chip mono", `SHA ${shortHash(state.region.sha256, 12)}`);
      digest.title = state.region.sha256;
      meta.append(digest);
    }
    if (state.region?.preview) {
      const preview = state.region.preview;
      meta.append(
        make("span", "chip chip-warning", `差异 ${fmtInt(preview.changedBytes)} B`),
        make("span", "chip chip-warning", `${fmtInt(preview.changedBlocks)} 块`),
      );
    }
  }

  function setRegionMode(text, extraClass = "") {
    const chip = $("regionModeChip");
    if (!chip) return;
    chip.className = `chip ${extraClass}`.trim();
    chip.textContent = text;
  }

  async function readRegion() {
    if (!state.region?.info) return;
    const id = state.region.info.id;
    const result = await runExclusive("读取配置区域", () => call("readRegion", { id }));
    if (!result.ok) return;
    if (state.selectedRegionId !== id) return;
    const bytes = bytesFromBase64(result.value?.dataBase64 || "");
    state.region.original = bytes.slice();
    state.region.draft = bytes.slice();
    state.region.sha256 = String(result.value?.sha256 || "");
    state.region.blocks = Number(result.value?.blocks) || Math.ceil(bytes.length / 128);
    state.region.preview = null;
    state.region.parseValid = bytes.length === Number(state.region.info.size);
    state.region.dirty = false;
    state.regionPreview = null;
    const editor = $("regionHex");
    if (editor) editor.value = formatHex(bytes, Number(state.region.info.address));
    renderRegionPanel();
    toast("success", "区域读取完成", `${state.region.info.name}：${fmtInt(bytes.length)} B。`);
  }

  function handleRegionInput() {
    if (!state.region) return;
    state.region.preview = null;
    state.regionPreview = null;
    const editor = $("regionHex");
    if (!editor) return;
    try {
      const bytes = parseHexEditor(editor.value);
      state.region.draft = bytes;
      state.region.parseValid = bytes.length === Number(state.region.info.size);
      state.region.dirty = !bytesEqual(bytes, state.region.original || new Uint8Array());
      if (!state.region.parseValid) {
        updateRegionByteInfo(`长度不符：${fmtInt(bytes.length)} / ${fmtInt(state.region.info.size)} B`);
        setRegionMode("长度错误", "chip-danger");
      } else if (state.region.dirty) {
        updateRegionByteInfo();
        setRegionMode("已修改", "chip-warning");
      } else {
        updateRegionByteInfo();
        setRegionMode(writable() ? "与电台一致" : "已载入 · 只读", writable() ? "chip-ok" : "chip-muted");
      }
    } catch (error) {
      state.region.draft = null;
      state.region.parseValid = false;
      state.region.dirty = true;
      updateRegionByteInfo(errorMessage(error));
      setRegionMode("十六进制错误", "chip-danger");
    }
    renderRegionMeta();
    syncAvailability();
  }

  function updateRegionByteInfo(error = "") {
    const info = $("regionByteInfo");
    if (!info) return;
    if (error) {
      info.textContent = error;
      info.classList.add("summary-danger");
      return;
    }
    info.classList.remove("summary-danger");
    if (!state.region) {
      info.textContent = "0 B";
      return;
    }
    const length = state.region.draft?.length || 0;
    const digest = state.region.sha256 ? ` · SHA-256 ${state.region.sha256}` : "";
    info.textContent = `${fmtInt(length)} / ${fmtInt(state.region.info.size)} B${digest}`;
  }

  function resetRegionDraft() {
    if (!state.region?.original) return;
    state.region.draft = state.region.original.slice();
    state.region.preview = null;
    state.regionPreview = null;
    state.region.parseValid = true;
    state.region.dirty = false;
    const editor = $("regionHex");
    if (editor) editor.value = formatHex(state.region.draft, state.region.info.address);
    renderRegionPanel();
    syncAvailability();
  }

  function normalizeTransaction(preview) {
    if (!preview || typeof preview !== "object" || !preview.token) {
      throw new Error("后端没有返回有效的事务预检凭据。");
    }
    if (Array.isArray(preview.regions) && preview.regions.length) {
      return {
        token: String(preview.token),
        regions: preview.regions,
        changedBytes: Number(preview.changedBytes) || 0,
        changedBlocks: Number(preview.changedBlocks) || 0,
        atomicNote: String(preview.atomicNote || ""),
      };
    }
    if (preview.region) {
      return {
        token: String(preview.token),
        regions: [{
          region: preview.region,
          token: preview.regionToken || preview.token,
          confirmation: preview.confirmation,
          changedBytes: Number(preview.changedBytes) || 0,
          changedBlocks: Number(preview.changedBlocks) || 0,
          sha256: preview.sha256,
          beforeSha256: preview.beforeSha256,
        }],
        changedBytes: Number(preview.changedBytes) || 0,
        changedBlocks: Number(preview.changedBlocks) || 0,
        atomicNote: preview.atomicNote || "",
      };
    }
    throw new Error("事务预检结果缺少区域列表。");
  }

  async function confirmTransaction(transaction, title = "配置写入", detail = "") {
    const count = transaction.regions.length;
    const lines = [
      detail,
      `本次事务共 ${fmtInt(count)} 个区域、${fmtInt(transaction.changedBytes)} B 差异。`,
    ].filter(Boolean);
    for (let index = 0; index < count; index += 1) {
      const item = transaction.regions[index];
      const region = item.region || {};
      const name = region.name || region.id || `区域 ${index + 1}`;
      const changedBytes = Number(item.changedBytes) || 0;
      const changedBlocks = Number(item.changedBlocks) || 0;
      lines.push(`${name}：${fmtInt(changedBytes)} B，${fmtInt(changedBlocks)} 个 128 B 块`);
    }
    lines.push(transaction.atomicNote || "开始写入前会重新读取全部区域；任一区域已变化则整体中止。");
    return askConfirm({
      title,
      body: lines.join("\n"),
      okLabel: "确认并写入",
    });
  }

  async function runTransaction(preview, options = {}) {
    let transaction;
    try {
      transaction = normalizeTransaction(preview);
    } catch (error) {
      throw error;
    }
    const title = options.title || "配置写入";
    if (transaction.changedBytes === 0 && transaction.changedBlocks === 0) {
      toast("info", "无需写入", "当前值与预检结果一致。");
      return { ok: true, noWrite: true, value: preview };
    }
    const confirmed = await confirmTransaction(transaction, title, options.detail);
    if (!confirmed) {
      addLog("info", `${title}已取消；尚未写入任何区域。`);
      return { ok: false, canceled: true };
    }
    const regions = transaction.regions.map((item) => ({
      id: String(item.region?.id || ""),
      token: String(item.token || ""),
      confirmation: String(item.confirmation || ""),
    }));
    const result = await runExclusive(title, () => call("writeRegionTransaction", {
      token: transaction.token,
      regions,
    }));
    if (!result.ok) {
      const code = String(result.error?.code || "");
      if (code === "partial_write" || code === "verify_failed") {
        toast("error", "写入失败 · 设备可能已部分更新", errorMessage(result.error), 12000);
      } else if (code === "stale_preview") {
        toast("error", "预检已失效", errorMessage(result.error), 11000);
      }
      return result;
    }
    return result;
  }

  async function previewAndWriteRegion() {
    if (!state.region?.info || !state.region.parseValid || !state.region.draft) {
      toast("warning", "无法预检", "请先读取区域，并确保十六进制内容长度完全一致。");
      return;
    }
    const id = state.region.info.id;
    const dataBase64 = base64FromBytes(state.region.draft);
    const result = await runExclusive("预检配置写入", () => call("previewRegionWrite", { id, dataBase64 }));
    if (!result.ok || !state.region || state.selectedRegionId !== id) return;
    const preview = result.value;
    state.region.preview = preview;
    state.regionPreview = preview;
    renderRegionMeta();
    setRegionMode("已预检", "chip-warning");
    syncAvailability();
    if (Number(preview.changedBytes) === 0 && Number(preview.changedBlocks) === 0) {
      toast("info", "无需写入", "编辑内容与当前值一致。");
      setRegionMode("与电台一致", "chip-ok");
      state.region.preview = null;
      renderRegionMeta();
      syncAvailability();
      return;
    }
    const transactionResult = await runTransaction(preview, { title: `写入${state.region.info.name}` });
    if (!transactionResult.ok) {
      if (state.region && state.selectedRegionId === id) {
        const code = String(transactionResult.error?.code || "");
        const mayHaveChanged = code === "partial_write" || code === "verify_failed";
        setRegionMode(mayHaveChanged ? "写入中断 · 设备可能已更新" : "已预检 · 未写入", mayHaveChanged ? "chip-danger" : "chip-warning");
      }
      return;
    }
    if (!state.region || state.selectedRegionId !== id) return;
    state.region.preview = null;
    state.regionPreview = null;
    state.region.dirty = false;
    await readRegion();
    toast("success", "区域写入完成", "已重新读取整块并核对 SHA-256。");
  }

  function formatHex(bytes, baseAddress = 0) {
    const lines = [];
    for (let offset = 0; offset < bytes.length; offset += 16) {
      const end = Math.min(offset + 16, bytes.length);
      const groups = [];
      for (let index = offset; index < end; index += 1) groups.push(bytes[index].toString(16).toUpperCase().padStart(2, "0"));
      const address = (Number(baseAddress) + offset).toString(16).toUpperCase().padStart(6, "0");
      lines.push(`${address}  ${groups.join(" ")}`);
    }
    return lines.join("\n");
  }

  function parseHexEditor(text) {
    const bytes = [];
    const lines = String(text || "").split(/\r?\n/);
    lines.forEach((raw, index) => {
      let line = raw.trim();
      if (!line) return;
      line = line.replace(/^(?:0x)?[0-9a-fA-F]{6,8}\s*(?::|\s{2,})\s*/, "");
      line = line.split("|")[0];
      line = line.replace(/\s+\/\/.*$/, "");
      if (!line.trim()) return;
      const invalid = line.replace(/[0-9a-fA-F\s]/g, "");
      if (invalid) throw new Error(`第 ${index + 1} 行含非十六进制字符`);
      const tokens = line.match(/[0-9a-fA-F]{2}/g) || [];
      for (const token of tokens) bytes.push(Number.parseInt(token, 16));
    });
    return Uint8Array.from(bytes);
  }

  function bytesEqual(left, right) {
    if (!left || !right || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (left[index] !== right[index]) return false;
    }
    return true;
  }

  function bytesFromBase64(value) {
    const raw = atob(String(value || ""));
    const bytes = new Uint8Array(raw.length);
    for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
    return bytes;
  }

  function base64FromBytes(bytes) {
    let raw = "";
    const chunk = 0x2000;
    for (let offset = 0; offset < bytes.length; offset += chunk) {
      raw += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + chunk, bytes.length)));
    }
    return btoa(raw);
  }

  function summaryRow(key, value, options = {}) {
    const row = make("div", "kv-row");
    row.append(make("div", "kv-key", key));
    const cell = make("div", `kv-value${options.mono ? " mono" : ""}${options.wrap === false ? "" : " wrap"}`);
    if (value instanceof Node) cell.append(value);
    else cell.textContent = value === null || value === undefined || value === "" ? "—" : String(value);
    row.append(cell);
    return row;
  }

  function renderSummary(container, rows, notes = []) {
    if (!container) return;
    clearNode(container);
    const list = make("dl", "kv-list");
    for (const item of rows) {
      if (!item) continue;
      list.append(summaryRow(item[0], item[1], item[2] || {}));
    }
    container.append(list);
    for (const note of notes) {
      if (!note) continue;
      const text = typeof note === "string" ? note : note.text;
      const className = typeof note === "string" ? "" : note.className || "";
      container.append(make("div", `summary-note ${className}`.trim(), text));
    }
  }

  function renderBackupSummary(container, summary, { showRestore = false } = {}) {
    if (!container || !summary) return;
    const rows = [
      ["文件", summary.filePath || "—", { mono: true }],
      ["格式", summary.format || "—"],
      ["创建时间", summary.createdAt || "—"],
      ["应用版本", summary.version || "—"],
      ["串口", summary.port || "—"],
      ["大小", fmtBytes(summary.fileBytes)],
      ["SHA-256", summary.sha256 || "—", { mono: true }],
      ["配置区域", `${fmtInt((summary.regions || []).length)} 个`],
      ["信道", summary.hasChannels ? `包含 · 有效 ${fmtInt(summary.validChannels)} 条` : "未包含"],
      ["资源窗口", summary.hasResources ? fmtBytes(summary.resourceBytes) : "未包含"],
    ];
    if (summary.windowBytes) {
      const ranges = summary.windowRanges.map(({ address, size }) => `${fmtAddress(address)}–${fmtAddress(address + size - 1)}`);
      rows.push(["整窗读取", fmtBytes(summary.windowBytes)], ["采集地址", ranges.join(" · "), { mono: true }]);
    }
    const notes = [];
    if (showRestore) {
      const text = summary.windowBytes
        ? "恢复使用已支持的配置、信道与资源写入流程。校准、历史和其余原始数据保存在文件中供核对。"
        : "恢复只写入与备份不同的块。完成后重新读取核对。";
      notes.push({ text, className: "summary-warning" });
    }
    renderSummary(container, rows, notes);
  }

  async function saveBackup() {
    const result = await runExclusive("保存电台备份", () => call("saveBackup", {
      fullWindow: Boolean($("backupFullWindow")?.checked),
      includeChannels: Boolean($("backupChannels")?.checked),
      includeResources: Boolean($("backupResources")?.checked),
    }));
    if (!result.ok) return;
    renderBackupSummary($("backupSaveSummary"), result.value, { showRestore: false });
    setHidden("backupSaveSummary", false);
    toast("success", "备份已保存", result.value?.filePath ? basename(result.value.filePath) : "备份文件已写入。");
  }

  async function chooseBackup() {
    const result = await runExclusive("载入备份", () => call("chooseBackup", {}));
    if (!result.ok) return;
    state.backup = result.value;
    setText("backupPlaceholder", `已载入：${basename(result.value?.filePath)}`);
    renderBackupSummary($("backupSummary"), result.value, { showRestore: true });
    setHidden("backupSummary", false);
    toast("success", "备份校验通过", "请核对备份摘要和当前电台。");
    syncAvailability();
  }

  async function restoreBackup() {
    if (!state.backup) return;
    const expected = String(state.backup.restoreConfirmation || "");
    const confirmed = await askConfirm({
      title: "恢复备份",
      body: `来源 ${basename(state.backup.filePath)} · APP ${state.backup.version || "未知"}\n目标 ${state.status?.port || "当前电台"} · APP ${state.status?.version || "未知"}\n将恢复已有支持的配置、信道与资源。请确认是原备份对应的电台。`,
      okLabel: "恢复到此电台",
    });
    if (!confirmed) return;
    const result = await runExclusive("恢复电台备份", () => call("restoreBackup", { confirmation: expected }));
    if (!result.ok) return;
    const stats = result.value?.result || {};
    setText("backupPlaceholder", `恢复完成：${fmtInt(stats.regionsWritten)} 个区域、${fmtInt(stats.channelsWritten)} 条信道`);
    toast("success", "备份恢复完成", "请重新读取信道和配置区域，核对恢复结果。");
    addLog("success", `恢复统计：区域 ${stats.regionsWritten || 0}，区域块 ${stats.regionBlocksWritten || 0}，信道 ${stats.channelsWritten || 0}，资源 ${stats.resourceBytes || 0} B。`);
  }

  async function repairResources(restore = false) {
    const title = restore ? "恢复修复前资源" : "修复选中的资源";
    const components = [...document.querySelectorAll("[data-repair-resource]:checked")].map((input) => input.value);
    const summary = $("resourceRepairSummary");
    setHidden(summary, true);
    const result = await runExclusive("检查资源扇区", () => call("previewResourceRepair", { components, restore }));
    if (!result.ok) return;
    const { token, components: names, changedSectors, changedBytes, sourcePath, sourcePort, sourceVersion, version } = result.value;
    const rows = [
      ["项目", names.join("、")],
      ["差异", changedSectors ? `${fmtInt(changedSectors)} 个扇区 · ${fmtBytes(changedBytes)}` : "内容一致，无需写入"],
    ];
    if (sourcePath) rows.push(["恢复来源", basename(sourcePath)]);
    renderSummary(summary, rows);
    setHidden(summary, false);
    if (!changedSectors) return;
    const backup = await runExclusive("保存资源修复前备份", () => call("saveResourceRepairBackup", { token }));
    if (!backup.ok) return;
    const backupName = basename(backup.value.path);
    rows.push(["写前备份", backupName]);
    renderSummary(summary, rows);
    const destination = `${state.status?.port || "当前电台"} · ${version}`;
    const source = sourcePath ? `来源 ${basename(sourcePath)} · ${sourcePort || "原备份电台"} · ${sourceVersion}\n请确认备份来自当前电台。\n` : "";
    const confirmed = await askConfirm({
      title,
      body: `${source}目标 ${destination}\n项目 ${names.join("、")}，共 ${fmtInt(changedSectors)} 个扇区。\n请确认已保存 ${backupName}。确认后写入并逐扇区读回校验。`,
      okLabel: restore ? "恢复资源" : "修复资源",
    });
    if (!confirmed) return;
    const written = await runExclusive(title, () => call("writeResourceRepair", { token }));
    if (!written.ok) return;
    rows.push(["结果", `${fmtInt(written.value.sectors)} 个扇区已写入并通过回读校验`]);
    renderSummary(summary, rows, ["重新开机后可检查字库、广播和 APRS 显示。"]);
    toast("success", restore ? "资源恢复完成" : "资源修复完成", `${fmtInt(written.value.sectors)} 个扇区已校验。`);
  }

  function renderDeviceDetails() {
    const status = state.status;
    const info = state.deviceInfo;
    const container = $("deviceDetails");
    if (!status.connected || status.offline) {
      setHidden(container, true);
      return;
    }
    const ble = status.bluetooth;
    const rows = [
      ["应用固件", status.version || "未知"],
      ["参数版本", status.paramsVersion ?? "未知"],
      ["连接方式", ble ? "低功耗蓝牙" : "USB / 串口"],
      ["写频权限", status.canWrite ? "可写" : needsAuthentication() ? "待认证" : "只读"],
    ];
    if (ble) {
      rows.push(["蓝牙地址", ble.address || "—"]);
      if (Number.isFinite(ble.rssi)) rows.push(["搜索时信号", `${ble.rssi} dBm`]);
    }
    if (info) {
      if (info.name) rows.push(["机身名称", info.name]);
      if (info.bluetoothName && info.bluetoothName !== ble?.name) rows.push(["设置中的蓝牙名", info.bluetoothName]);
      rows.push(["已存信道", `${fmtInt(info.savedChannels)} / ${fmtInt(info.channelSlots)}`]);
      if (Number.isFinite(info.battery)) rows.push(["蓝牙上报电量", `${info.battery}%`]);
    }
    renderSummary(container, rows);
    setHidden(container, false);
  }

  async function readDeviceInfo() {
    const port = state.status.port;
    const result = await runExclusive("读取设备信息", () => call("readDeviceInfo", {}));
    if (!result.ok || !connected() || state.status.port !== port) return;
    state.deviceInfo = result.value;
    renderDeviceDetails();
  }

  function renderBluetoothDevices() {
    const panel = state.bluetoothPanel;
    if (!panel) return;
    const other = $("bluetoothShowOther").checked;
    const items = panel.devices.filter((device) => other || device.matched).map((device) => ({
      value: device.address,
      label: [
        device.name || "K10 Pro 写频设备",
        device.address,
        Number.isFinite(device.rssi) ? `${device.rssi} dBm` : "",
      ].filter(Boolean).join(" · "),
    }));
    const selected = $("bluetoothDevices").value || (portableHost?.mode === "browser" ? items[0]?.value : "");
    setSelectOptions($("bluetoothDevices"), items, items.length ? "请选择电台" : "尚未发现可选电台", selected);
    setText("bluetoothStatus", panel.message || (items.length ? "" : "确认手台已进入蓝牙写频页，再重新搜索。"));
    syncAvailability();
  }

  async function openBluetoothDialog() {
    if (connected() || deviceBusy()) return;
    if (!await confirmNewConnection()) return;
    state.bluetoothPanel = { devices: [], message: "", controller: null };
    $("bluetoothShowOther").checked = false;
    $("bluetoothDialog").showModal();
    void scanBluetoothDevices();
  }

  function closeBluetoothDialog() {
    state.bluetoothPanel?.controller?.abort();
    state.bluetoothPanel = null;
    $("bluetoothDialog").close();
    syncAvailability();
  }

  async function scanBluetoothDevices() {
    const panel = state.bluetoothPanel;
    if (!panel || deviceBusy()) return;
    const controller = new AbortController();
    panel.controller = controller;
    panel.devices = [];
    panel.message = "正在搜索附近的低功耗蓝牙设备…";
    renderBluetoothDevices();
    const result = await runExclusive("扫描蓝牙电台", () => call("scanBluetooth", {}, { signal: controller.signal }), { inlineError: true });
    if (state.bluetoothPanel !== panel) return;
    panel.controller = null;
    panel.devices = result.value?.devices || [];
    panel.message = result.ok || result.canceled ? "" : errorMessage(result.error);
    renderBluetoothDevices();
  }

  async function connectBluetoothDevice() {
    const panel = state.bluetoothPanel;
    const address = $("bluetoothDevices").value;
    if (!panel || !address || deviceBusy() || connected()) return;
    const controller = new AbortController();
    panel.controller = controller;
    setText("bluetoothStatus", "正在连接并等待手台握手…");
    const result = await runExclusive("连接蓝牙电台", () => call("connectBluetooth", { address }, { signal: controller.signal }), { inlineError: true });
    if (state.bluetoothPanel !== panel) return;
    panel.controller = null;
    if (!result.ok) {
      setText("bluetoothStatus", result.canceled ? "已取消连接。" : errorMessage(result.error));
      syncAvailability();
      return;
    }
    closeBluetoothDialog();
    state.reconnectPort = null;
    resetDeviceState();
    applyStatus(result.value.status);
  }

  function openHiddenAuth() {
    const dialog = $("hiddenAuthDialog");
    if (dialog.open || !state.status?.hiddenUnlockSupported || state.status.hiddenUnlocked || !writable()) return;
    $("hiddenPassword").value = "";
    setFormError("hiddenAuthError", "");
    dialog.showModal();
    $("hiddenPassword").focus();
  }

  async function unlockHiddenSettings(event) {
    event.preventDefault();
    if (deviceBusy()) return;
    const password = $("hiddenPassword").value;
    $("hiddenPassword").value = "";
    const result = await runExclusive("认证隐藏功能", () => call("unlockHidden", { password }), { inlineError: true });
    if (!result.ok) {
      setFormError("hiddenAuthError", errorMessage(result.error));
      $("hiddenPassword").focus();
      return;
    }
    $("hiddenAuthDialog").close();
    applyStatus(result.value.status);
  }

  const NOR_MAP = [
    ["0x000000–0x00F9BF", "普通信道", "999 条，每条 64 B。后面 1600 B 与末批信道共用擦除扇区。"],
    ["0x010000–0x01037F", "VFO", "七个频段的 A、B 频率模式记录。"],
    ["0x011000–0x0113ED", "信道属性", "999 个信道属性及 7 个 VFO 属性。低四位记录频段或空槽状态。"],
    ["0x012000–0x012B0F", "广播预设", "FM、LW、MW、SW 台位及步进等配置。"],
    ["0x013000–0x013127", "通用设置", "键锁、显示、侧键、开机文字和蓝牙名。"],
    ["0x014000–0x01406F", "第二组设置", "含固件管理字段及设备名称。"],
    ["0x015000–0x01500F", "A/B 书签", "当前信道、VFO 和天气书签。"],
    ["0x016000–0x016FFF", "扫描列表", "32 组，每组 128 B。"],
    ["0x017000–0x018FFF", "凭据区域", "开机码与编程凭据各自保存在独立扇区。"],
    ["0x019000–0x019FFF", "隐藏设置", "锁频开关及组号、空口写频次数、重配置策略。"],
    ["0x01A000–0x01A17F / 0x01A800–0x01A97F", "联系人", "DTMF 与五音各 16 条，每条 24 B。"],
    ["0x01B000–0x01BFFF", "板型扩展", "首字节与功率挡配置有关。"],
    ["0x01C000–0x01C87F", "频率方案", "8 个锁频方案，每组 272 B。"],
    ["0x01E000–0x01E0FF", "APRS 参数", "呼号、路径、播报及 8 个频点。"],
    ["0x020000–0x020FFF", "硬件校准", "七段静噪、显示零点、PA 偏置、电池、VOX、话筒和广播参考时钟。"],
    ["0x022000–0x02DFFF", "APRS 历史", "报告、收件、发件三个区域，每区 64 条，每条 256 B。"],
    ["0x02E000–0x031FFF", "预置短信", "64 条，每条 256 B。"],
    ["0x045000–0x045407", "开机图", "8 B 头与 1024 B 位图。"],
    ["0x050000–0x0AFFFF", "资源", "字库、Si4732 补丁、APRS 图标等。"],
    ["0x1FF000–0x1FFFFF", "启动保留", "原厂启动读取前 104 B。普通 CPS 的读窗在此前结束。"],
    ["0x200000–0x3FFFFF", "上半区", "归档实机快照上半区全 FF。整片 4 MiB 适用独立 NOR 提取流程。"],
  ];

  function renderNORMap() {
    const body = $("norMapBody");
    for (const [address, name, detail] of NOR_MAP) {
      const row = body.insertRow();
      row.append(make("td", "mono", address), make("td", "", name), make("td", "", detail));
    }
    renderSummary($("calibrationOverview"), [
      ["0x020000–0x0200A7", "七段接收表，每段 24 B。包含 RSSI、噪声和毛刺的开闭门限系数、噪声分级与显示零点。"],
      ["0x0200A8–0x020117", "七段 PA 表，每段 16 B。低功率、高功率和超高功率分别用三个频点的偏置插值，每段共用一个 PA 增益。"],
      ["0x020118–0x020123", "电池 ADC 的六个分档门限。第四个门限也参与电压换算。"],
      ["0x020128–0x020153", "VOX 的十档开启与关闭阈值。"],
      ["0x020158–0x02015C", "五档话筒增益原值。"],
      ["0x020160–0x020163", "BK4829 对讲晶振校正步数和 Si4732 广播参考时钟。"],
      ["0x020166–0x020167", "BK4829 接收音频增益和 DAC 增益。"],
    ]);
  }

  function calibrationSelection() {
    const scope = $("calibrationBand").value;
    const info = state.calibration?.values;
    const band = info?.bands?.find((item) => String(item.index) === scope);
    const field = info?.tuning?.find((item) => item.id === $("calibrationField").value);
    const entry = field?.values[scope === "-1" ? 0 : band?.index];
    return { band, field, entry };
  }

  function selectCalibrationBand() {
    const scope = $("calibrationBand").value;
    const select = $("calibrationField");
    const previous = select.value;
    const fields = (state.calibration?.values?.tuning || [])
      .filter((field) => scope && (field.values.length === 1) === (scope === "-1"));
    const groups = new Map();
    for (const field of fields) {
      if (!groups.has(field.group)) {
        const group = make("optgroup");
        group.label = field.group;
        groups.set(field.group, group);
      }
      const option = make("option", "", field.name);
      option.value = field.id;
      groups.get(field.group).append(option);
    }
    select.replaceChildren(...groups.values());
    select.value = fields.find((field) => field.id === previous)?.id || fields[0]?.id || "";
    selectCalibrationField();
  }

  function selectCalibrationField() {
    const { field, entry } = calibrationSelection();
    const input = $("calibrationValue");
    input.min = entry?.valid ? String(entry.min) : "";
    input.max = entry?.valid ? String(entry.max) : "";
    input.value = entry ? String(entry.value) : "";
    setFormError("calibrationError", "");
    const note = !entry ? "读取电台校准后选择微调项目。"
      : `${field.name} · ${fmtAddress(entry.address)} · 当前 ${entry.value} · ${entry.valid ? `范围 ${entry.min} 到 ${entry.max}` : "原始校准值或相邻门限无效"}。${field.note}`;
    setText("calibrationNote", note);
    syncAvailability();
  }

  function renderCalibration() {
    const info = state.calibration?.values;
    const bands = info?.bands || [];
    const table = $("calibrationTable");
    clearNode(table);
    if (!bands.length) {
      const cell = table.insertRow().insertCell();
      cell.colSpan = 6;
      cell.textContent = "连接电台后读取该台机器的原始校准值。";
    }
    for (const band of bands) {
      const row = table.insertRow();
      row.append(
        make("td", "", band.name),
        make("td", "", band.rssiValid ? band.rssiZero : `原值 ${band.rssiZero}`),
        make("td", "mono", band.squelch.map((pair) => pair.join("/")).join(" · ")),
        make("td", "mono", band.powerPoints.map((points) => points.join("/")).join(" · ")),
        make("td", "mono", band.paGain),
        make("td", "mono", `${band.noiseBase}/${band.noiseSlope}`),
      );
    }
    const scopes = bands.map((band) => ({ value: String(band.index), label: band.name }));
    if (info) scopes.push({ value: "-1", label: "整机校准" });
    setSelectOptions($("calibrationBand"), scopes, "选择范围", $("calibrationBand").value || (bands.length ? "0" : ""));
    if (info) renderSummary($("calibrationOther"), [
      ["电池门限", info.battery.join(" · ")],
      ["VOX 开启", info.voxOpen.join(" · ")],
      ["VOX 关闭", info.voxClose.join(" · ")],
      ["话筒增益", info.micGain.join(" · ")],
      ["对讲晶振校正", `${info.crystal} 步`],
      ["Si4732 广播参考时钟", `${info.broadcastClock} Hz`],
      ["接收音频 / DAC 增益", `${info.afGain} / ${info.dacGain}`],
    ]);
    setHidden("calibrationOther", !info);
    selectCalibrationBand();
  }

  async function readCalibration() {
    const result = await runExclusive("读取校准", () => call("readCalibration", {}));
    if (!result.ok) return;
    state.calibration = result.value;
    $("calibrationValues").open = true;
    setFormError("calibrationError", "");
    renderCalibration();
  }

  async function saveCalibration() {
    const result = await runExclusive("备份校准文件", () => call("saveCalibration", {}));
    if (!result.ok) return;
    const info = result.value;
    renderSummary($("calibrationBackupSummary"), [
      ["文件", info.path],
      ["范围", "0x020000–0x020FFF"],
      ["大小", fmtBytes(info.bytes)],
      ["应用版本", info.version],
      ["SHA-256", info.sha256, { mono: true }],
    ]);
    setHidden("calibrationBackupSummary", false);
  }

  async function previewCalibration(event) {
    event.preventDefault();
    const { band, field, entry } = calibrationSelection();
    const input = $("calibrationValue");
    if ($("previewCalibrationBtn").disabled || !entry?.valid || !input.validity.valid) return;
    const value = input.valueAsNumber;
    setFormError("calibrationError", "");
    const preview = await runExclusive("预检校准微调", () => call("previewCalibration", {
      band: band?.index ?? -1, field: field.id, value, sha256: state.calibration.sha256,
    }));
    if (!preview.ok) {
      setFormError("calibrationError", errorMessage(preview.error));
      return;
    }
    const result = await runTransaction(preview.value, {
      title: `保存${field.name}`,
      detail: `${band?.name || "整机校准"} · ${fmtAddress(entry.address)} · ${entry.value} → ${value}`,
    });
    if (result.ok) await readCalibration();
  }

  function firmwareIsReady() {
    const report = state.firmware?.report;
    return Boolean(report?.crcValid && report.fitsConservativeLimit && state.firmware.confirmation);
  }

  function renderFirmwareInfo() {
    const info = state.firmware;
    const report = info?.report || {};
    const name = basename(info?.path);
    setText("firmwareFileName", info ? name : "尚未选择 .bin 文件");
    $("firmwareFileName").title = info?.path || "";
    setText("firmwareFileMeta", info ? `版本 ${report.version || "—"} · ${fmtBytes(info.fileBytes)} · ${firmwareIsReady() ? "校验通过" : "超出升级范围"}` : "");
    $("firmwareFileMeta").classList.toggle("summary-danger", Boolean(info && !firmwareIsReady()));
    setHidden("firmwareDetails", !info);
    $("firmwareDetails").open = false;
    if (!info) return;
    renderSummary($("firmwareReport"), [
      ["文件", info.path, { mono: true }],
      ["容器格式", report.format || "—"],
      ["应用版本", report.version || "—"],
      ["CRC16/XMODEM", report.crc16Xmodem || "—", { mono: true }],
      ["程序大小", fmtBytes(report.rawBytes)],
      ["程序 SHA-256", report.rawSha256 || "—", { mono: true }],
      ["容器 SHA-256", report.containerSha256 || "—", { mono: true }],
      ["应用入口", report.applicationBase || state.boot?.firmwareBase || "—", { mono: true }],
      ["镜像结束", report.imageEndExclusive || "—", { mono: true }],
      ["初始 MSP", report.initialSp || "—", { mono: true }],
      ["复位向量", report.resetVector || "—", { mono: true }],
      ["向量表", `${fmtInt(report.vectorCount)} 项`],
      ["结构检查", report.structuralChecks || "—"],
      ["容量检查", report.fitsConservativeLimit ? "通过" : "超出写入范围"],
    ]);
  }

  function showFirmwareOutcome(message, error = false) {
    const outcome = $("firmwareOutcome");
    setText(outcome, message);
    outcome.classList.toggle("form-error", error);
    setHidden(outcome, !message);
  }

  async function chooseFirmware() {
    const wizard = state.firmwareWizard;
    const result = await runExclusive("载入升级程序", () => call("chooseFirmware", {}), { inlineError: true });
    if (!result.ok) {
      if (result.canceled) return;
      const message = errorMessage(result.error);
      if (wizard?.step === "review") setFormError("firmwareReviewError", message);
      else showFirmwareOutcome(message, true);
      return;
    }
    state.firmware = result.value;
    renderFirmwareInfo();
    showFirmwareOutcome("");
    setFormError("firmwareReviewError", "");
    if (wizard?.step === "review") renderFirmwareReview(wizard);
    syncAvailability();
  }

  function firmwareStepRunning() {
    const step = state.firmwareWizard?.step;
    return step === "probe" || step === "write";
  }

  function occupiedFirmwarePort(port) {
    return Boolean(port && connected() && !state.status.offline && state.status.transport !== "bluetooth" &&
      String(state.status.port || "").toLowerCase() === port.toLowerCase());
  }

  function renderFirmwareReview(wizard) {
    const info = state.firmware;
    const report = info?.report || {};
    renderSummary($("firmwareReview"), [
      ["固件", info ? basename(info.path) : "尚未选择 .bin 文件"],
      ...(info ? [["应用版本", report.version || "—"], ["程序大小", fmtBytes(report.rawBytes)]] : []),
      ["目标串口", wizard.target.port],
      ["升级模式", `BL ${wizard.target.version}`],
    ]);
    setHidden("firmwareReviewChooseBtn", firmwareIsReady());
    if (info && !firmwareIsReady()) setFormError("firmwareReviewError", "该文件未通过升级范围检查，请重新选择固件。");
  }

  function showFirmwareStep(step) {
    const wizard = state.firmwareWizard;
    wizard.step = step;
    const titles = {
      port: "选择升级串口",
      probe: "检测升级模式",
      target: "选择目标电台",
      review: "确认升级",
      write: "正在升级",
      result: wizard.resultTitle,
    };
    setText("firmwareWizardTitle", titles[step]);
    document.querySelectorAll("[data-firmware-step]").forEach((pane) => setHidden(pane, pane.dataset.firmwareStep !== step));
    setHidden("firmwareProgress", !firmwareStepRunning());
    setHidden("firmwareNextBtn", step !== "port" && step !== "target");
    setHidden("firmwareBackBtn", step !== "target" && step !== "review" && !(step === "result" && !wizard.succeeded));
    setText("firmwareBackBtn", step === "result" ? "重新检测" : "上一步");
    setHidden("flashFirmwareBtn", step !== "review");
    setText("firmwareCancelBtn", step === "write" ? "取消升级" : step === "probe" ? "取消检测" : step === "result" ? "关闭" : "取消");
    if (step === "review") {
      setFormError("firmwareReviewError", "");
      renderFirmwareReview(wizard);
    }
    if (step === "result") setText("firmwareResultMessage", wizard.resultMessage);
    applyBusyState();
    syncAvailability();
    $(step === "port" ? "firmwarePort" : step === "target" ? "firmwareTarget" : "firmwareWizardTitle").focus();
  }

  function openFirmwareWizard() {
    if (state.firmwareWizard || deviceBusy()) return;
    state.firmwareWizard = { step: "port", ready: [], target: null, controller: null };
    $("firmwarePort").value = "";
    clearFirmwareProbeFeedback();
    document.querySelector(".app-shell").inert = true;
    setHidden("firmwareWizard", false);
    showFirmwareStep("port");
    void refreshPorts({ silent: true });
  }

  function closeFirmwareWizard({ cancelWrite = false } = {}) {
    const wizard = state.firmwareWizard;
    if (!wizard) return;
    if (wizard.step === "write") {
      if (!cancelWrite || !wizard.controller || wizard.controller.signal.aborted) return;
      wizard.controller.abort();
      setText("firmwareProgressLabel", "正在取消，等待当前程序块结束…");
      addLog("warning", "用户请求取消固件升级。");
      syncAvailability();
      return;
    }
    wizard.controller?.abort();
    state.firmwareWizard = null;
    setHidden("firmwareWizard", true);
    document.querySelector(".app-shell").inert = false;
    applyBusyState();
    syncAvailability();
    $("openFirmwareWizardBtn").focus();
  }

  function clearFirmwareProbeFeedback() {
    setFormError("firmwareBootStatus", "");
    setHidden("firmwareBootDetails", true);
    $("firmwareBootDetails").open = false;
    clearNode($("firmwareProbeList"));
    setText("firmwareNextBtn", "下一步");
  }

  function firmwareBack() {
    const wizard = state.firmwareWizard;
    if (!wizard || deviceBusy()) return;
    if (wizard.step === "review" && wizard.ready.length > 1) {
      $("firmwareTarget").value = wizard.target.port;
      wizard.target = null;
      showFirmwareStep("target");
      return;
    }
    wizard.ready = [];
    wizard.target = null;
    clearFirmwareProbeFeedback();
    showFirmwareStep("port");
  }

  function firmwareNext() {
    const wizard = state.firmwareWizard;
    if (!wizard || deviceBusy() || state.portBusy) return;
    if (wizard.step === "port") {
      void probeFirmwareBootMode(wizard);
    } else if (wizard.step === "target") {
      const target = wizard.ready.find((item) => item.port === $("firmwareTarget").value);
      if (!target) return;
      wizard.target = target;
      showFirmwareStep("review");
    }
  }

  async function probeFirmwareBootMode(wizard) {
    const port = $("firmwarePort").value;
    if (occupiedFirmwarePort(port)) return;
    clearFirmwareProbeFeedback();
    const controller = new AbortController();
    wizard.controller = controller;
    showFirmwareStep("probe");
    const result = await runExclusive("检测升级模式", () => {
      applyProgress({ message: "正在监听升级就绪帧…" });
      return call("probeBootMode", { port }, { signal: controller.signal });
    }, { inlineError: true });
    if (state.firmwareWizard !== wizard) return;
    wizard.controller = null;
    const items = Array.isArray(result.value?.results) ? result.value.results : [];
    const bootVersion = state.boot?.bootVersion || "8.01.10";
    if (result.ok) {
      state.ports = Array.isArray(result.value?.ports) ? result.value.ports : [];
      renderPortSelects();
    }
    wizard.ready = items.filter((item) => item.port && item.version === bootVersion && (!port || item.port === port));
    if (wizard.ready.length === 1) {
      wizard.target = wizard.ready[0];
      showFirmwareStep("review");
    } else if (wizard.ready.length > 1) {
      setSelectOptions($("firmwareTarget"), wizard.ready.map((item) => ({ value: item.port, label: item.port })), "请选择目标串口");
      showFirmwareStep("target");
    } else {
      showFirmwareStep("port");
      const incompatible = items.find((item) => item.version);
      let message = "未检测到升级模式。确认电台显示升级画面后重试。";
      if (!result.ok) message = errorMessage(result.error);
      else if (incompatible) message = `检测到 BL ${incompatible.version}，升级要求 BL ${bootVersion}。`;
      else if (!items.length) message = "未找到可自动检测的串口。接好数据线后重试，也可手动选择串口。";
      setFormError("firmwareBootStatus", message);
      const list = $("firmwareProbeList");
      for (const item of items) list.append(make("li", "", `${item.port} · ${item.version ? "BL " + item.version : item.error || "未就绪"}`));
      setHidden("firmwareBootDetails", !list.childElementCount);
      setText("firmwareNextBtn", "重新检测");
    }
  }

  async function flashFirmware() {
    const wizard = state.firmwareWizard;
    if (wizard?.step !== "review" || deviceBusy() || !firmwareIsReady() || occupiedFirmwarePort(wizard.target.port)) return;
    const firmware = state.firmware;
    const controller = new AbortController();
    wizard.controller = controller;
    showFirmwareStep("write");
    const result = await runExclusive("升级固件", () => {
      applyProgress({ message: "正在确认升级模式…" });
      return call("flashFirmware", { port: wizard.target.port, confirmation: firmware.confirmation }, { signal: controller.signal });
    }, { inlineError: true });
    wizard.controller = null;
    wizard.succeeded = result.ok;
    if (result.ok) {
      state.firmware = null;
      renderFirmwareInfo();
      wizard.resultTitle = "升级完成";
      wizard.resultMessage = result.value?.message || "所有程序块已确认。设备重启后请核对应用版本。";
      showFirmwareOutcome("升级程序块已全部确认。");
    } else if (result.canceled) {
      wizard.resultTitle = "已请求取消升级";
      wizard.resultMessage = "保持供电，等待当前程序块结束。重新进入升级模式后，可再次检测。";
    } else {
      wizard.resultTitle = "升级未完成";
      wizard.resultMessage = errorMessage(result.error);
    }
    showFirmwareStep("result");
    void refreshStatus({ silent: true });
  }

  function renderResourceInfo(info) {
    const preview = info?.preview || {};
    setText("resourcePlaceholder", `已载入：${basename(info?.path)}`);
    renderSummary($("resourceSummary"), [
      ["文件", info?.path || "—", { mono: true }],
      ["大小", fmtBytes(preview.bytes ?? info?.fileBytes)],
      ["地址范围", `${preview.start || "—"} – ${preview.endInclusive || "—"}`, { mono: true }],
      ["块数", `${fmtInt(preview.blocks)} × 128 B`],
      ["格式", preview.officialZk ? "官方 .ZK 长度" : "自定义资源长度"],
      ["SHA-256", preview.sha256 || "—", { mono: true }],
    ], [{
      text: "写入按文件原样从 0x050000 开始，不会自动补足整个 384 KiB 窗口。",
      className: "summary-warning",
    }]);
    setHidden("resourceSummary", false);
    renderResourceBackupStatus();
  }

  function renderResourceBackupStatus() {
    const box = $("resourceBackupStatus");
    if (!box) return;
    clearNode(box);
    if (!state.resourceBackup) {
      box.textContent = state.resource ? "尚未完成写前备份" : "选择资源文件后可执行写前备份";
      return;
    }
    box.append(
      make("strong", "", "写前备份已完成"),
      make("div", "mono wrap", state.resourceBackup.filePath || "—"),
      make("div", "mono wrap", `SHA-256 ${state.resourceBackup.sha256 || "—"}`),
      make("div", "muted", `包含 ${fmtInt((state.resourceBackup.regions || []).length)} 个区域、信道和资源窗口。`),
    );
  }

  async function chooseResource() {
    const result = await runExclusive("载入资源文件", () => call("chooseResource", {}));
    if (!result.ok) return;
    state.resource = result.value;
    state.resourceBackup = null;
    renderResourceInfo(result.value);
    toast("success", "资源文件校验通过", `${fmtInt(result.value?.preview?.bytes)} B。请先执行写前备份。`);
    syncAvailability();
  }

  async function backupBeforeResource() {
    const result = await runExclusive("写入资源前备份", () => call("backupBeforeResource", {}));
    if (!result.ok) return;
    state.resourceBackup = result.value?.backup || null;
    renderResourceBackupStatus();
    toast("success", "写前备份已完成", "备份 SHA-256 已绑定到本次资源写入。");
    syncAvailability();
  }

  async function writeResource() {
    if (!state.resource || !state.resourceBackup) return;
    const expected = String(state.resource.confirmation || "");
    const confirmed = await askConfirm({
      title: "写入 .ZK 资源",
      body: `将把 ${fmtInt(state.resource?.preview?.bytes)} B 从 ${state.resource?.preview?.start || "0x050000"} 开始写入。\n写前备份：${basename(state.resourceBackup.filePath)}`,
      okLabel: "写入资源",
    });
    if (!confirmed) return;
    const result = await runExclusive("写入资源文件", () => call("writeResource", {
      backupDigest: state.resourceBackup.sha256,
      confirmation: expected,
    }));
    if (!result.ok) return;
    state.resourceBackup = null;
    renderResourceBackupStatus();
    toast("success", "资源写入完成", "写入后已重新读取并核对 SHA-256。");
    syncAvailability();
  }

  async function exportResource() {
    const size = Number.parseInt($("exportResourceSize")?.value || "348160", 10);
    const result = await runExclusive("导出资源窗口", () => call("exportResource", { size }));
    if (!result.ok) return;
    const preview = result.value?.preview || {};
    renderSummary($("exportResourceSummary"), [
      ["文件", result.value?.path || "—", { mono: true }],
      ["大小", fmtBytes(preview.bytes)],
      ["范围", `${preview.start || "—"} – ${preview.endInclusive || "—"}`, { mono: true }],
      ["SHA-256", preview.sha256 || "—", { mono: true }],
    ]);
    setHidden("exportResourceSummary", false);
    toast("success", "资源窗口已导出", basename(result.value?.path));
  }

  function renderPictureFrame(container, info, placeholder) {
    if (!container) return;
    clearNode(container);
    if (!info || !info.pngBase64) {
      container.append(make("span", "", placeholder || "无图像"));
      return;
    }
    const image = make("img", "picture-image");
    image.alt = "128×64 单色开机图预览";
    image.src = `data:image/png;base64,${info.pngBase64}`;
    const caption = make("div", "picture-caption", `${fmtInt(info.width)}×${fmtInt(info.height)} · 容器 ${fmtInt(info.containerBytes)} B · ${shortHash(info.containerSha256, 16)}`);
    caption.title = info.containerSha256 || "";
    container.append(image, caption);
  }

  async function readPicture() {
    const result = await runExclusive("读取开机图", () => call("readPicture", {}));
    if (!result.ok) {
      if (result.error) {
        renderPictureFrame($("currentPictureFrame"), null, "读取失败；若容器为擦除状态 0xFF，则没有可显示图像");
      }
      return;
    }
    state.currentPicture = result.value;
    renderPictureFrame($("currentPictureFrame"), result.value, "读取失败");
    toast("success", "开机图读取完成", "已转换为 128×64 预览。");
  }

  async function choosePicture() {
    const result = await runExclusive("载入开机图", () => call("choosePicture", {}));
    if (!result.ok) return;
    state.picturePending = result.value;
    renderPictureFrame($("pendingPictureFrame"), result.value, "未选择");
    renderSummary($("pictureSummary"), [
      ["源文件", result.value?.path || "—", { mono: true }],
      ["源尺寸", `${fmtInt(result.value?.sourceWidth)}×${fmtInt(result.value?.sourceHeight)} · ${fmtInt(result.value?.sourceBpp)} 位`],
      ["目标容器", `${fmtInt(result.value?.containerBytes)} B`],
      ["容器 SHA-256", result.value?.containerSha256 || "—", { mono: true }],
    ], [{ text: "BMP 会拉伸到 128×64；暗像素在屏幕上点亮。", className: "summary-warning" }]);
    setHidden("pictureSummary", false);
    toast("success", "开机图转换完成", `源图 ${result.value?.sourceWidth}×${result.value?.sourceHeight}。`);
    syncAvailability();
  }

  async function writePicture() {
    if (!state.picturePending) return;
    const expected = String(state.picturePending.confirmation || "");
    const confirmed = await askConfirm({
      title: "写入开机图",
      body: "将覆盖电台 0x045000 处的 1,032 B 开机图容器。写入后会读取整块并核对 SHA-256。",
      okLabel: "写入开机图",
    });
    if (!confirmed) return;
    const result = await runExclusive("写开机图", () => call("writePicture", { confirmation: expected }));
    if (!result.ok) return;
    state.currentPicture = result.value;
    state.picturePending = null;
    renderPictureFrame($("currentPictureFrame"), result.value, "未读取");
    renderPictureFrame($("pendingPictureFrame"), null, "写入完成，等待重新选择");
    setHidden("pictureSummary", true);
    toast("success", "开机图写入完成", "已从电台重新读取并核对 SHA-256。");
    syncAvailability();
  }

  function setFormError(id, message) {
    const node = $(id);
    if (!node) return;
    node.textContent = message || "";
    node.classList.toggle("hidden", !message);
  }

  function renderProjectStatus() {
    const status = state.status || {};
    const offline = Boolean(status.connected && status.offline);
    const chip = $("projectModeChip");
    if (chip) {
      chip.textContent = offline ? "离线 DAT 工程" : (status.connected ? "在线 · DAT 可导出" : "未打开工程");
      chip.className = `chip ${offline ? "chip-warning" : (status.connected ? "chip-ok" : "")}`.trim();
    }
    const statusBox = $("projectStatus");
    if (statusBox) {
      if (offline) {
        statusBox.textContent = `${status.project || "未命名.dat"} · ${state.projectLoaded ? "已载入" : "内存工程"} · 只影响本进程内存`;
      } else if (status.connected) {
        statusBox.textContent = `${status.port || "串口"} 已连接。DAT 导出读取 17 个配置区，不是 NOR 全片转储。打开或新建 DAT 会先断开串口。`;
      } else {
        statusBox.textContent = "尚未连接电台或打开 DAT。在线连接后可读取 17 个配置区导出；也可打开官方文件或新建空白工程离线编辑。";
      }
    }
    if (state.datExport) {
      renderDATExportSummary(state.datExport);
    } else if (offline) {
      renderSummary($("projectSummary"), [
        ["工程名称", status.project || "未命名.dat"],
        ["源文件 SHA-256", status.projectSha256 || "新建工程无源摘要", { mono: true }],
        ["存储形式", "内存 880,640 B 配置镜像"],
        ["保存方式", "导出 DAT 后写入磁盘"],
        ["电台连接", "未连接"],
      ]);
      setHidden("projectSummary", false);
    } else {
      setHidden("projectSummary", true);
    }
  }

  function renderDATExportSummary(result) {
    const source = result?.source === "radio"
      ? `在线电台 ${Number(result?.regionCount) || 17} 个配置区`
      : result?.source === "dat-envelope"
        ? `原始 DAT 封套 + ${Number(result?.regionCount) || 17} 个配置区`
        : `空白工程 + ${Number(result?.regionCount) || 17} 个配置区`;
    renderSummary($("projectSummary"), [
      ["导出文件", result?.path || result?.name || "—", { mono: true }],
      ["大小", fmtBytes(result?.bytes)],
      ["SHA-256", result?.sha256 || "—", { mono: true }],
      ["数据来源", source],
      ["数据范围", "CPS 0.56 配置区，不是 NOR 全片转储"],
    ], (result?.warnings || []).map((text) => ({ text, className: "summary-warning" })));
    setHidden("projectSummary", false);
  }

  function showProjectWarnings(warnings) {
    const list = Array.isArray(warnings) ? warnings.filter(Boolean) : [];
    const box = $("projectWarnings");
    if (!box) return;
    clearNode(box);
    if (!list.length) {
      setHidden(box, true);
      return;
    }
    box.append(make("strong", "summary-warning", "工程提示"));
    const ul = make("ul", "warning-list");
    for (const warning of list) ul.append(make("li", "", warning));
    box.append(ul);
    setHidden(box, false);
  }

  async function openDATProject() {
    if (deviceBusy()) return;
    const expected = "UV-K10 Pro CPS 0.56";
    const confirmed = await askConfirm({
      title: "打开官方 DAT 工程",
      body: "将打开官方 CPS 0.56 配置 DAT，并在内存中替换当前工作上下文。\n如果当前已连接电台，会先关闭串口；此操作不会写入设备。",
      okLabel: "选择 DAT 文件",
    });
    if (!confirmed) return;
    const result = await runExclusive("打开 DAT 工程", () => call("openDAT", { confirmation: expected }));
    if (!result.ok) return;
    resetDeviceState();
    state.project = result.value;
    state.projectLoaded = true;
    applyStatus(result.value?.status || state.status);
    showProjectWarnings(result.value?.warnings);
    renderProjectStatus();
    syncAvailability();
    toast("success", "DAT 工程已打开", `${basename(result.value?.name)} · SHA ${shortHash(result.value?.sha256, 16)}`);
  }

  async function newDATProject() {
    if (deviceBusy()) return;
    const connectedNow = connected();
    const confirmed = await askConfirm({
      title: "新建空白 DAT 工程",
      body: connectedNow
        ? "将关闭当前串口/工程并建立一个 FF 填充的内存工程。此操作不会写入设备。"
        : "建立一个 FF 填充的内存工程。导出时非配置区可能保持 FF，这不是 NOR 全片转储。",
      okLabel: "新建工程",
    });
    if (!confirmed) return;
    const result = await runExclusive("新建 DAT 工程", () => call("newDAT", {}));
    if (!result.ok) return;
    resetDeviceState();
    state.project = result.value;
    state.projectLoaded = true;
    applyStatus(result.value?.status || state.status);
    showProjectWarnings(result.value?.warnings);
    renderProjectStatus();
    syncAvailability();
    toast("success", "空白工程已建立", "配置字段初值为 FF；请读取或设置后再导出。");
  }

  async function exportDATProject() {
    if (!connected()) {
      toast("warning", "没有可导出的数据", "请连接电台，或打开/新建 DAT 工程。");
      return;
    }
    if (!readable()) {
      toast("warning", "需要先认证", "设备已设置编程密码，请先在认证页完成认证。");
      return;
    }
    const result = await runExclusive("导出 DAT 工程", () => call("exportDAT", {}));
    if (!result.ok) return;
    state.datExport = result.value;
    renderProjectStatus();
    toast("success", "DAT 已导出", basename(result.value?.path || result.value?.name));
  }

  function renderVFOs() {
    const body = $("vfoTableBody");
    if (!body) return;
    clearNode(body);
    if (!state.vfosLoaded) {
      const row = document.createElement("tr");
      const cell = make("td");
      cell.colSpan = 8;
      cell.append(make("div", "empty-state", connected() ? "点击“读取 VFO”载入 14 个记录。" : "连接电台或打开 DAT 后读取 VFO。"));
      row.append(cell);
      body.append(row);
      return;
    }
    const fragment = document.createDocumentFragment();
    for (const vfo of state.vfos) {
      const channel = vfo.channel || {};
      const row = document.createElement("tr");
      const label = make("td", "channel-number", vfo.label || `B${Number(vfo.band) + 1}${vfo.side === 0 ? "A" : "B"}`);
      const name = make("td", "channel-name", channel.name || (vfo.empty ? "空记录" : "（未命名）"));
      const frequency = make("td", "channel-freq", channel.frequencyHz ? `${fmtMHz(channel.frequencyHz)} MHz` : "—");
      const mode = make("td", "", AUDIO_LABELS[channel.audio] || "—");
      const power = make("td", "", POWER_LABELS[channel.power] ?? "—");
      const bandwidth = make("td", "", channel.frequencyHz ? (channel.narrow ? "窄带" : "宽带") : "—");
      const status = make("td");
      status.append(make("span", `badge ${vfo.empty ? "badge-warn" : "badge-ok"}`, vfo.empty ? "空/待初始化" : "有记录"));
      const action = make("td", "", "");
      const button = make("button", "row-btn", "编辑");
      button.type = "button";
      button.disabled = deviceBusy() || !writable();
      button.addEventListener("click", () => openVFOEditor(vfo));
      action.append(button);
      row.append(label, name, frequency, mode, power, bandwidth, status, action);
      fragment.append(row);
    }
    body.append(fragment);
  }

  async function readVFOs({ silent = false } = {}) {
    const result = await runExclusive("读取 VFO", () => call("readVFO", {}));
    if (!result.ok) return;
    state.vfos = Array.isArray(result.value?.vfos) ? result.value.vfos : [];
    state.vfosLoaded = true;
    renderVFOs();
    if (!silent) toast("success", "VFO 读取完成", `共 ${fmtInt(state.vfos.length)} 项。`);
  }

  function settingFieldValue(field, value) {
    if (field.type === "frequency") {
      const hz = Number(value);
      return Number.isFinite(hz) ? (hz / 1e6).toFixed(5) : "0.00000";
    }
    if (field.type === "bool" || field.type === "bit") return Boolean(value);
    return value ?? "";
  }

  function settingControlValue(field, control) {
    if (Array.isArray(field.options) && field.options.length) return Number(control.value);
    if (field.type === "frequency") {
      const mhz = Number.parseFloat(control.value);
      if (!Number.isFinite(mhz) || mhz < 0) throw new Error(`${field.label}频率无效。`);
      return Math.round(mhz * 100000) * 10;
    }
    if (field.type === "bool" || field.type === "bit") return control.value === "true";
    if (field.type === "text" || field.type === "coordinate") return String(control.value || "");
    const number = Number(control.value);
    if (!Number.isFinite(number)) throw new Error(`${field.label}必须是数值。`);
    return number;
  }

  function renderSettings() {
    const container = $("settingsFields");
    if (!container) return;
    clearNode(container);
    const groupSelect = $("settingsGroup");
    const groups = Array.isArray(state.settings.groups) ? state.settings.groups : [];
    if (groupSelect) {
      const current = state.settings.group || String(groupSelect.value || "");
      clearNode(groupSelect);
      groups.forEach((group) => {
        const option = make("option", "", group.label || group.id);
        option.value = String(group.id);
        groupSelect.append(option);
      });
      if (!groups.length) {
        const option = make("option", "", "读取后选择分组");
        option.value = "";
        groupSelect.append(option);
      } else if (groups.some((group) => String(group.id) === current)) {
        groupSelect.value = current;
      } else {
        groupSelect.value = String(groups[0].id);
        state.settings.group = groups[0].id;
      }
    }
    if (!state.settings.loaded || !state.settings.fields.length) {
      container.append(make("div", "empty-state", connected() ? "点击“读取设置”载入动态字段。" : "尚未连接电台或打开离线工程。"));
      setHidden("settingsSummary", true);
      setHidden("openHiddenBandPlanBtn", true);
      return;
    }
    const selectedGroup = state.settings.group || String(groupSelect?.value || "");
    setHidden("openHiddenBandPlanBtn", selectedGroup !== "advanced");
    const fields = state.settings.fields.filter((field) => !selectedGroup || field.group === selectedGroup);
    if (!fields.length) {
      container.append(make("div", "empty-state", "此分组没有字段。"));
      return;
    }
    const groupInfo = groups.find((group) => String(group.id) === selectedGroup);
    const grid = make("div", "settings-grid");
    for (const field of fields) {
      const wrapper = make("label", `field setting-field${field.writable ? "" : " readonly"}`);
      wrapper.append(make("span", "", field.label || field.id));
      let control;
      const options = Array.isArray(field.options) ? field.options : [];
      if (options.length) {
        control = make("select");
        for (const option of options) {
          const item = make("option", "", `${option.label} · ${option.value}`);
          item.value = String(option.value);
          control.append(item);
        }
        const current = String(field.value);
        if (!options.some((option) => String(option.value) === current)) {
          const original = make("option", "", `原值 · ${current}`);
          original.value = current;
          control.append(original);
        }
        control.value = current;
      } else if (field.type === "bool" || field.type === "bit") {
        control = make("select");
        const off = make("option", "", "关闭");
        off.value = "false";
        const on = make("option", "", "开启");
        on.value = "true";
        control.append(off, on);
        control.value = Boolean(field.value) ? "true" : "false";
      } else if (field.type === "text" || field.type === "coordinate") {
        control = make("input");
        control.type = "text";
        control.value = String(settingFieldValue(field, field.value));
      } else {
        control = make("input");
        control.type = "number";
        control.step = field.type === "frequency" ? "0.00001" : "1";
        if (field.min !== undefined && field.min !== null) {
          control.min = field.type === "frequency" ? String(Number(field.min) / 1e6) : String(field.min);
        }
        if (field.max !== undefined && field.max !== null) {
          control.max = field.type === "frequency" ? String(Number(field.max) / 1e6) : String(field.max);
        }
        control.value = String(settingFieldValue(field, field.value));
      }
      control.dataset.settingId = field.id;
      control.dataset.settingType = field.type;
      control.dataset.writable = String(Boolean(field.writable));
      try {
        control.dataset.original = JSON.stringify(settingControlValue(field, control));
      } catch {
        control.dataset.original = JSON.stringify(field.value);
      }
      control.disabled = !field.writable;
      wrapper.append(control);
      const meta = make("div", "setting-meta");
      meta.append(make("span", "badge", String(field.type || "value")));
      if (field.length) meta.append(make("span", "badge", `${field.length} B`));
      if (!field.writable) meta.append(make("span", "badge badge-warn", "只读"));
      wrapper.append(meta);
      if (field.help) wrapper.append(make("p", "setting-help", field.help));
      grid.append(wrapper);
    }
    const head = make("div", "settings-group-head");
    const groupStatus = make("span", "muted", `${fields.length} 个字段`);
    if (selectedGroup === "advanced") groupStatus.id = "hiddenSettingsState";
    head.append(make("h2", "", groupInfo?.label || selectedGroup), groupStatus);
    container.append(head);
    if (selectedGroup === "aprs" && state.status?.aprsTxChannelABSupported) {
      container.append(make("p", "muted", "每条信道或 VFO 的 APRS 发射信道可选择对应信道 A 或 B。"));
    }
    container.append(grid);
    renderSummary($("settingsSummary"), [
      ["分组", groupInfo?.label || selectedGroup],
      ["字段数", fmtInt(fields.length)],
      ["区域摘要", Object.entries(state.settings.regionDigests || {}).map(([id, hash]) => `${id}:${shortHash(hash, 8)}`).join(" · ") || "—", { mono: true }],
    ]);
    setHidden("settingsSummary", false);
  }

  async function readSettings({ silent = false, group: requestedGroup } = {}) {
    const group = requestedGroup ?? String($("settingsGroup")?.value || state.settings.group || "");
    const result = await runExclusive("读取常规设置", () => call("readSettings", { group: "" }));
    if (!result.ok) return;
    state.settings.groups = Array.isArray(result.value?.groups) ? result.value.groups : [];
    state.settings.fields = Array.isArray(result.value?.fields) ? result.value.fields : [];
    state.settings.regionDigests = result.value?.region || {};
    state.settings.loaded = true;
    if (group && state.settings.groups.some((item) => String(item.id) === group)) state.settings.group = group;
    else state.settings.group = String(state.settings.groups[0]?.id || "general");
    renderSettings();
    syncAvailability();
    if (!silent) toast("success", "设置读取完成", `${fmtInt(state.settings.fields.length)} 个字段，${fmtInt(state.settings.groups.length)} 个分组。`);
  }

  function settingChanges() {
    const changes = {};
    for (const control of document.querySelectorAll('[data-setting-id][data-writable="true"]')) {
      const field = state.settings.fields.find((item) => item.id === control.dataset.settingId);
      if (!field) continue;
      const value = settingControlValue(field, control);
      if (JSON.stringify(value) !== control.dataset.original) changes[field.id] = value;
    }
    return changes;
  }

  function hasDeviceDrafts() {
    if (state.channelDrafts.size || state.broadcast.drafts.size || state.region?.dirty) return true;
    try {
      return Object.keys(settingChanges()).length > 0;
    } catch {
      return true;
    }
  }

  async function saveSettings() {
    if (!state.settings.loaded) return;
    let changes;
    try {
      changes = settingChanges();
    } catch (error) {
      toast("error", "设置值无效", errorMessage(error));
      return;
    }
    if (!Object.keys(changes).length) {
      toast("info", "没有变化", "当前分组的可写字段与读取值完全一致。");
      return;
    }
    const preview = await runExclusive("预检常规设置", () => call("previewSettings", { changes }));
    if (!preview.ok) return;
    const result = await runTransaction(preview.value, { title: "保存常规设置" });
    if (!result.ok) return;
    await readSettings({ silent: true });
    toast("success", "设置保存完成", `${fmtInt(Object.keys(changes).length)} 个字段已写入并重新读取。`);
  }

  function switchDataPane(name) {
    const valid = document.querySelector(`.data-pane[data-pane="${name}"]`);
    if (!valid) return;
    state.dataPane = name;
    document.querySelectorAll("[data-data-pane]").forEach((button) => {
      button.classList.toggle("active", button.dataset.dataPane === name);
    });
    document.querySelectorAll(".data-pane[data-pane]").forEach((pane) => {
      pane.classList.toggle("active", pane.dataset.pane === name);
    });
    syncAvailability();
  }

  function fillChannelReferenceSelect(select) {
    if (!select || select.options.length) return;
    const empty = make("option", "", "空 / 未指定");
    empty.value = "65535";
    const current = make("option", "", "当前信道");
    current.value = String(0x5a5a);
    select.append(empty, current);
    for (let number = 1; number <= 999; number += 1) {
      const option = make("option", "", `CH${String(number).padStart(3, "0")}`);
      option.value = String(number - 1);
      select.append(option);
    }
  }

  function scanIndex() {
    return Math.max(0, Math.min(31, Number.parseInt($("scanListSelect")?.value || "0", 10) || 0));
  }

  function renderScanEditor() {
    const list = state.scanLists[scanIndex()] || null;
    const controls = ["scanName", "scanPriority1", "scanPriority2", "scanMembers"];
    if (!state.scanListsLoaded || !list) {
      controls.forEach((id) => { if ($(id)) $(id).value = ""; });
      setText("scanSummary", "读取后显示列表摘要。");
      setHidden("scanSummary", false);
      return;
    }
    fillChannelReferenceSelect($("scanPriority1"));
    fillChannelReferenceSelect($("scanPriority2"));
    $("scanName").value = list.name || "";
    const priorities = Array.isArray(list.priorities) ? list.priorities : [0xffff, 0xffff];
    $("scanPriority1").value = String(priorities[0] ?? 0xffff);
    $("scanPriority2").value = String(priorities[1] ?? 0xffff);
    const members = Array.isArray(list.members) ? list.members : [];
    $("scanMembers").value = members.map((value) => `CH${String(Number(value) + 1).padStart(3, "0")}`).join(", ");
    setText("scanStatus", `列表 ${scanIndex() + 1} / 32 · ${members.length} 个成员`);
    renderSummary($("scanSummary"), [
      ["名称", list.name || "（未命名）"],
      ["优先 1", scanPriorityLabel(priorities[0])],
      ["优先 2", scanPriorityLabel(priorities[1])],
      ["成员数", `${fmtInt(members.length)} / 48`],
      ["原始槽位", `${fmtInt((list.memberSlots || []).filter((value) => Number(value) < 999).length)} 个有效`],
    ]);
    setHidden("scanSummary", false);
  }

  function scanPriorityLabel(value) {
    const number = Number(value);
    if (number === 0xffff) return "空 / 未指定";
    if (number === 0x5a5a) return "当前信道";
    if (number >= 0 && number < 999) return `CH${String(number + 1).padStart(3, "0")}`;
    return `未知值 ${number}`;
  }

  function renderScanLists() {
    const select = $("scanListSelect");
    if (!select) return;
    const current = String(select.value || "0");
    clearNode(select);
    for (let index = 0; index < 32; index += 1) {
      const list = state.scanLists[index];
      const suffix = state.scanListsLoaded ? ` · ${list?.name || "未命名"} · ${(list?.members || []).length} CH` : "";
      const option = make("option", "", `列表 ${String(index + 1).padStart(2, "0")}${suffix}`);
      option.value = String(index);
      select.append(option);
    }
    if ([...select.options].some((option) => option.value === current)) select.value = current;
    if (state.scanListsLoaded) {
      setText("scanStatus", `32 组已读取 · 当前列表 ${scanIndex() + 1}`);
      setText("dataModeChip", "扫描列表已读取");
    } else {
      setText("scanStatus", "尚未读取");
    }
    renderScanEditor();
  }

  async function readScanLists({ silent = false } = {}) {
    const result = await runExclusive("读取扫描列表", () => call("readScanLists", {}));
    if (!result.ok) return;
    state.scanLists = Array.isArray(result.value?.lists) ? result.value.lists : [];
    state.scanListsLoaded = true;
    renderScanLists();
    if (!silent) toast("success", "扫描列表读取完成", `${fmtInt(state.scanLists.length)} 组。`);
  }

  function parseScanMembers(text) {
    const raw = String(text || "").trim();
    if (!raw) return [];
    const values = [];
    const seen = new Set();
    for (const token of raw.split(/[\s,，;；]+/).filter(Boolean)) {
      const match = /^(?:ch)?0*(\d{1,3})$/i.exec(token);
      if (!match) throw new Error(`无法识别扫描成员“${token}”，请输入 CH001–CH999。`);
      const number = Number(match[1]);
      if (number < 1 || number > 999) throw new Error(`扫描成员 ${token} 超出 CH001–CH999。`);
      if (seen.has(number)) throw new Error(`扫描成员 CH${String(number).padStart(3, "0")} 重复。`);
      seen.add(number);
      values.push(number - 1);
    }
    if (values.length > 48) throw new Error("扫描列表最多 48 个成员。");
    return values;
  }

  async function saveScanList(event) {
    event.preventDefault();
    if (!state.scanListsLoaded) return;
    let members;
    try {
      members = parseScanMembers($("scanMembers").value);
    } catch (error) {
      setFormError("scanError", errorMessage(error));
      return;
    }
    setFormError("scanError", "");
    const edit = {
      index: scanIndex(),
      name: String($("scanName").value || ""),
      priorities: [Number($("scanPriority1").value), Number($("scanPriority2").value)],
      members,
    };
    const preview = await runExclusive("预检扫描列表", () => call("previewScanList", { edit }));
    if (!preview.ok) {
      setFormError("scanError", errorMessage(preview.error));
      return;
    }
    const result = await runTransaction(preview.value, { title: "保存扫描列表" });
    if (!result.ok) return;
    await readScanLists({ silent: true });
    toast("success", "扫描列表保存完成", `列表 ${edit.index + 1} 已写入并重新读取。`);
  }

  function contactIndex() {
    return Math.max(0, Math.min(15, Number.parseInt($("contactSelect")?.value || "0", 10) || 0));
  }

  function renderContacts() {
    const select = $("contactSelect");
    if (!select) return;
    const current = String(select.value || "0");
    clearNode(select);
    for (let index = 0; index < 16; index += 1) {
      const contact = state.contacts.list[index];
      const suffix = state.contacts.loaded ? ` · ${contact?.name || "空"} ${contact?.code || ""}` : "";
      const option = make("option", "", `联系人 ${String(index + 1).padStart(2, "0")}${suffix}`);
      option.value = String(index);
      select.append(option);
    }
    if ([...select.options].some((option) => option.value === current)) select.value = current;
    const contact = state.contacts.list[contactIndex()];
    if (state.contacts.loaded && contact) {
      $("contactName").value = contact.name || "";
      $("contactCode").value = contact.code || "";
      setText("contactStatus", `${state.contacts.label || state.contacts.kind} · 16 条`);
      setText("dataModeChip", `${state.contacts.label || state.contacts.kind}已读取`);
    } else {
      $("contactName").value = "";
      $("contactCode").value = "";
      setText("contactStatus", "尚未读取");
    }
  }

  async function readContacts({ silent = false } = {}) {
    const kind = String($("contactKind")?.value || "dtmf");
    const result = await runExclusive("读取联系人", () => call("readContacts", { kind }));
    if (!result.ok) return;
    state.contacts = {
      kind,
      label: String(result.value?.label || (kind === "dtmf" ? "DTMF 联系人" : "五音联系人")),
      list: Array.isArray(result.value?.contacts) ? result.value.contacts : [],
      loaded: true,
    };
    renderContacts();
    if (!silent) toast("success", "联系人读取完成", `${state.contacts.label}：${fmtInt(state.contacts.list.length)} 条。`);
  }

  async function saveContact(event) {
    event.preventDefault();
    if (!state.contacts.loaded) return;
    const code = String($("contactCode").value || "");
    if (!/^\d{0,8}$/.test(code)) {
      setFormError("contactError", "联系人代码只能包含数字 0–9，最多 8 位。");
      return;
    }
    setFormError("contactError", "");
    const edit = { index: contactIndex(), name: String($("contactName").value || ""), code };
    const preview = await runExclusive("预检联系人", () => call("previewContact", { kind: state.contacts.kind, edit }));
    if (!preview.ok) {
      setFormError("contactError", errorMessage(preview.error));
      return;
    }
    const result = await runTransaction(preview.value, { title: "保存联系人" });
    if (!result.ok) return;
    await readContacts({ silent: true });
    toast("success", "联系人保存完成", `联系人 ${edit.index + 1} 已写入并重新读取。`);
  }

  function messageIndex() {
    return Math.max(0, Math.min(63, Number.parseInt($("messageSelect")?.value || "0", 10) || 0));
  }

  function renderMessageDetail() {
    const box = $("messageDetail");
    const message = state.messages[messageIndex()];
    if (!box || !state.messagesLoaded || !message) {
      if (box) box.textContent = "读取后显示记录状态。";
      return;
    }
    renderSummary(box, [
      ["序号", `#${message.index + 1}`],
      ["启用", message.active ? "是" : "否"],
      ["有效索引", message.valid ? "是" : "否"],
      ["索引原值", fmtAddress(message.indexRaw, 8), { mono: true }],
      ["CPS 可见", message.cpsVisible ? "是" : "否，受启用前缀阻断"],
      ["文本编码", message.textEncodingValid ? "有效" : "含非 UTF-8 原始字节"],
      ["文本字节数", `${new TextEncoder().encode(String(message.text || "")).length} / 48 B`],
    ], message.cpsVisible ? [] : [{ text: "此记录即使启用，也可能因前面存在无效记录而不被官方 CPS 显示。", className: "summary-warning" }]);
  }

  function renderMessages() {
    const select = $("messageSelect");
    const body = $("messageTableBody");
    if (!select || !body) return;
    const current = String(select.value || "0");
    clearNode(select);
    for (let index = 0; index < 64; index += 1) {
      const message = state.messages[index];
      const stateText = state.messagesLoaded ? (message.cpsVisible ? "可见" : (message.active ? "启用但前缀阻断" : "未启用")) : "";
      const option = make("option", "", `短信 ${String(index + 1).padStart(2, "0")}${stateText ? ` · ${stateText}` : ""}`);
      option.value = String(index);
      select.append(option);
    }
    if ([...select.options].some((option) => option.value === current)) select.value = current;
    const message = state.messages[messageIndex()];
    if (state.messagesLoaded && message) {
      $("messageActive").checked = Boolean(message.active);
      $("messageText").value = message.text || "";
      setText("messageStatus", `64 条 · 当前 #${message.index + 1}`);
      setText("dataModeChip", "预置短信已读取");
    } else {
      $("messageActive").checked = false;
      $("messageText").value = "";
      setText("messageStatus", "尚未读取");
    }
    clearNode(body);
    if (!state.messagesLoaded) {
      const row = document.createElement("tr");
      const cell = make("td");
      cell.colSpan = 5;
      cell.append(make("div", "empty-state", "读取后显示 64 条记录。"));
      row.append(cell);
      body.append(row);
      renderMessageDetail();
      return;
    }
    const fragment = document.createDocumentFragment();
    state.messages.forEach((item) => {
      const row = document.createElement("tr");
      row.append(
        make("td", "channel-number", `#${String(item.index + 1).padStart(2, "0")}`),
        make("td", "", item.active ? "是" : "否"),
        make("td", "mono", fmtAddress(item.indexRaw, 8)),
        make("td", "", item.cpsVisible ? "可见" : "不可见"),
        make("td", "tone-cell", item.text || "（空）"),
      );
      if (!item.cpsVisible) row.classList.add("row-warning");
      fragment.append(row);
    });
    body.append(fragment);
    renderMessageDetail();
  }

  async function readMessages({ silent = false } = {}) {
    const result = await runExclusive("读取预置短信", () => call("readMessages", {}));
    if (!result.ok) return;
    state.messages = Array.isArray(result.value?.messages) ? result.value.messages : [];
    state.messagesLoaded = true;
    renderMessages();
    if (!silent) toast("success", "预置短信读取完成", `共 ${fmtInt(state.messages.length)} 条。`);
  }

  async function saveMessage(event) {
    event.preventDefault();
    if (!state.messagesLoaded) return;
    const edit = {
      index: messageIndex(),
      active: $("messageActive").checked,
      text: String($("messageText").value || ""),
    };
    setFormError("messageError", "");
    const preview = await runExclusive("预检预置短信", () => call("previewMessage", { edit }));
    if (!preview.ok) {
      setFormError("messageError", errorMessage(preview.error));
      return;
    }
    const result = await runTransaction(preview.value, { title: "保存预置短信" });
    if (!result.ok) return;
    await readMessages({ silent: true });
    toast("success", "预置短信保存完成", `#${edit.index + 1} 已写入并重新读取。`);
  }

  function renderChannelCSVSummary(csv) {
    const box = $("channelCsvSummary");
    if (!box || !csv) return;
    const warnings = Array.isArray(csv.warnings) ? csv.warnings.filter(Boolean) : [];
    renderSummary(box, [
      ["文件", csv.fileName || "—"],
      ["SHA-256", csv.sha256 || "—", { mono: true }],
      ["CSV 行数", fmtInt(csv.rows)],
      ["空行", fmtInt(csv.emptyRows)],
      ["变化", fmtInt(csv.changed)],
      ["新建", fmtInt(csv.created)],
      ["尾部删除", fmtInt(csv.deleted)],
    ], [
      csv.deleted > 0 ? { text: `短表尾部省略的有效信道会被删除：本次涉及 ${fmtInt(csv.deleted)} 条。旧记录字节会保留，只把属性槽改为 0xFF。`, className: "summary-danger" } : "",
      ...warnings.map((text) => ({ text, className: "summary-warning" })),
    ]);
    setHidden(box, false);
  }

  async function importChannelCSV() {
    const imported = await runExclusive("预检官方 CSV", () => call("importChannelCSV", {}));
    if (!imported.ok) return;
    const csv = imported.value?.csv || {};
    renderChannelCSVSummary(csv);
    const result = await runTransaction(imported.value?.transaction, { title: "导入官方 CSV" });
    if (!result.ok) return;
    await readChannels();
    toast("success", "CSV 导入完成", `${fmtInt(csv.changed)} 项变化已写入并重新读取；新建 ${fmtInt(csv.created)}，删除 ${fmtInt(csv.deleted)}。`);
  }

  async function exportChannelCSV() {
    const result = await runExclusive("导出官方 CSV", () => call("exportChannelCSV", {}));
    if (!result.ok) return;
    renderChannelCSVSummary({
      fileName: result.value?.name || basename(result.value?.path),
      sha256: result.value?.sha256,
      rows: state.channels.length,
      emptyRows: 0,
      changed: 0,
      created: 0,
      deleted: 0,
      warnings: [],
    });
    renderSummary($("channelCsvSummary"), [
      ["导出文件", result.value?.path || result.value?.name || "—", { mono: true }],
      ["大小", fmtBytes(result.value?.bytes)],
      ["SHA-256", result.value?.sha256 || "—", { mono: true }],
    ]);
    setHidden("channelCsvSummary", false);
    toast("success", "官方 CSV 已导出", basename(result.value?.path || result.value?.name));
  }

  const BROADCAST_BAND_NAMES = ["fm", "lw", "mw", "sw"];
  const BROADCAST_MODES = [["", "—"], [1, "AM"], [2, "LSB"], [3, "USB"]];
  const BROADCAST_HEADER_FIELDS = {
    mode: "radioHeaderMode", channelIndex: "radioHeaderChannelIndex", agc: "radioHeaderAgc",
    fmStep: "radioHeaderFmStep", amStep: "radioHeaderAmStep", ssbStep: "radioHeaderSsbStep",
    amBandwidth: "radioHeaderAmBandwidth", ssbBandwidth: "radioHeaderSsbBandwidth",
  };

  function newBroadcastState(chip = "si4732") {
    return { chip, band: "fm", banks: [], sha256: "", page: 1, pages: 1, drafts: new Map(), notice: "" };
  }

  function currentBroadcastBank() {
    return state.broadcast.banks.find((bank) => bank.band === state.broadcast.band) || null;
  }

  function setBroadcastSettings(open) {
    setHidden("broadcastSettings", !open);
    $("broadcastSettingsBtn").setAttribute("aria-expanded", String(open));
  }

  function renderBroadcastBands() {
    const container = $("broadcastBands");
    const bands = state.broadcast.chip === "bk1080" ? ["fm"] : BROADCAST_BAND_NAMES;
    clearNode(container);
    for (const band of bands) {
      const selected = state.broadcast.band === band;
      const button = make("button", `segmented-item${selected ? " active" : ""}`, band.toUpperCase());
      button.type = "button";
      button.dataset.broadcastBand = band;
      button.setAttribute("aria-pressed", String(selected));
      button.addEventListener("click", () => {
        if (band === state.broadcast.band) return;
        state.broadcast.band = band;
        state.broadcast.page = 1;
        $("broadcastTableScroll").scrollTop = 0;
        setFormError("broadcastStationError", "");
        renderBroadcast();
        container.querySelector(`[data-broadcast-band="${band}"]`)?.focus();
      });
      container.append(button);
    }
  }

  function broadcastHeaderEditable(key, bank) {
    if (!bank) return false;
    if (key === "mode" || key === "channelIndex" || key === "fmStep") return true;
    return state.broadcast.chip !== "bk1080" && (key === "agc" || bank.band !== "fm");
  }

  function renderBroadcastHeader(bank) {
    setFormError("broadcastHeaderError", "");
    if (!bank) {
      setBroadcastSettings(false);
      return;
    }
    $("radioHeaderChannelIndex").max = String(Math.max(0, bank.presetCount - 1));
    for (const [key, id] of Object.entries(BROADCAST_HEADER_FIELDS)) {
      const node = $(id);
      const value = String(bank.header?.[key] ?? 0);
      node.querySelector("option[data-original]")?.remove();
      if (node.tagName === "SELECT" && ![...node.options].some((option) => option.value === value)) {
        const option = make("option", "", `原值 ${value}`);
        option.dataset.original = "true";
        option.value = value;
        node.append(option);
      }
      node.value = value;
      if (node.type === "number" && !node.validity.valid) {
        node.value = "";
        node.placeholder = `原值 ${value}`;
      } else {
        node.removeAttribute("placeholder");
      }
    }
  }

  function broadcastStationValues(station) {
    return {
      frequencyMHz: station.empty ? "" : fmtMHz(station.frequencyHz),
      demodulation: station.empty ? "" : String(station.demodulation),
      bfoHz: station.empty ? "" : String(station.bfoHz),
    };
  }

  function broadcastDraftKey(band, index) {
    return `${band}:${index}`;
  }

  function updateBroadcastDraft(row, bank, station, base, key, value) {
    const id = broadcastDraftKey(bank.band, station.index);
    const draft = state.broadcast.drafts.get(id) || { band: bank.band, index: station.index, fields: {} };
    if (value === base[key]) delete draft.fields[key];
    else draft.fields[key] = value;
    const changed = Object.keys(draft.fields).length > 0;
    if (changed) state.broadcast.drafts.set(id, draft);
    else state.broadcast.drafts.delete(id);
    state.broadcast.notice = "";
    const frequency = draft.fields.frequencyMHz ?? base.frequencyMHz;
    row.classList.toggle("channel-row-draft", changed);
    row.querySelector(".broadcast-row-status").textContent = broadcastRowStatus(station, changed);
    row.querySelector(".broadcast-clear").dataset.hasFrequency = String(Boolean(frequency));
    setFormError("broadcastStationError", "");
    syncAvailability();
  }

  function broadcastRowStatus(station, changed) {
    if (changed) return "待保存";
    if (station.empty) return "空";
    return station.inCpsRange ? "有记录" : "超出频段";
  }

  function addBroadcastCell(row, bank, station, base, field) {
    const cell = make("td", "channel-cell");
    const draft = state.broadcast.drafts.get(broadcastDraftKey(bank.band, station.index));
    const control = makeGridControl(field, draft?.fields[field.key] ?? base[field.key]);
    if (field.key === "bfoHz") control.inputMode = "numeric";
    control.dataset.broadcastField = field.key;
    control.setAttribute("aria-label", `台位 ${station.index} ${field.label}`);
    control.addEventListener(field.choices ? "change" : "input", () => {
      updateBroadcastDraft(row, bank, station, base, field.key, control.value);
    });
    cell.append(control);
    row.append(cell);
  }

  function renderBroadcastTable() {
    const radio = state.broadcast;
    const bank = currentBroadcastBank();
    const body = $("broadcastTableBody");
    clearNode(body);
    const all = $("broadcastScope").value === "all";
    const visible = (bank?.stations || []).filter((station) => all || station.isVfo || !station.empty
      || radio.drafts.has(broadcastDraftKey(bank.band, station.index)));
    const size = Number($("broadcastPageSize").value);
    radio.pages = Math.max(1, Math.ceil(visible.length / size));
    radio.page = Math.min(Math.max(1, radio.page), radio.pages);
    const first = (radio.page - 1) * size;
    const page = visible.slice(first, first + size);
    const range = page.length ? ` · ${first + 1}–${first + page.length} / ${visible.length} 行` : "";
    setText("broadcastPageStatus", `第 ${radio.page} / ${radio.pages} 页${range}`);
    if (!page.length) {
      const cell = body.insertRow().insertCell();
      cell.colSpan = 6;
      cell.append(make("div", "empty-state", bank ? "没有符合条件的台位。" : "读取广播后台位显示在这里。"));
    }
    const rows = document.createDocumentFragment();
    for (const station of page) {
      const id = broadcastDraftKey(bank.band, station.index);
      const draft = radio.drafts.get(id);
      const row = make("tr", draft ? "channel-row-draft" : "");
      row.classList.toggle("row-warning", !station.empty && !station.inCpsRange);
      const base = broadcastStationValues(station);
      const number = station.isVfo ? "0 · 当前" : String(station.index);
      row.append(make("td", "channel-number", number));
      addBroadcastCell(row, bank, station, base, { key: "frequencyMHz", label: "频率", decimal: true });
      if (bank.band === "fm") {
        row.append(make("td", "", "FM"), make("td", "muted", "—"));
      } else {
        addBroadcastCell(row, bank, station, base, { key: "demodulation", label: "解调", choices: BROADCAST_MODES });
        addBroadcastCell(row, bank, station, base, { key: "bfoHz", label: "BFO" });
      }
      row.append(make("td", "broadcast-row-status", broadcastRowStatus(station, Boolean(draft))));
      const action = make("td", "broadcast-row-actions");
      const clear = make("button", "row-btn broadcast-clear", "清空");
      clear.type = "button";
      clear.dataset.hasFrequency = String(Boolean(draft?.fields.frequencyMHz ?? base.frequencyMHz));
      clear.setAttribute("aria-label", `清空台位 ${station.index}`);
      clear.addEventListener("click", () => {
        radio.drafts.delete(id);
        if (base.frequencyMHz) radio.drafts.set(id, { band: bank.band, index: station.index, fields: { frequencyMHz: "" } });
        radio.notice = "";
        setFormError("broadcastStationError", "");
        renderBroadcastTable();
      });
      action.append(clear);
      row.append(action);
      rows.append(row);
    }
    body.append(rows);
    syncAvailability();
  }

  function changeBroadcastPage(page) {
    state.broadcast.page = page;
    $("broadcastTableScroll").scrollTop = 0;
    renderBroadcastTable();
  }

  function renderBroadcast() {
    renderBroadcastBands();
    const bank = currentBroadcastBank();
    const saved = bank?.stations?.filter((station) => !station.isVfo && !station.empty).length ?? 0;
    setText("broadcastStatus", bank ? `${fmtInt(bank.count)} 个台位 · 已存 ${fmtInt(saved)}` : "尚未读取");
    renderBroadcastHeader(bank);
    renderBroadcastTable();
  }

  async function discardBroadcastBefore(title) {
    return !state.broadcast.drafts.size || await askConfirm({
      title, body: "此操作会撤销尚未保存的广播台位草稿。", okLabel: "撤销并继续",
    });
  }

  async function readBroadcast({ silent = false, afterWrite = false, keepDrafts = false } = {}) {
    if (!afterWrite && !await discardBroadcastBefore("重新读取广播")) return false;
    const radio = state.broadcast;
    const result = await runExclusive("读取广播存台", () => call("readRadioBanks", { chip: radio.chip }));
    if (state.broadcast !== radio) return false;
    if (!result.ok && !afterWrite) return false;
    radio.banks = result.ok ? result.value?.banks || [] : [];
    radio.sha256 = result.ok ? String(result.value?.sha256 || "") : "";
    radio.notice = "";
    if (!keepDrafts) radio.drafts.clear();
    if (!afterWrite) radio.page = 1;
    if (!currentBroadcastBank()) radio.band = "fm";
    setFormError("broadcastStationError", "");
    renderBroadcast();
    if (result.ok && !silent) addLog("success", `已读取 ${fmtInt(radio.banks.length)} 个广播频段。`);
    return result.ok;
  }

  async function saveBroadcastHeader(event) {
    event.preventDefault();
    const bank = currentBroadcastBank();
    const radio = state.broadcast;
    if (!bank || !radio.sha256 || !writable() || deviceBusy()) return;
    const edit = {};
    for (const [key, id] of Object.entries(BROADCAST_HEADER_FIELDS)) {
      const value = $(id).value;
      if (broadcastHeaderEditable(key, bank) && value !== "" && Number(value) !== (bank.header?.[key] ?? 0)) edit[key] = Number(value);
    }
    if (!Object.keys(edit).length) {
      setFormError("broadcastHeaderError", "广播设置没有改动。");
      return;
    }
    setFormError("broadcastHeaderError", "");
    const preview = await runExclusive("检查广播设置", () => call("previewRadioHeader", {
      chip: radio.chip, band: bank.band, sha256: radio.sha256, edit,
    }));
    if (!preview.ok) {
      setFormError("broadcastHeaderError", errorMessage(preview.error));
      return;
    }
    const result = await runTransaction(preview.value, { title: `${bank.label} 广播设置` });
    if (!result.ok || state.broadcast !== radio) return;
    if (await readBroadcast({ silent: true, afterWrite: true, keepDrafts: true })) {
      radio.notice = "广播设置已保存";
      addLog("success", `${bank.label} 广播设置已保存并回读。`);
      syncAvailability();
    }
  }

  function encodeBroadcastDraft(draft, bank, station) {
    const { fields } = draft;
    const edit = { index: draft.index };
    if ("frequencyMHz" in fields) {
      const text = fields.frequencyMHz.trim();
      const hz = !text || /^0(?:\.0{1,5})?$/.test(text) ? 0 : channelFrequencyHz(text);
      if (hz && (hz < bank.minHz || hz > bank.maxHz)) {
        throw new Error(`频率须在 ${fmtMHz(bank.minHz)}–${fmtMHz(bank.maxHz)} MHz 内。`);
      }
      edit.frequencyHz = hz;
    }
    if (edit.frequencyHz === 0) return edit;
    if (station.empty && !edit.frequencyHz) throw new Error("请先填写该台位的频率。");
    if (bank.band !== "fm") {
      if ("demodulation" in fields || station.empty) {
        const demod = fields.demodulation || (station.empty ? "1" : "");
        if (!["1", "2", "3"].includes(demod)) throw new Error("请选择 AM、LSB 或 USB 解调。");
        edit.demodulation = Number(demod);
      }
      if ("bfoHz" in fields || station.empty) {
        const text = (fields.bfoHz ?? "").trim();
        const value = Number(text);
        if ((text && !/^-?\d+$/.test(text)) || value < -16380 || value > 16380 || value % 10) {
          throw new Error("BFO 须为 −16380 至 16380 Hz 内的 10 Hz 整倍数。");
        }
        edit.bfoHz = value;
      }
    }
    return edit;
  }

  async function writeBroadcastStations() {
    const radio = state.broadcast;
    if (!radio.drafts.size || !radio.sha256 || !writable() || deviceBusy()) return;
    const changes = [];
    for (const draft of radio.drafts.values()) {
      const bank = radio.banks.find((item) => item.band === draft.band);
      const station = bank?.stations?.find((item) => item.index === draft.index);
      if (!station) {
        setFormError("broadcastStationError", "台位已变化，请重新读取广播。");
        return;
      }
      try {
        changes.push({ band: draft.band, edit: encodeBroadcastDraft(draft, bank, station) });
      } catch (error) {
        setFormError("broadcastStationError", `${bank.label} 台位 ${draft.index}：${errorMessage(error)}`);
        return;
      }
    }
    setFormError("broadcastStationError", "");
    const preview = await runExclusive("检查广播台位", () => call("previewRadioStations", {
      chip: radio.chip, sha256: radio.sha256, changes,
    }));
    if (!preview.ok) {
      setFormError("broadcastStationError", errorMessage(preview.error));
      return;
    }
    const result = await runTransaction(preview.value, {
      title: "保存广播台位", detail: `本次保存 ${fmtInt(changes.length)} 个台位。`,
    });
    if (!result.ok || state.broadcast !== radio) return;
    if (await readBroadcast({ silent: true, afterWrite: true })) {
      radio.notice = `已保存 ${fmtInt(changes.length)} 个台位`;
      addLog("success", `${radio.notice}并回读。`);
      syncAvailability();
    }
  }

  function bandGroupLabel(group) {
    return group.name ? `${group.index + 1}. ${group.name}` : `方案 ${group.index + 1}`;
  }

  function bandSelectionValue(plan) {
    return plan.customEnabled ? String(plan.selectedGroup) : "factory";
  }

  function bandSelectionChanged() {
    const plan = state.bands.plan;
    if (!plan) return false;
    const value = $("bandsSelectedGroup").value;
    if (!value) return false;
    if (value !== bandSelectionValue(plan)) return true;
    return value === "factory" ? plan.modeRaw > 1 : plan.requestedGroup !== plan.selectedGroup;
  }

  function bandRows() {
    const { plan, scope, group } = state.bands;
    if (!plan) return [];
    if (scope === "active") return plan.active || [];
    if (scope === "group") return plan.groups?.[group]?.definition?.bands || [];
    return plan.global?.bands || [];
  }

  function renderBandPlanList() {
    const plan = state.bands.plan;
    const items = [
      { scope: "active", label: "当前使用" },
      { scope: "global", label: "全局方案" },
      ...(plan?.groups || []).map((group) => ({
        scope: "group",
        index: group.index,
        label: bandGroupLabel(group),
        note: group.selectable ? "" : group.enabled ? "不可用" : "未启用",
      })),
    ];
    const list = $("bandPlanList");
    clearNode(list);
    for (const { scope, index, label, note } of items) {
      const button = make("button", "band-plan-item");
      button.type = "button";
      button.dataset.scope = scope;
      if (index !== undefined) button.dataset.group = String(index);
      const name = make("span", "band-plan-name", label);
      name.title = label;
      button.append(name);
      if (note) button.append(make("span", "band-plan-note", note));
      button.addEventListener("click", () => {
        if (scope === state.bands.scope && (scope !== "group" || index === state.bands.group)) return;
        state.bands.scope = scope;
        state.bands.group = index ?? 0;
        state.bands.band = null;
        renderBandView();
        syncAvailability();
      });
      list.append(button);
    }
  }

  function bandFrequencyCell(start, end, enabled) {
    const cell = make("td", enabled ? "band-range" : "band-range band-range-off");
    cell.append(make("span", "band-boundary", `${fmtMHz(start)} – ${fmtMHz(end)}`));
    if (!enabled) cell.append(make("span", "band-range-state", "关闭"));
    return cell;
  }

  function renderBandTable() {
    const body = $("bandTableBody");
    const bands = bandRows();
    const editable = bands.length > 0 && state.bands.scope !== "active";
    setHidden("bandActionHead", !editable);
    clearNode(body);
    if (!bands.length) {
      const cell = make("td");
      cell.colSpan = 3;
      cell.append(make("div", "empty-state", state.bands.plan ? "此方案没有可显示的频段。" : "读取计划后显示频段范围。"));
      const row = make("tr");
      row.append(cell);
      body.append(row);
      return;
    }
    for (const band of bands) {
      const row = make("tr");
      const name = make("th", "band-name", `频段 ${band.index + 1}`);
      name.scope = "row";
      row.append(name, bandFrequencyCell(band.rxStartHz, band.rxEndHz, band.rxEnabled), bandFrequencyCell(band.txStartHz, band.txEndHz, band.txEnabled));
      if (editable) {
        const action = make("td", "band-edit-col");
        const button = make("button", "row-btn", "编辑");
        button.type = "button";
        button.dataset.bandEdit = String(band.index);
        button.setAttribute("aria-label", `编辑 ${name.textContent}`);
        button.setAttribute("aria-controls", "bandRowForm");
        button.addEventListener("click", () => {
          if (state.bands.band !== band.index) {
            state.bands.band = band.index;
            renderBandRowEditor();
          }
          $("bandRowForm").scrollIntoView({ block: "nearest" });
          $("bandRxStart").focus({ preventScroll: true });
        });
        action.append(button);
        row.append(action);
      }
      body.append(row);
    }
  }

  function renderBandRowEditor() {
    const index = state.bands.band;
    const band = state.bands.scope === "active" ? null : bandRows().find((row) => row.index === index);
    document.querySelectorAll("[data-band-edit]").forEach((button) => {
      const selected = Boolean(band) && Number(button.dataset.bandEdit) === index;
      button.closest("tr").classList.toggle("band-row-selected", selected);
      button.setAttribute("aria-expanded", String(selected));
    });
    setFormError("bandRowError", "");
    setHidden("bandRowForm", !band);
    if (!band) return;
    setText("bandRowTitle", `编辑频段 ${band.index + 1}`);
    $("bandRxEnabled").checked = band.rxEnabled;
    $("bandTxEnabled").checked = band.txEnabled;
    for (const [id, hz] of [
      ["bandRxStart", band.rxStartHz], ["bandRxEnd", band.rxEndHz],
      ["bandTxStart", band.txStartHz], ["bandTxEnd", band.txEndHz],
    ]) {
      $(id).value = fmtMHz(hz);
    }
  }

  function renderBandView() {
    const { plan, scope, group: index } = state.bands;
    const active = scope === "active";
    const group = scope === "group" ? plan?.groups?.[index] : null;
    const currentGroup = plan?.groups?.[plan.selectedGroup - 1];
    const source = plan?.customEnabled ? (currentGroup ? bandGroupLabel(currentGroup) : "全局方案") : "原厂方案";
    setText("bandTableTitle", group ? bandGroupLabel(group) : active ? "当前使用" : "全局方案");
    setText("bandActiveName", plan && active ? source : "");
    setHidden("bandSelectionForm", !plan || !active);
    setHidden("bandsWarnings", !active || !plan?.warnings?.length);
    setHidden("bandGroupForm", !group);
    $("bandGroupName").value = group?.name || "";
    $("bandGroupEnabled").checked = Boolean(group?.enabled);
    setFormError("bandGroupError", "");
    document.querySelectorAll("#bandPlanList button").forEach((button) => {
      const selected = button.dataset.scope === scope && (!group || Number(button.dataset.group) === index);
      if (selected) button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
    });
    renderBandTable();
    renderBandRowEditor();
  }

  function renderBands() {
    const plan = state.bands.plan;
    renderBandPlanList();
    const select = $("bandsSelectedGroup");
    clearNode(select);
    setFormError("bandSelectionError", "");
    const warnings = $("bandsWarnings");
    clearNode(warnings);
    if (plan) {
      for (const [value, label] of [["factory", "原厂方案"], ["0", "全局方案"]]) {
        const option = make("option", "", label);
        option.value = value;
        select.append(option);
      }
      for (const group of plan.groups || []) {
        const option = make("option", "", bandGroupLabel(group));
        option.value = String(group.index + 1);
        option.disabled = !group.selectable;
        select.append(option);
      }
      select.value = bandSelectionValue(plan);
      if (plan.warnings?.length) {
        const list = make("ul", "warning-list");
        plan.warnings.forEach((text) => list.append(make("li", "", text)));
        warnings.append(list);
      }
    }
    renderBandView();
  }

  async function readBandsData({ afterWrite = false } = {}) {
    const result = await runExclusive("读取频率计划", () => call("readBands", {}));
    if (!result.ok && !afterWrite) return false;
    state.bands.plan = result.ok ? result.value?.plan || null : null;
    state.bands.band = null;
    if (state.bands.scope === "group" && !state.bands.plan?.groups?.[state.bands.group]) {
      state.bands.scope = "active";
      state.bands.group = 0;
    }
    renderBands();
    syncAvailability();
    return Boolean(state.bands.plan);
  }

  function frequencyInputToHz(id, label) {
    const mhz = Number.parseFloat($(id)?.value || "");
    if (!Number.isFinite(mhz) || mhz <= 0) throw new Error(`${label}无效。`);
    return Math.round(mhz * 100000) * 10;
  }

  async function saveBandRow(event) {
    event.preventDefault();
    const { plan, scope, group, band } = state.bands;
    if (!plan || scope === "active" || band === null || !writable() || deviceBusy()) return;
    let edit;
    try {
      edit = {
        rxEnabled: $("bandRxEnabled").checked,
        txEnabled: $("bandTxEnabled").checked,
        rxStartHz: frequencyInputToHz("bandRxStart", "接收起点"),
        rxEndHz: frequencyInputToHz("bandRxEnd", "接收终点"),
        txStartHz: frequencyInputToHz("bandTxStart", "发射起点"),
        txEndHz: frequencyInputToHz("bandTxEnd", "发射终点"),
      };
    } catch (error) {
      setFormError("bandRowError", errorMessage(error));
      return;
    }
    if (edit.rxStartHz >= edit.rxEndHz) {
      setFormError("bandRowError", "接收起点必须小于接收终点。");
      return;
    }
    if (edit.txStartHz >= edit.txEndHz) {
      setFormError("bandRowError", "发射起点必须小于发射终点。");
      return;
    }
    setFormError("bandRowError", "");
    const preview = await runExclusive("预检频段定义", () => call("previewBandRow", { scope, group, band, edit }));
    if (!preview.ok) {
      setFormError("bandRowError", errorMessage(preview.error));
      return;
    }
    const result = await runTransaction(preview.value, { title: `频段 ${band + 1} 定义` });
    if (!result.ok) return;
    if (await readBandsData({ afterWrite: true })) toast("success", "频段已保存", "已重新读取最新计划。");
  }

  async function saveBandGroup(event) {
    event.preventDefault();
    if (!state.bands.plan || state.bands.scope !== "group" || !writable() || deviceBusy()) return;
    const edit = {
      index: state.bands.group,
      name: String($("bandGroupName").value || ""),
      enabled: $("bandGroupEnabled").checked,
    };
    setFormError("bandGroupError", "");
    const preview = await runExclusive("预检频段组", () => call("previewBandGroup", { edit }));
    if (!preview.ok) {
      setFormError("bandGroupError", errorMessage(preview.error));
      return;
    }
    const result = await runTransaction(preview.value, { title: `频段组 ${edit.index + 1}` });
    if (!result.ok) return;
    if (await readBandsData({ afterWrite: true })) toast("success", "方案设置已保存", "已重新读取最新计划。");
  }

  async function saveBandSelection(event) {
    event.preventDefault();
    if (state.bands.scope !== "active" || !writable() || deviceBusy() || !bandSelectionChanged()) return;
    const selected = $("bandsSelectedGroup").value;
    const change = { customEnabled: selected !== "factory" };
    if (change.customEnabled) change.selectedGroup = Number(selected);
    setFormError("bandSelectionError", "");
    const preview = await runExclusive("预检频段选择", () => call("previewBandSelection", change));
    if (!preview.ok) {
      setFormError("bandSelectionError", errorMessage(preview.error));
      return;
    }
    const result = await runTransaction(preview.value, { title: "切换使用的频率方案" });
    if (!result.ok) return;
    if (await readBandsData({ afterWrite: true })) toast("success", "频率方案已切换", "已重新读取当前使用的方案。");
  }

  function askConfirm({ title, body, okLabel = "确认执行" }) {
    return new Promise((resolve) => {
      if (state.confirmDialog) {
        state.confirmDialog.resolve(false);
        state.confirmDialog = null;
      }
      state.confirmDialog = { resolve };
      setText("confirmTitle", title || "确认操作");
      setText("confirmBody", body || "");
      setText("confirmOk", okLabel);
      $("confirmOk").disabled = false;
      setHidden("confirmModal", false);
      if (state.firmwareWizard) $("firmwareWizard").inert = true;
      window.setTimeout(() => $("confirmOk").focus(), 20);
    });
  }

  function settleConfirm(value) {
    const dialog = state.confirmDialog;
    if (!dialog) return;
    state.confirmDialog = null;
    setHidden("confirmModal", true);
    $("firmwareWizard").inert = false;
    dialog.resolve(Boolean(value));
  }

  function syncAvailability() {
    const busy = deviceBusy();
    const isConnected = connected();
    const canRead = readable();
    const canWrite = writable();
    const offline = Boolean(isConnected && state.status?.offline);
    const status = state.status || {};
    const authenticationSupported = isConnected && !offline && Boolean(status.authenticationSupported);
    const authenticated = Boolean(status.authenticated);
    const writeVersionSupported = Boolean(status.writeVersionSupported);
    const startupLocked = Number(status.startLockFlag || 0) !== 0;
    const canChangeStartup = isConnected && !offline && canWrite && authenticated && !startupLocked && writeVersionSupported;
    const canChangeProgramming = isConnected && !offline && authenticationSupported && writeVersionSupported;
    const programmingDisable = Boolean($("programmingPasswordDisable")?.checked);
    const region = state.region;
    const hasRegionDraft = Boolean(region?.draft && region.parseValid);
    const appPort = String($("portSelect")?.value || "");
    const portBusy = state.portBusy;
    const serialAvailable = portableHost?.serialAvailable ?? true;
    const bluetoothAvailable = portableHost?.bluetoothAvailable ?? true;
    const setDisabled = (id, disabled) => {
      const node = $(id);
      if (node) node.disabled = Boolean(disabled);
    };
    setHidden("connectionBar", state.currentTab === "firmware");
    setHidden("appPortField", offline || !serialAvailable);
    setHidden("refreshPortsBtn", offline || !serialAvailable);
    setHidden("chooseWebPortBtn", isConnected || !portableHost?.chooseSerial);
    setDisabled("chooseWebPortBtn", busy || portBusy);
    setHidden("connectionProject", !offline);
    setHidden("connectBtn", isConnected || !serialAvailable);
    setHidden("openBluetoothBtn", isConnected || !bluetoothAvailable);
    setHidden("disconnectBtn", !isConnected);
    setHidden("deviceTools", !isConnected);
    setHidden("rebootRadioBtn", offline || !status.rebootSupported);
    setDisabled("refreshPortsBtn", busy || portBusy);
    setDisabled("connectBtn", busy || portBusy || isConnected || !appPort);
    setDisabled("rebootRadioBtn", busy || !isConnected || offline || !status.rebootSupported);
    setDisabled("disconnectBtn", busy || !isConnected);
    setDisabled("openBluetoothBtn", busy || isConnected);
    setDisabled("bluetoothScanBtn", busy || isConnected);
    setDisabled("bluetoothDevices", busy);
    setDisabled("bluetoothShowOther", busy);
    setDisabled("bluetoothConnectBtn", busy || isConnected || !$("bluetoothDevices").value);
    setHidden("readDeviceInfoBtn", offline);
    setDisabled("readDeviceInfoBtn", busy || !canRead || offline);
    setDisabled("readCalibrationBtn", busy || !canRead || offline);
    setDisabled("saveCalibrationBtn", busy || !canRead || offline);
    setDisabled("calibrationBand", busy || !state.calibration);
    setDisabled("calibrationField", busy || !$("calibrationBand").value);
    const { entry: calibrationEntry } = calibrationSelection();
    const calibrationValue = $("calibrationValue");
    setDisabled("calibrationValue", busy || !canWrite || !state.calibration?.editable || !calibrationEntry?.valid);
    setDisabled("previewCalibrationBtn", calibrationValue.disabled || !calibrationValue.validity.valid || calibrationValue.valueAsNumber === calibrationEntry?.value);
    setDisabled("hiddenAuthApplyBtn", busy || !canWrite);

    setDisabled("portSelect", busy || portBusy || isConnected);
    setDisabled("readChannelsBtn", busy || !canRead);
    setDisabled("channelScope", busy || !state.channelsLoaded);
    setDisabled("channelPageSize", busy || !state.channelsLoaded);
    setDisabled("previousChannelPageBtn", busy || state.channelPage <= 1);
    setDisabled("nextChannelPageBtn", busy || state.channelPage >= state.channelPageCount);
    const selection = state.selectedChannels;
    const drafts = state.channelDrafts.size;
    setText("channelDraftCount", drafts ? `待写入 ${fmtInt(drafts)} 槽` : "");
    setDisabled("writeChannelGridBtn", busy || !canWrite || !state.channelToken || !drafts);
    setDisabled("discardChannelDraftsBtn", busy || !drafts);
    setText("channelSelectionCount", `已选 ${fmtInt(selection.size)} 条`);
    setDisabled("copyChannelsBtn", busy || !canWrite || !selection.size);
    setDisabled("clearChannelSelectionBtn", busy || !selection.size);
    const pageChosen = state.channelPageNumbers.filter((number) => selection.has(number)).length;
    const selectPage = $("selectChannelPage");
    selectPage.checked = pageChosen > 0 && pageChosen === state.channelPageNumbers.length;
    selectPage.indeterminate = pageChosen > 0 && !selectPage.checked;
    selectPage.disabled = busy || !canWrite || !state.channelPageNumbers.length;
    document.querySelectorAll("input[data-channel-select]").forEach((input) => {
      input.checked = selection.has(Number(input.dataset.channelSelect));
      input.disabled = busy || !canWrite || input.dataset.hasRecord !== "true";
    });
    const copyRange = channelCopyRange();
    setText("channelCopyRange", copyRange
      ? `${channelLabel(copyRange.first)}–${channelLabel(copyRange.last)} · ${fmtInt(state.channelClipboard.length)} 条`
      : `已复制 ${fmtInt(state.channelClipboard.length)} 条，目标范围为 CH001–CH999`);
    setDisabled("channelCopyFirst", busy || !canWrite);
    setDisabled("pasteChannelsBtn", busy || !canWrite || !copyRange);
    setDisabled("importChannelCsvBtn", busy || !canWrite || Boolean(drafts));
    setDisabled("exportChannelCsvBtn", busy || !canRead || Boolean(drafts));
    document.querySelectorAll("[data-channel-field]").forEach((control) => {
      control.disabled = busy || !canWrite || !state.channelToken;
    });
    document.querySelectorAll(".channel-clear").forEach((button) => {
      button.disabled = busy || !canWrite || button.dataset.hasRecord !== "true";
    });
    document.querySelectorAll(".channel-drag-handle").forEach((handle) => {
      handle.draggable = !busy && canWrite;
    });
    setDisabled("readRegionBtn", busy || !canRead || !region?.info);
    setDisabled("resetRegionBtn", busy || !region?.original);
    setDisabled("previewRegionBtn", busy || !canWrite || !hasRegionDraft);
    const editor = $("regionHex");
    if (editor) {
      editor.disabled = !region?.original;
      editor.readOnly = busy || !canWrite;
    }
    setDisabled("mobileRegion", busy);
    setDisabled("saveBackupBtn", busy || !canRead);
    setDisabled("chooseBackupBtn", busy);
    setDisabled("restoreBackupBtn", busy || !isConnected || !canWrite || !state.backup);
    const resourceRepairSupported = isConnected && !offline && writeVersionSupported;
    const hasRepairSelection = Boolean(document.querySelector("[data-repair-resource]:checked"));
    setDisabled("repairResourcesBtn", busy || !canWrite || !resourceRepairSupported || !hasRepairSelection);
    setDisabled("restoreRepairBackupBtn", busy || !canWrite || !resourceRepairSupported);
    document.querySelectorAll("[data-repair-resource]").forEach((input) => { input.disabled = busy; });
    setText("resourceRepairHelp", resourceRepairSupported
      ? "选择要修复的项目。有差异时备份对应扇区，确认后写入并读回。"
      : "连接原厂 8.01.xx 或 8.02.xx 电台后，可核对并恢复所选资源。");
    if (offline && $("backupFullWindow")) $("backupFullWindow").checked = false;
    const fullBackup = Boolean($("backupFullWindow")?.checked);
    setDisabled("backupFullWindow", busy || offline);
    setDisabled("backupChannels", busy || fullBackup);
    setDisabled("backupResources", busy || fullBackup);
    setDisabled("chooseFirmwareBtn", busy);
    setDisabled("openFirmwareWizardBtn", busy || portBusy || !serialAvailable);
    const wizard = state.firmwareWizard;
    if (wizard) {
      const step = wizard.step;
      const selectedPort = $("firmwarePort").value;
      const occupied = occupiedFirmwarePort(selectedPort);
      const showConnection = step === "port" && isConnected && !offline && status.transport !== "bluetooth" && (!selectedPort || occupied);
      setHidden("firmwareConnectionNotice", !showConnection);
      setText("firmwareConnectionText", occupied ? "该串口正用于写频，请先断开连接。" : `自动检测会跳过正在写频的 ${status.port || "串口"}。`);
      setDisabled("firmwareDisconnectBtn", busy || portBusy);
      setDisabled("firmwarePort", busy || portBusy);
      setDisabled("refreshFirmwarePortsBtn", busy || portBusy);
      setHidden("chooseWebFirmwarePortBtn", !portableHost?.chooseSerial);
      setDisabled("chooseWebFirmwarePortBtn", busy || portBusy);
      setDisabled("firmwareTarget", busy);
      setDisabled("firmwareNextBtn", busy || portBusy || (step === "port" ? occupied : !$("firmwareTarget").value));
      setDisabled("firmwareReviewChooseBtn", busy);
      setDisabled("firmwareBackBtn", busy);
      setDisabled("firmwareWizardClose", step === "write");
      setDisabled("firmwareCancelBtn", step === "write" && wizard.controller?.signal.aborted);
      const activeTarget = step === "review" && occupiedFirmwarePort(wizard.target.port);
      setDisabled("flashFirmwareBtn", busy || step !== "review" || !firmwareIsReady() || activeTarget);
      setText("firmwareSessionNote", offline ? "开始升级会关闭当前离线工程。" : "开始升级会断开当前写频连接。");
      setHidden("firmwareSessionNote", !isConnected);
    }
    setDisabled("chooseResourceBtn", busy);
    setDisabled("backupResourceBtn", busy || !isConnected || !state.resource);
    setDisabled("writeResourceBtn", busy || !isConnected || !canWrite || !state.resource || !state.resourceBackup);
    setDisabled("exportResourceSize", busy || !canRead);
    setDisabled("exportResourceBtn", busy || !canRead);
    setDisabled("readPictureBtn", busy || !canRead);
    setDisabled("choosePictureBtn", busy);
    setDisabled("writePictureBtn", busy || !isConnected || !canWrite || !state.picturePending);
    setDisabled("openDatBtn", busy);
    setDisabled("newDatBtn", busy);
    setDisabled("exportDatBtn", busy || !canRead);
    setDisabled("refreshProjectBtn", busy);
    setDisabled("readVfoBtn", busy || !canRead);
    document.querySelectorAll('#vfoTableBody button').forEach((button) => { button.disabled = busy || !canWrite; });
    setDisabled("settingsGroup", busy || !state.settings.loaded);
    setDisabled("readSettingsBtn", busy || !canRead);
    setDisabled("readHiddenSettingsBtn", busy || !canRead);
    const hiddenSettings = state.settings.group === "advanced";
    const lockedHidden = !status.hiddenUnlocked;
    const canUnlockHidden = canWrite && status.hiddenUnlockSupported && lockedHidden;
    setText("hiddenSettingsState", !isConnected ? "电台已断开" : !canWrite ? "当前连接只读"
      : status.hiddenUnlocked ? "已认证 · 可修改" : status.hiddenUnlockSupported ? "修改前需认证" : "当前版本只读");
    setHidden("unlockHiddenSettingsBtn", !hiddenSettings || !canUnlockHidden);
    setHidden("unlockHiddenBandsBtn", !state.bands.plan || !canUnlockHidden);
    setDisabled("unlockHiddenSettingsBtn", busy);
    setDisabled("unlockHiddenBandsBtn", busy);
    setDisabled("saveSettingsBtn", busy || !canWrite || !state.settings.loaded || (hiddenSettings && lockedHidden));
    document.querySelectorAll('[data-setting-id][data-writable="true"]').forEach((control) => {
      control.disabled = busy || !canWrite || (hiddenSettings && lockedHidden);
    });
    setDisabled("readScanBtn", busy || !canRead);
    setDisabled("scanListSelect", busy || !state.scanListsLoaded);
    setDisabled("saveScanBtn", busy || !canWrite || !state.scanListsLoaded);
    setDisabled("contactKind", busy || !canRead);
    setDisabled("readContactsBtn", busy || !canRead);
    setDisabled("contactSelect", busy || !state.contacts.loaded);
    setDisabled("saveContactBtn", busy || !canWrite || !state.contacts.loaded);
    setDisabled("readMessagesBtn", busy || !canRead);
    setDisabled("messageSelect", busy || !state.messagesLoaded);
    setDisabled("saveMessageBtn", busy || !canWrite || !state.messagesLoaded);
    const broadcast = state.broadcast;
    const bank = currentBroadcastBank();
    const broadcastEditable = !busy && canWrite && Boolean(bank && broadcast.sha256);
    setDisabled("broadcastChip", busy || !canRead);
    setDisabled("readBroadcastBtn", busy || !canRead);
    setDisabled("broadcastSettingsBtn", busy || !bank);
    setDisabled("saveBroadcastHeaderBtn", !broadcastEditable);
    setDisabled("writeBroadcastBtn", !broadcastEditable || !broadcast.drafts.size);
    setDisabled("discardBroadcastDraftsBtn", busy || !broadcast.drafts.size);
    setDisabled("broadcastScope", busy || !bank);
    setDisabled("broadcastPageSize", busy || !bank);
    setDisabled("previousBroadcastPageBtn", busy || broadcast.page <= 1);
    setDisabled("nextBroadcastPageBtn", busy || broadcast.page >= broadcast.pages);
    setText("broadcastDraftCount", broadcast.drafts.size ? `待保存 ${fmtInt(broadcast.drafts.size)} 个台位` : broadcast.notice);
    for (const [key, id] of Object.entries(BROADCAST_HEADER_FIELDS)) {
      setDisabled(id, !broadcastEditable || !broadcastHeaderEditable(key, bank));
    }
    document.querySelectorAll("[data-broadcast-band]").forEach((button) => { button.disabled = busy; });
    document.querySelectorAll("[data-broadcast-field]").forEach((control) => { control.disabled = !broadcastEditable; });
    document.querySelectorAll(".broadcast-clear").forEach((button) => {
      button.disabled = !broadcastEditable || button.dataset.hasFrequency !== "true";
    });
    setDisabled("readBandsBtn", busy || !canRead);
    const plan = state.bands.plan;
    const bandGroup = state.bands.scope === "group" ? plan?.groups?.[state.bands.group] : null;
    const bandLocked = busy || !canWrite || !plan || lockedHidden;
    setText("saveBandSelectionBtn", offline ? "应用到工程" : "应用到电台");
    setDisabled("saveBandSelectionBtn", bandLocked || !bandSelectionChanged());
    setDisabled("cancelBandRowBtn", busy);
    document.querySelectorAll("#bandPlanList button").forEach((button) => {
      button.disabled = busy || (!plan && button.dataset.scope !== "active");
    });
    document.querySelectorAll("[data-band-edit], #bandRowForm input, #saveBandRowBtn, #bandGroupForm input, #bandsSelectedGroup").forEach((control) => {
      control.disabled = bandLocked;
    });
    const groupChanged = bandGroup && (bandGroup.name !== $("bandGroupName").value || bandGroup.enabled !== $("bandGroupEnabled").checked);
    setDisabled("saveBandGroupBtn", bandLocked || !groupChanged);
    setDisabled("channelSubmitBtn", busy || !canWrite);
    setDisabled("authPassword", busy || !authenticationSupported);
    setDisabled("authSubmitBtn", busy || !authenticationSupported);
    setDisabled("startupPassword", busy || !canChangeStartup || Boolean($("startupPasswordDisable")?.checked));
    setDisabled("startupPasswordDisable", busy || !canChangeStartup);
    setDisabled("saveStartupPasswordBtn", busy || !canChangeStartup);
    setDisabled("programmingCurrentPassword", busy || !canChangeProgramming);
    setDisabled("programmingPasswordDisable", busy || !canChangeProgramming);
    setDisabled("programmingNewPassword", busy || !canChangeProgramming || programmingDisable);
    setDisabled("programmingConfirmPassword", busy || !canChangeProgramming || programmingDisable);
    setDisabled("saveProgrammingPasswordBtn", busy || !canChangeProgramming);
  }

  function registerBridgeEvents() {
    if (!bridgeAvailable() || typeof window.guigo.on !== "function") return;
    window.guigo.on("window.titlebar", applyTitleBarInfo);
    window.guigo.on("busy", (payload) => {
      state.busyRevision += 1;
      updateBackendBusy(payload);
      applyBusyState();
      syncAvailability();
    });
    window.guigo.on("progress", applyProgress);
    window.guigo.on("journal", (payload) => addLog(payload?.level || "info", payload?.message || ""));
    window.guigo.on("status", applyStatus);
    window.guigo.on("closing-blocked", (payload) => {
      toast("warning", "暂时不能关闭", payload?.message || "操作尚未结束，请等待完成或取消。", 8000);
    });
  }

  function utf8ByteLength(text) {
    return new TextEncoder().encode(String(text || "")).length;
  }

  async function authenticateDevice(event) {
    event.preventDefault();
    if (!connected()) {
      toast("warning", "尚未连接", "请先连接电台串口。");
      return;
    }
    if (state.status?.offline) {
      setFormError("authError", "离线 DAT 工程没有设备编程密码。");
      return;
    }
    if (!state.status?.authenticationSupported) {
      setFormError("authError", "当前应用版本不提供编程密码认证。");
      return;
    }
    setFormError("authError", "");
    const password = String($("authPassword")?.value || "");
    if ($("authPassword")) $("authPassword").value = "";
    const result = await runExclusive("认证编程密码", () => call("authenticate", { password }));
    if (!result.ok) {
      setFormError("authError", errorMessage(result.error));
      await refreshStatus({ silent: true });
      return;
    }
    applyStatus(result.value?.status || state.status);
    toast("success", "编程密码认证成功", result.value?.writableNote || "本次会话已获得读取权限。");
    await refreshStatus({ silent: true });
  }

  async function changeStartupPassword(event) {
    event.preventDefault();
    if (!connected() || state.status?.offline) {
      setFormError("startupPasswordError", "请先连接电台。");
      return;
    }
    if (Number(state.status?.startLockFlag || 0) !== 0) {
      setFormError("startupPasswordError", "请在电台上完成开机解锁，再重新连接 CPS。");
      return;
    }
    if (!writable()) {
      setFormError("startupPasswordError", "当前版本、认证状态或锁定状态不允许修改开机密码。");
      return;
    }
    const disable = Boolean($("startupPasswordDisable")?.checked);
    const password = disable ? "" : String($("startupPassword")?.value || "");
    if (!disable && !/^[0-9]{6}$/.test(password)) {
      setFormError("startupPasswordError", "开机密码请输入 6 位数字。");
      return;
    }
    setFormError("startupPasswordError", "");
    const confirmed = await askConfirm({
      title: disable ? "确认清除开机数字密码" : "确认修改开机数字密码",
      body: disable
        ? "将向 0x17000 写入 FF FF FF FF，并立即读回校验。\n成功后当前串口会话会关闭，需要重新连接设备。"
        : "将保存输入的 6 位开机密码并读回校验。\n成功后当前串口会话会关闭，需要重新连接设备。",
      okLabel: disable ? "清除并校验" : "修改并校验",
    });
    if (!confirmed) return;
    if ($("startupPassword")) $("startupPassword").value = "";
    const result = await runExclusive(disable ? "清除开机密码" : "修改开机密码", () => call("changeStartupPassword", { password, disable }));
    if (!result.ok) {
      setFormError("startupPasswordError", errorMessage(result.error));
      await refreshStatus({ silent: true });
      return;
    }
    applyStatus(result.value?.status || {});
    toast("success", disable ? "开机数字密码已清除" : "开机数字密码已更新", result.value?.message || "请重新连接设备核对。", 9000);
  }

  async function changeProgrammingPassword(event) {
    event.preventDefault();
    if (!connected() || state.status?.offline) {
      setFormError("programmingPasswordError", "请先连接电台。");
      return;
    }
    if (!state.status?.authenticationSupported || !state.status?.writeVersionSupported) {
      setFormError("programmingPasswordError", "当前应用版本不允许修改设备编程密码。");
      return;
    }
    const disable = Boolean($("programmingPasswordDisable")?.checked);
    const currentPassword = String($("programmingCurrentPassword")?.value || "");
    const newPassword = disable ? "" : String($("programmingNewPassword")?.value || "");
    const confirmPassword = disable ? "" : String($("programmingConfirmPassword")?.value || "");
    if (!disable && (!newPassword || !confirmPassword)) {
      setFormError("programmingPasswordError", "请输入并确认新编程密码；清除密码请勾选“清除编程密码”。");
      return;
    }
    if (newPassword !== confirmPassword) {
      setFormError("programmingPasswordError", "新编程密码与确认输入不一致。");
      return;
    }
    if (!disable && utf8ByteLength(newPassword) > 32) {
      setFormError("programmingPasswordError", "新编程密码规范化后不得超过 32 B UTF-8。");
      return;
    }
    if (utf8ByteLength(currentPassword) > 32) {
      setFormError("programmingPasswordError", "当前编程密码规范化后不得超过 32 B UTF-8。");
      return;
    }
    setFormError("programmingPasswordError", "");
    const confirmed = await askConfirm({
      title: disable ? "确认清除设备编程密码" : "确认设置或更换设备编程密码",
      body: disable
        ? "将向 0x18000 写入 FF×16，并验证设备进入无密码状态。\n成功后当前串口会话会关闭，需要重新连接设备。"
        : "将重新验证当前密码，向 0x18000 写入新密码的 16 字节派生 key，并用新密码执行一次正常 AUTH。\n成功后当前串口会话会关闭，需要重新连接并输入新密码。",
      okLabel: disable ? "清除并验证" : "写入并验证",
    });
    if (!confirmed) return;
    for (const id of ["programmingCurrentPassword", "programmingNewPassword", "programmingConfirmPassword"]) {
      if ($(id)) $(id).value = "";
    }
    const result = await runExclusive(disable ? "清除编程密码" : "修改编程密码", () => call("changeProgrammingPassword", {
      currentPassword,
      newPassword,
      confirmPassword,
    }));
    if (!result.ok) {
      setFormError("programmingPasswordError", errorMessage(result.error));
      await refreshStatus({ silent: true });
      return;
    }
    applyStatus(result.value?.status || {});
    toast("success", disable ? "编程密码已清除" : "编程密码已更新", result.value?.message || "连接已关闭，请重新连接设备。", 9000);
  }

  function registerUIEvents() {
    if (portableHost) {
      const navigation = $("mobileNavigation");
      document.querySelectorAll(".nav-group").forEach((group) => {
        const options = document.createElement("optgroup");
        options.label = group.getAttribute("aria-label");
        group.querySelectorAll("[data-tab]").forEach((button) => {
          const label = button.firstChild.textContent.trim();
          options.append(new Option(label, button.dataset.tab));
        });
        navigation.append(options);
      });
      navigation.addEventListener("change", () => switchTab(navigation.value));
    }
    document.querySelectorAll(".nav-item[data-tab]").forEach((button) => {
      button.addEventListener("click", () => switchTab(button.dataset.tab));
    });
    document.querySelectorAll("[data-goto]").forEach((button) => {
      button.addEventListener("click", () => switchTab(button.dataset.goto));
    });
    $("refreshPortsBtn").addEventListener("click", () => void refreshPorts());
    $("chooseWebPortBtn").addEventListener("click", () => void chooseWebPort("portSelect"));
    $("chooseWebFirmwarePortBtn").addEventListener("click", () => void chooseWebPort("firmwarePort"));
    $("portSelect").addEventListener("change", () => {
      state.reconnectPort = null;
      syncAvailability();
    });
    $("firmwarePort").addEventListener("change", () => {
      clearFirmwareProbeFeedback();
      syncAvailability();
    });
    $("openBluetoothBtn").addEventListener("click", openBluetoothDialog);
    $("bluetoothCloseBtn").addEventListener("click", closeBluetoothDialog);
    $("bluetoothDialog").addEventListener("cancel", (event) => { event.preventDefault(); closeBluetoothDialog(); });
    $("bluetoothScanBtn").addEventListener("click", () => void scanBluetoothDevices());
    $("bluetoothConnectBtn").addEventListener("click", () => void connectBluetoothDevice());
    $("bluetoothShowOther").addEventListener("change", renderBluetoothDevices);
    $("bluetoothDevices").addEventListener("change", syncAvailability);
    $("readDeviceInfoBtn").addEventListener("click", () => void readDeviceInfo());
    $("readCalibrationBtn").addEventListener("click", () => void readCalibration());
    $("saveCalibrationBtn").addEventListener("click", () => void saveCalibration());
    $("calibrationBand").addEventListener("change", selectCalibrationBand);
    $("calibrationField").addEventListener("change", selectCalibrationField);
    $("calibrationValue").addEventListener("input", syncAvailability);
    $("calibrationForm").addEventListener("submit", previewCalibration);
    $("unlockHiddenSettingsBtn").addEventListener("click", openHiddenAuth);
    $("unlockHiddenBandsBtn").addEventListener("click", openHiddenAuth);
    $("hiddenAuthForm").addEventListener("submit", unlockHiddenSettings);
    for (const id of ["hiddenAuthCloseBtn", "hiddenAuthCancelBtn"]) {
      $(id).addEventListener("click", () => $("hiddenAuthDialog").close());
    }
    $("hiddenAuthDialog").addEventListener("close", () => { $("hiddenPassword").value = ""; });
    $("connectBtn").addEventListener("click", connectRadio);
    $("rebootRadioBtn").addEventListener("click", () => void rebootRadio());
    $("disconnectBtn").addEventListener("click", disconnectRadio);
    $("firmwareDisconnectBtn").addEventListener("click", disconnectRadio);
    $("authForm").addEventListener("submit", authenticateDevice);
    $("startupPasswordForm").addEventListener("submit", changeStartupPassword);
    $("startupPasswordDisable").addEventListener("change", () => {
      if ($("startupPasswordDisable").checked && $("startupPassword")) $("startupPassword").value = "";
      setFormError("startupPasswordError", "");
      syncAvailability();
    });
    $("programmingPasswordForm").addEventListener("submit", changeProgrammingPassword);
    $("programmingPasswordDisable").addEventListener("change", () => {
      if ($("programmingPasswordDisable").checked) {
        if ($("programmingNewPassword")) $("programmingNewPassword").value = "";
        if ($("programmingConfirmPassword")) $("programmingConfirmPassword").value = "";
      }
      setFormError("programmingPasswordError", "");
      syncAvailability();
    });
    $("readChannelsBtn").addEventListener("click", () => void readChannels());
    $("importChannelCsvBtn").addEventListener("click", () => void importChannelCSV());
    $("exportChannelCsvBtn").addEventListener("click", () => void exportChannelCSV());
    $("writeChannelGridBtn").addEventListener("click", () => void writeChannelGrid());
    $("discardChannelDraftsBtn").addEventListener("click", async () => {
      if (await askConfirm({ title: "撤销信道草稿", body: "当前表格将恢复到最后一次读取的状态。", okLabel: "撤销草稿" })) {
        clearChannelDraftState();
        renderChannelTable();
      }
    });
    $("channelSearch").addEventListener("input", () => changeChannelPage(1));
    $("channelBandFilter").addEventListener("change", () => changeChannelPage(1));
    $("channelScope").addEventListener("change", () => changeChannelPage(1));
    $("channelPageSize").addEventListener("change", () => changeChannelPage(1));
    $("previousChannelPageBtn").addEventListener("click", () => changeChannelPage(state.channelPage - 1));
    $("nextChannelPageBtn").addEventListener("click", () => changeChannelPage(state.channelPage + 1));
    $("selectChannelPage").addEventListener("change", (event) => {
      for (const number of state.channelPageNumbers) {
        if (event.target.checked) state.selectedChannels.add(number);
        else state.selectedChannels.delete(number);
      }
      renderChannelTable();
    });
    $("clearChannelSelectionBtn").addEventListener("click", () => {
      state.selectedChannels.clear();
      setHidden("channelCopyForm", true);
      renderChannelTable();
    });
    $("copyChannelsBtn").addEventListener("click", openChannelCopy);
    $("channelCopyFirst").addEventListener("input", syncAvailability);
    $("channelCopyForm").addEventListener("submit", pasteChannelDrafts);
    $("cancelChannelCopyBtn").addEventListener("click", () => setHidden("channelCopyForm", true));
    $("channelForm").addEventListener("submit", submitChannelForm);
    $("channelClose").addEventListener("click", closeChannelEditor);
    $("channelCancel").addEventListener("click", closeChannelEditor);
    $("channelModal").addEventListener("click", (event) => {
      if (event.target === $("channelModal")) closeChannelEditor();
    });
    $("readRegionBtn").addEventListener("click", () => void readRegion());
    $("resetRegionBtn").addEventListener("click", resetRegionDraft);
    $("previewRegionBtn").addEventListener("click", () => void previewAndWriteRegion());
    $("mobileRegion")?.addEventListener("change", async ({ currentTarget }) => {
      await selectRegion(currentTarget.value);
      currentTarget.value = state.selectedRegionId || "";
    });
    $("regionHex").addEventListener("input", handleRegionInput);
    $("backupFullWindow").addEventListener("change", syncAvailability);
    $("saveBackupBtn").addEventListener("click", () => void saveBackup());
    $("chooseBackupBtn").addEventListener("click", () => void chooseBackup());
    $("restoreBackupBtn").addEventListener("click", () => void restoreBackup());
    $("repairResourcesBtn").addEventListener("click", () => void repairResources());
    $("restoreRepairBackupBtn").addEventListener("click", () => void repairResources(true));
    document.querySelectorAll("[data-repair-resource]").forEach((input) => input.addEventListener("change", syncAvailability));
    $("chooseFirmwareBtn").addEventListener("click", () => void chooseFirmware());
    $("openFirmwareWizardBtn").addEventListener("click", openFirmwareWizard);
    $("firmwareReviewChooseBtn").addEventListener("click", () => void chooseFirmware());
    $("refreshFirmwarePortsBtn").addEventListener("click", () => {
      clearFirmwareProbeFeedback();
      void refreshPorts({ silent: true });
    });
    $("firmwareTarget").addEventListener("change", syncAvailability);
    $("firmwareNextBtn").addEventListener("click", firmwareNext);
    $("firmwareBackBtn").addEventListener("click", firmwareBack);
    $("firmwareWizardClose").addEventListener("click", () => closeFirmwareWizard());
    $("firmwareCancelBtn").addEventListener("click", () => closeFirmwareWizard({ cancelWrite: true }));
    $("flashFirmwareBtn").addEventListener("click", () => void flashFirmware());
    $("chooseResourceBtn").addEventListener("click", () => void chooseResource());
    $("backupResourceBtn").addEventListener("click", () => void backupBeforeResource());
    $("writeResourceBtn").addEventListener("click", () => void writeResource());
    $("exportResourceBtn").addEventListener("click", () => void exportResource());
    $("readPictureBtn").addEventListener("click", () => void readPicture());
    $("choosePictureBtn").addEventListener("click", () => void choosePicture());
    $("writePictureBtn").addEventListener("click", () => void writePicture());
    $("openDatBtn").addEventListener("click", () => void openDATProject());
    $("newDatBtn").addEventListener("click", () => void newDATProject());
    $("exportDatBtn").addEventListener("click", () => void exportDATProject());
    $("refreshProjectBtn").addEventListener("click", () => void refreshStatus({ silent: false }));
    $("readVfoBtn").addEventListener("click", () => void readVFOs());
    $("settingsGroup").addEventListener("change", () => {
      state.settings.group = String($("settingsGroup").value || "");
      renderSettings();
      syncAvailability();
    });
    $("readSettingsBtn").addEventListener("click", () => void readSettings());
    $("readHiddenSettingsBtn").addEventListener("click", () => void readSettings({ group: "advanced" }));
    $("saveSettingsBtn").addEventListener("click", () => void saveSettings());
    document.querySelectorAll("[data-data-pane]").forEach((button) => {
      button.addEventListener("click", () => switchDataPane(button.dataset.dataPane));
    });
    $("readScanBtn").addEventListener("click", () => void readScanLists());
    $("scanListSelect").addEventListener("change", () => {
      setFormError("scanError", "");
      renderScanEditor();
      syncAvailability();
    });
    $("scanForm").addEventListener("submit", saveScanList);
    $("contactKind").addEventListener("change", () => {
      state.contacts = { kind: String($("contactKind").value || "dtmf"), label: "", list: [], loaded: false };
      setFormError("contactError", "");
      renderContacts();
      syncAvailability();
    });
    $("readContactsBtn").addEventListener("click", () => void readContacts());
    $("contactSelect").addEventListener("change", () => {
      setFormError("contactError", "");
      renderContacts();
    });
    $("contactForm").addEventListener("submit", saveContact);
    $("readMessagesBtn").addEventListener("click", () => void readMessages());
    $("messageSelect").addEventListener("change", () => {
      setFormError("messageError", "");
      renderMessages();
    });
    $("messageForm").addEventListener("submit", saveMessage);
    $("broadcastChip").addEventListener("change", async () => {
      const chip = $("broadcastChip").value;
      if (!await discardBroadcastBefore("切换收音芯片")) {
        $("broadcastChip").value = state.broadcast.chip;
        return;
      }
      state.broadcast = newBroadcastState(chip);
      setFormError("broadcastStationError", "");
      $("broadcastTableScroll").scrollTop = 0;
      renderBroadcast();
    });
    $("readBroadcastBtn").addEventListener("click", () => void readBroadcast());
    $("broadcastSettingsBtn").addEventListener("click", () => setBroadcastSettings($("broadcastSettings").classList.contains("hidden")));
    $("broadcastHeaderForm").addEventListener("submit", saveBroadcastHeader);
    $("writeBroadcastBtn").addEventListener("click", () => void writeBroadcastStations());
    $("discardBroadcastDraftsBtn").addEventListener("click", () => {
      state.broadcast.drafts.clear();
      state.broadcast.notice = "";
      setFormError("broadcastStationError", "");
      renderBroadcastTable();
    });
    $("previousBroadcastPageBtn").addEventListener("click", () => changeBroadcastPage(state.broadcast.page - 1));
    $("nextBroadcastPageBtn").addEventListener("click", () => changeBroadcastPage(state.broadcast.page + 1));
    for (const id of ["broadcastScope", "broadcastPageSize"]) {
      $(id).addEventListener("change", () => changeBroadcastPage(1));
    }
    $("readBandsBtn").addEventListener("click", () => void readBandsData());
    $("bandsSelectedGroup").addEventListener("change", () => {
      setFormError("bandSelectionError", "");
      syncAvailability();
    });
    $("cancelBandRowBtn").addEventListener("click", () => {
      const index = state.bands.band;
      state.bands.band = null;
      renderBandRowEditor();
      document.querySelector(`[data-band-edit="${index}"]`)?.focus();
    });
    $("bandSelectionForm").addEventListener("submit", saveBandSelection);
    $("bandGroupForm").addEventListener("input", syncAvailability);
    $("bandGroupForm").addEventListener("submit", saveBandGroup);
    $("bandRowForm").addEventListener("submit", saveBandRow);
    $("clearLogsBtn").addEventListener("click", () => {
      state.logs = [];
      setLogBadge(0);
      renderLogs();
    });
    $("confirmClose").addEventListener("click", () => settleConfirm(false));
    $("confirmCancel").addEventListener("click", () => settleConfirm(false));
    $("confirmOk").addEventListener("click", () => settleConfirm(true));
    $("confirmModal").addEventListener("click", (event) => {
      if (event.target === $("confirmModal")) settleConfirm(false);
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Tab" && state.firmwareWizard && !state.confirmDialog) {
        const controls = [...$("firmwareWizard").querySelectorAll("button:enabled, select:enabled, summary")]
          .filter((node) => node.getClientRects().length);
        const first = controls.at(0);
        const last = controls.at(-1);
        if (first && (event.shiftKey ? document.activeElement === first : document.activeElement === last)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }
      if (event.key !== "Escape") return;
      if (!$("confirmModal").classList.contains("hidden")) {
        settleConfirm(false);
      } else if (state.firmwareWizard) {
        closeFirmwareWizard();
      } else if (!$("channelModal").classList.contains("hidden")) {
        closeChannelEditor();
      }
    });
    document.addEventListener("visibilitychange", () => {
      void pollConnection();
    });
  }

  async function confirmNewConnection() {
    return !hasDeviceDrafts() || await askConfirm({
      title: "重新连接电台",
      body: "连接成功后将清除上一连接未保存的草稿。",
      okLabel: "清除草稿并连接",
    });
  }

  async function connectRadio() {
    if (!await confirmNewConnection()) return;
    const port = String($("portSelect")?.value || "");
    if (!port) {
      toast("warning", "请选择串口", "尚未选择串口。");
      return;
    }
    const result = await runExclusive("连接电台", () => call("connectRadio", { port }));
    if (!result.ok) return;
    state.reconnectPort = null;
    resetDeviceState();
    applyStatus(result.value?.status || state.status);
    toast("success", "已连接", `APP ${result.value?.status?.version || "?"}。请先保存备份。`);
    void refreshPorts({ silent: true });
  }

  async function disconnectRadio() {
    const offline = Boolean(state.status?.offline);
    if (hasDeviceDrafts() && !await askConfirm({
      title: offline ? "关闭工程" : "断开电台",
      body: "尚未保存的表格草稿会被撤销。",
      okLabel: "撤销并继续",
    })) return;
    const wasOffline = Boolean(state.status?.offline);
    const result = await runExclusive("断开电台", () => call("disconnectRadio", {}));
    if (!result.ok) return;
    state.reconnectPort = null;
    resetDeviceState();
    applyStatus(result.value?.status || {});
    toast("info", wasOffline ? "工程已关闭" : "已断开电台", wasOffline ? "离线 DAT 工作区已关闭，未写入磁盘。" : "串口已释放。");
  }

  async function rebootRadio() {
    if (!connected() || state.status?.offline) {
      toast("warning", "没有可重启的电台", "请先连接电台。");
      return;
    }
    if (!state.status?.rebootSupported) {
      toast("warning", "当前连接不支持重启", "请使用 USB 连接 8.01.xx 或 8.02.xx 电台。");
      return;
    }
    const expected = "REBOOT";
    const confirmed = await askConfirm({
      title: "发送重启命令",
      body: "将发送 0x05DD 并关闭串口会话。\n该命令无应答；发送后观察设备屏幕并重新连接。",
      okLabel: "发送并断开",
    });
    if (!confirmed) return;
    const result = await runExclusive("重启电台", () => call("rebootRadio", { confirmation: expected }));
    if (!result.ok) {
      await refreshStatus({ silent: true });
      return;
    }
    resetDeviceState();
    applyStatus(result.value?.status || {});
    toast("success", "重启命令已发送", result.value?.message || "串口会话已关闭，请观察设备并重新连接。", 9000);
  }

  async function initialize() {
    if (portableHost) {
      document.documentElement.dataset.portable = portableHost.mode;
      window.k10CanClose = () => !deviceBusy();
      if (portableHost.mode === "browser") {
        setHidden("bluetoothExtra", true);
        setText("bluetoothScanBtn", "选择设备…");
        window.addEventListener("beforeunload", (event) => {
          if (!deviceBusy()) return;
          event.preventDefault();
          event.returnValue = true;
        });
      }
    }
    registerUIEvents();
    registerBridgeEvents();
    renderChannelTable();
    renderProjectStatus();
    renderVFOs();
    renderSettings();
    renderScanLists();
    renderContacts();
    renderMessages();
    renderBroadcast();
    renderBands();
    renderLogs();
    renderSecurityStatus();
    renderNORMap();
    renderCalibration();
    if (!bridgeAvailable()) {
      toast("error", "桥接未加载", "请通过 CPS 主程序启动，不要直接打开 HTML。", 12000);
      addLog("error", "未检测到 window.guigo，当前页面不在 CPS 宿主中。");
      syncAvailability();
      return;
    }
    window.addEventListener("resize", layoutTitleBar);
    void call("window.info").then((info) => {
      if (!titleBarInfo) applyTitleBarInfo(info);
    }).catch((error) => console.warn("窗口布局读取失败", error));
    try {
      const boot = await call("bootstrap", {});
      applyBootstrap(boot);
    } catch (error) {
      reportError(error, "初始化");
    }
    await refreshPorts({ initial: true, silent: true });
    await refreshStatus({ silent: true });
    state.pollTimer = window.setInterval(() => void pollConnection(), 1250);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => void initialize(), { once: true });
  } else {
    void initialize();
  }
})();
