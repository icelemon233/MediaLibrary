const {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  Tray,
  nativeImage,
  nativeTheme,
  dialog,
  shell,
  session,
} = require("electron");
const path = require("node:path");
const fs = require("node:fs/promises");
const { existsSync } = require("node:fs");
const { mkdirSync } = require("node:fs");
const { NativeClient } = require("./native-client.cjs");
const { createResourceHandler } = require("./resources.cjs");
const { migrateLegacyProfile } = require("./legacy-profile.cjs");
const {
  UiStateBroker,
  observeMaintenance,
  performExit,
} = require("./maintenance.cjs");
const {
  APP_ORIGIN,
  MEDIA_ORIGIN,
  CORE_COMMANDS,
  createIdentity,
  trustedFrame,
  validateCall,
  fileId,
} = require("./security.cjs");
const { TrayMenu } = require("./tray-menu.cjs");
const contract = require("./window-shell.json");

function argument(name) {
  const position = process.argv.indexOf(name);
  return position >= 0 ? process.argv[position + 1] : undefined;
}
const qa = process.argv.includes("--qa");
const hiddenQa = qa && process.argv.includes("--qa-hidden");
const instance = argument("--instance") || "MediaLibrary";
const localData =
  process.env.LOCALAPPDATA || path.join(app.getPath("home"), "AppData/Local");
const dataRoot = path.resolve(
  argument("--data-dir") ||
    path.join(
      existsSync("D:\\AppData") ? "D:\\AppData" : localData,
      "MediaLibrary",
    ),
);
const identity = createIdentity(qa ? instance : null);
const library = argument("--library");
if (
  qa &&
  (instance === "MediaLibrary" ||
    !argument("--data-dir") ||
    !library ||
    !path.isAbsolute(library))
)
  throw new Error("验收需要独立实例、资料目录和生成的图库。");
const devUrl = app.isPackaged ? undefined : process.env.CINNA_DEV_SERVER_URL;
if (devUrl) {
  const parsed = new URL(devUrl);
  if (
    parsed.protocol !== "http:" ||
    parsed.hostname !== "127.0.0.1" ||
    !parsed.port ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash
  )
    throw new Error("开发界面地址无效。");
}
const uiOrigin = devUrl ? new URL(devUrl).origin : APP_ORIGIN;
const debugPort = argument("--qa-debug-port");
if (debugPort) {
  if (
    !qa ||
    !/^\d+$/.test(debugPort) ||
    Number(debugPort) < 1024 ||
    Number(debugPort) > 65535
  )
    throw new Error("验收调试端口无效。");
  app.commandLine.appendSwitch("remote-debugging-port", debugPort);
  app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
}
app.setName("MediaLibrary");
mkdirSync(path.join(dataRoot, "Electron"), { recursive: true });
app.setPath("userData", path.join(dataRoot, "Electron"));
app.setPath("sessionData", path.join(dataRoot, "Electron"));
app.setAppUserModelId(identity.appId);
let window, tray, trayMenu, client, state;
let exiting = false;
let exitTask;
let maintenanceTimer;
let maintenanceWriting = false;
let activeOperations = 0;
let disabledForExit = false;
const uiState = new UiStateBroker((message) => emit(message));
const readCommands = new Set([
  "state",
  "catalog.query",
  "catalog.home",
  "albums.cards",
  "events.targets",
  "catalog.events",
  "catalog.errors",
  "albums.list",
  "plans.list",
  "plan.get",
  "plan.items",
  "plan.selectRange",
  "jobs.list",
]);

function emit(message) {
  if (window && !window.isDestroyed())
    window.webContents.send("media:event", message);
}
function restore() {
  if (hiddenQa || !window || window.isDestroyed()) return;
  trayMenu?.hide(false);
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}
function applyTheme() {
  nativeTheme.themeSource = state?.settings.theme || "system";
  if (window && !window.isDestroyed())
    window.setBackgroundColor(
      nativeTheme.shouldUseDarkColors ? "#131923" : "#f7f7fb",
    );
}
function windowState() {
  return {
    maximized: window?.isMaximized() || false,
    nativeTheme: nativeTheme.shouldUseDarkColors ? "dark" : "light",
  };
}
async function report(error) {
  const message = error instanceof Error ? error.message : String(error);
  emit({ type: "error", data: message });
  if (!hiddenQa && (!window || window.isDestroyed()))
    dialog.showErrorBox("MediaLibrary", message);
}

async function requestExit(interactive) {
  if (exitTask) return exitTask;
  exitTask = performExit({
    ui: uiState,
    hasPendingOperations: () => activeOperations > 0,
    interactive,
    confirmDiscard: async (current) => {
      const response = await dialog.showMessageBox(window, {
        type: "question",
        title: "MediaLibrary",
        message: current.ready
          ? "还有未保存的修改，退出会丢失这些修改。退出应用？"
          : "无法确认界面草稿状态。退出应用？",
        buttons: ["继续使用", "退出"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      return response.response === 1;
    },
    confirmWork: async () => {
      if (!interactive || state?.job?.status !== "running") return true;
      const response = await dialog.showMessageBox(window, {
        type: "question",
        title: "MediaLibrary",
        message: "当前任务将暂停，已完成内容保留。退出应用？",
        buttons: ["继续使用", "退出"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      return response.response === 1;
    },
    disableInput: () => {
      if (window && !window.isDestroyed() && window.isEnabled()) {
        window.setEnabled(false);
        disabledForExit = true;
      }
    },
    blocked: (reason) =>
      emit({
        type: "error",
        data:
          reason === "pending"
            ? "正在保存或选择文件，请完成当前操作后再退出。"
            : "还有未保存的修改，请回到应用处理后再退出。",
      }),
    shutdown: async () => {
      await client?.close();
      clearInterval(maintenanceTimer);
      trayMenu?.dispose();
      tray?.destroy();
      exiting = true;
      app.quit();
    },
  }).catch(async (error) => {
    exiting = false;
    emit({ type: "error", data: error.message });
    await dialog.showMessageBox(window, {
      type: "error",
      title: "MediaLibrary",
      message: error.message,
    });
    return false;
  });
  try {
    return await exitTask;
  } finally {
    if (!exiting) {
      if (disabledForExit && window && !window.isDestroyed())
        window.setEnabled(true);
      disabledForExit = false;
      exitTask = undefined;
    }
  }
}

async function dispatch(command, parameters) {
  if (CORE_COMMANDS.has(command)) {
    const result = await client.call(command, parameters);
    if (command === "state") state = result;
    if (command === "settings.save") {
      state.settings = result;
      applyTheme();
    }
    return result;
  }
  if (command === "folder.pick") {
    const selected = await dialog.showOpenDialog(window, {
      title: "选择文件夹",
      properties: ["openDirectory"],
    });
    if (selected.canceled || selected.filePaths.length !== 1) return null;
    await client.call("source.approve", { path: selected.filePaths[0] });
    return selected.filePaths[0];
  }
  if (command === "catalog.backup") {
    const selected = await dialog.showSaveDialog(window, {
      title: "备份图库资料",
      defaultPath:
        "MediaLibrary-" + new Date().toISOString().slice(0, 10) + ".db",
      filters: [{ name: "图库资料备份", extensions: ["db"] }],
    });
    if (selected.canceled || !selected.filePath) return false;
    return client.call("backup.export", { path: selected.filePath }, 600_000);
  }
  if (command === "catalog.restore") {
    const selected = await dialog.showOpenDialog(window, {
      title: "恢复图库资料",
      filters: [{ name: "图库资料备份", extensions: ["db"] }],
      properties: ["openFile"],
    });
    if (selected.canceled || selected.filePaths.length !== 1) return false;
    return client.call(
      "backup.restore",
      { path: selected.filePaths[0] },
      600_000,
    );
  }
  if (command === "file.reveal" || command === "file.open") {
    const file = await client.call("file.resolve", {
      id: fileId(parameters.id),
    });
    if (command === "file.reveal") shell.showItemInFolder(file.path);
    else {
      if (!["photo", "raw", "video"].includes(file.kind))
        throw new Error("附属文件请在资源管理器中查看。");
      const error = await shell.openPath(file.path);
      if (error) throw new Error(error);
    }
    return true;
  }
  if (command === "window.exit") {
    void requestExit(true);
    return true;
  }
  throw new Error("不支持的操作。");
}

async function writeMaintenance() {
  if (!client || exiting || maintenanceWriting) return;
  maintenanceWriting = true;
  try {
    const requestFile = path.join(dataRoot, "maintenance-request.json");
    let request;
    try {
      request = JSON.parse(await fs.readFile(requestFile, "utf8"));
    } catch {
      return;
    }
    if (
      request.schema !== 1 ||
      request.product !== "MediaLibrary" ||
      request.pid !== process.pid ||
      typeof request.nonce !== "string" ||
      request.nonce.length > 100
    )
      return;
    const observation = await observeMaintenance(
      () => client.call("state"),
      () => uiState.read(),
      () => activeOperations > 0,
    );
    const status = {
      schema: 1,
      product: "MediaLibrary",
      pid: process.pid,
      executable: process.execPath,
      version: app.getVersion(),
      requestNonce: request.nonce,
      updatedAt: new Date().toISOString(),
      windowState: !window?.isVisible()
        ? "tray"
        : window.isMinimized()
          ? "minimized"
          : window.isMaximized()
            ? "maximized"
            : "normal",
      ...observation,
    };
    const temporary = path.join(dataRoot, "maintenance.json.tmp");
    await fs.writeFile(temporary, JSON.stringify(status));
    await fs.rename(temporary, path.join(dataRoot, "maintenance.json"));
    if (
      request.action === "exit" &&
      status.healthy &&
      !status.busy &&
      !status.unsaved
    )
      await requestExit(false);
  } finally {
    maintenanceWriting = false;
  }
}

async function start() {
  const root = app.getAppPath();
  const executable = app.isPackaged
    ? path.join(process.resourcesPath, "native/MediaLibrary.Native.exe")
    : path.join(
        root,
        "native/MediaLibrary.Native/publish/MediaLibrary.Native.exe",
      );
  const tools = app.isPackaged
    ? path.join(process.resourcesPath, "tools")
    : argument("--tools") || path.join(root, ".deps/tools");
  const args = [
    "--data-dir",
    dataRoot,
    "--instance",
    instance,
    "--tools",
    tools,
  ];
  if (library) args.push("--library", library);
  if (qa) args.push("--qa");
  if (process.argv.includes("--read-only")) args.push("--read-only");
  if (qa && argument("--source")) args.push("--source", argument("--source"));
  if (process.argv.includes("--request-exit")) args.push("--request-exit");
  client = new NativeClient(executable, args);
  client.on("offline", (error) => emit({ type: "error", data: error.message }));
  client.on("event", (name, data) => {
    if (name === "notification") {
      if (data.type === "settings") {
        state.settings = data.data;
        applyTheme();
      }
      if (data.type === "job") state.job = data.data;
      emit(data);
    } else if (name === "host-activate") restore();
    else if (name === "host-exit-request") void requestExit(false);
  });
  if (process.argv.includes("--request-exit")) {
    await new Promise((resolve) => client.child.once("exit", resolve));
    exiting = true;
    app.quit();
    return;
  }
  state = await client.ready;
  applyTheme();
  const browserRoot = path.join(dataRoot, "Electron/Browser");
  await migrateLegacyProfile(dataRoot, browserRoot);
  const browserSession = session.fromPath(browserRoot);
  browserSession.setPermissionRequestHandler(
    (_contents, _permission, callback) => callback(false),
  );
  browserSession.setPermissionCheckHandler(() => false);
  browserSession.on("will-download", (event) => event.preventDefault());
  await browserSession.protocol.handle(
    "https",
    createResourceHandler({
      client,
      webRoot: path.join(root, "dist"),
      uiOrigin,
    }),
  );
  browserSession.webRequest.onBeforeRequest((details, callback) => {
    try {
      const url = new URL(details.url);
      const allowed =
        [APP_ORIGIN, MEDIA_ORIGIN, uiOrigin].includes(url.origin) ||
        (!!devUrl &&
          url.protocol === "ws:" &&
          url.host === new URL(devUrl).host);
      callback({ cancel: !allowed });
    } catch {
      callback({ cancel: true });
    }
  });
  window = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: identity.title,
    show: false,
    frame: true,
    thickFrame: true,
    roundedCorners: true,
    titleBarStyle: "hidden",
    titleBarOverlay: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#131923" : "#f7f7fb",
    icon: path.join(root, "assets/icon.ico"),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      session: browserSession,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
      backgroundThrottling: false,
      devTools: !!debugPort || !!devUrl,
    },
  });
  require("./win32/window-frame.node").attach(
    window.getNativeWindowHandle(),
    contract.titlebar.height,
    contract.titlebar.captionButtonWidth,
  );
  window.hookWindowMessage(0x8443, (parameter) => {
    const value = parameter.readUInt32LE(0);
    emit({
      type: "caption",
      data: { hovered: value & 255, pressed: (value >> 8) & 255 },
    });
  });
  for (const name of ["maximize", "unmaximize"])
    window.on(name, () => emit({ type: "window-state", data: windowState() }));
  nativeTheme.on("updated", () =>
    emit({ type: "window-state", data: windowState() }),
  );
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.on("will-attach-webview", (event) =>
    event.preventDefault(),
  );
  window.webContents.on("render-process-gone", () =>
    report(
      new Error("界面进程已关闭。图库任务仍由本机服务保留，可退出后重新打开。"),
    ),
  );
  ipcMain.handle("media:call", async (event, command, parameters = {}) => {
    trustedFrame(event, window, uiOrigin);
    validateCall(command, parameters);
    const operation = command !== "window.exit" && !readCommands.has(command);
    if (operation) activeOperations++;
    try {
      return await dispatch(command, parameters);
    } finally {
      if (operation) activeOperations--;
    }
  });
  ipcMain.handle("media:ui-state", (event, response) => {
    trustedFrame(event, window, uiOrigin);
    return uiState.accept(response);
  });
  ipcMain.handle("media:window", (event, action) => {
    trustedFrame(event, window, uiOrigin);
    if (action === "state") return windowState();
    if (action === "minimize") window.minimize();
    else if (action === "maximize") {
      if (window.isMaximized()) window.unmaximize();
      else window.maximize();
    } else if (action === "close") window.close();
    else throw new Error("窗口操作无效。");
    return windowState();
  });
  Menu.setApplicationMenu(null);
  if (!hiddenQa) {
    tray = new Tray(
      nativeImage.createFromPath(path.join(root, "assets/icon.ico")),
    );
    tray.setToolTip(identity.trayText);
    trayMenu = new TrayMenu({
      items: [
        {
          id: "open",
          label: "打开 MediaLibrary",
          icon: "app-window",
          click: restore,
        },
        {
          id: "exit",
          label: "退出应用",
          icon: "power",
          click: () => requestExit(true),
        },
      ],
      restoreFocus: restore,
      reportError: report,
    });
    tray.on("click", restore);
    tray.on("double-click", restore);
    tray.on("right-click", (_event, bounds) => {
      void trayMenu.popup(bounds).catch(report);
    });
  }
  require("./cinna-icon-theme.cjs").bindAppearance(
    window,
    () => tray,
    nativeTheme,
    nativeImage,
    path.join(root, "assets/icon.ico"),
  );
  window.on("close", (event) => {
    if (exiting) return;
    event.preventDefault();
    if (state?.settings.closeToTray && tray && !tray.isDestroyed())
      window.hide();
    else void requestExit(true);
  });
  window.once("ready-to-show", () => {
    if (
      hiddenQa ||
      process.argv.includes("--headless") ||
      argument("--restore-window") === "tray"
    )
      return;
    window.show();
    if (argument("--restore-window") === "minimized") window.minimize();
    if (argument("--restore-window") === "maximized") window.maximize();
  });
  await window.loadURL(devUrl || APP_ORIGIN + "/index.html");
  maintenanceTimer = setInterval(() => {
    void writeMaintenance().catch(() => {});
  }, 750);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", (_event, argumentsList) =>
    argumentsList.includes("--request-exit")
      ? void requestExit(false)
      : restore(),
  );
  app.on("before-quit", (event) => {
    if (!exiting) {
      event.preventDefault();
      void requestExit(false);
    }
  });
  app.on("window-all-closed", () => {});
  app
    .whenReady()
    .then(start)
    .catch(async (error) => {
      if (hiddenQa) console.error("Isolated startup failed.");
      else if (error.code !== "existing-instance")
        dialog.showErrorBox("MediaLibrary 启动失败", error.message);
      try {
        await client?.close();
      } catch {}
      exiting = true;
      app.quit();
    });
}
