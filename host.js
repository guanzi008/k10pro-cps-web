(() => {
  const android = window.k10Android;
  const serial = android?.serial || window.k10WebSerial;
  const bluetooth = android?.bluetooth || window.k10WebBluetooth;
  const pending = new Map();
  const listeners = new Map();
  let nextID = 0;
  let start;

  const ready = new Promise((resolve, reject) => {
    start = { resolve, reject };
  });
  ready.catch(() => {});

  function abort(message = "已取消操作") {
    return new DOMException(message, "AbortError");
  }

  async function readFile(title, accept, limit) {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.hidden = true;
    input.setAttribute("aria-label", title);
    document.body.append(input);
    const file = await new Promise((resolve, reject) => {
      input.addEventListener("change", () => resolve(input.files[0]), { once: true });
      input.addEventListener("cancel", () => reject(abort()), { once: true });
      input.click();
    }).finally(() => input.remove());
    if (!file) throw abort();
    if (file.size > limit) throw new Error(`文件为 ${file.size} B，超过本功能 ${limit} B 上限。`);
    return { name: file.name, data: new Uint8Array(await file.arrayBuffer()) };
  }

  function chooseSave(title, name, accept, requireSavedFile) {
    if (!window.showSaveFilePicker) {
      if (requireSavedFile) {
        throw new Error("写入资源前需要确认备份已保存。请使用支持保存对话框的桌面 Chrome、Edge 或安卓 APK。");
      }
      return {
        name,
        async save(data) {
          const url = URL.createObjectURL(new Blob([data]));
          const link = document.createElement("a");
          link.href = url;
          link.download = name;
          document.body.append(link);
          link.click();
          link.remove();
          setTimeout(() => URL.revokeObjectURL(url), 60_000);
        },
      };
    }
    // Some exports read the radio before the filename is known. A fresh click
    // supplies the activation required by showSaveFilePicker.
    return new Promise((resolve, reject) => {
      const dialog = document.createElement("dialog");
      dialog.className = "portable-file-dialog";
      const form = document.createElement("form");
      form.method = "dialog";
      const heading = document.createElement("h2");
      heading.textContent = title;
      const filename = document.createElement("p");
      filename.textContent = name;
      const actions = document.createElement("div");
      actions.className = "button-row";
      const cancel = document.createElement("button");
      cancel.className = "btn";
      cancel.textContent = "取消";
      const choose = document.createElement("button");
      choose.type = "button";
      choose.className = "btn btn-primary";
      choose.textContent = "选择保存位置…";
      actions.append(cancel, choose);
      form.append(heading, filename, actions);
      dialog.append(form);
      document.body.append(dialog);
      dialog.addEventListener("close", () => { dialog.remove(); reject(abort()); }, { once: true });
      choose.addEventListener("click", async () => {
        choose.disabled = true;
        try {
          const extensions = [...new Set(accept.toLowerCase().split(","))];
          const handle = await window.showSaveFilePicker({
            suggestedName: name,
            types: [{ description: title, accept: { "application/octet-stream": extensions } }],
          });
          resolve({
            name: handle.name,
            async save(data) {
              const file = await handle.createWritable();
              try {
                await file.write(data);
                await file.close();
              } catch (error) {
                await file.abort().catch(() => {});
                throw error;
              }
            },
          });
        } catch (error) {
          reject(error);
        } finally {
          dialog.close();
        }
      });
      dialog.showModal();
      choose.focus();
    });
  }

  window.k10Host = {
    mode: android ? "android" : "browser",
    serialAvailable: serial.available,
    bluetoothAvailable: bluetooth.available,
    chooseSerial: android ? null : serial.available ? serial.choose : null,
    serialPorts: serial.list,
    openSerial: serial.open,
    scanBluetooth: bluetooth.scan,
    openBluetooth: bluetooth.open,
    readFile,
    saveFile: async (title, name, accept, required) => android ? android.saveFile(name) : chooseSave(title, name, accept, required),
    register(call, cancel) { start.resolve({ call, cancel }); },
    event(name, json) {
      const value = JSON.parse(json);
      queueMicrotask(() => listeners.get(name)?.forEach((listener) => listener(value)));
    },
    reply(id, json, error) {
      const reply = pending.get(id);
      if (!reply) return;
      pending.delete(id);
      if (error) reply.reject(Object.assign(new Error(error.message), error));
      else reply.resolve(JSON.parse(json));
    },
  };

  window.guigo = {
    async call(name, args = {}, { signal } = {}) {
      const bridge = await ready;
      if (signal?.aborted) throw abort();
      const id = ++nextID;
      const cancel = () => bridge.cancel(id);
      signal?.addEventListener("abort", cancel, { once: true });
      try {
        return await new Promise((resolve, reject) => {
          const json = JSON.stringify(args);
          pending.set(id, { resolve, reject });
          bridge.call(id, name, json);
        });
      } finally {
        pending.delete(id);
        signal?.removeEventListener("abort", cancel);
      }
    },
    on(name, listener) {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(listener);
    },
  };

  const go = new Go();
  (async () => {
    const response = await fetch("cps.wasm");
    if (!response.ok) throw new Error(`读取 CPS 程序失败（HTTP ${response.status}）`);
    const wasm = response.headers.get("Content-Type")?.split(";")[0] === "application/wasm"
      ? await WebAssembly.instantiateStreaming(response, go.importObject)
      : await WebAssembly.instantiate(await response.arrayBuffer(), go.importObject);
    await go.run(wasm.instance);
    throw new Error("CPS 程序已退出，请重新加载页面。");
  })().catch((error) => {
    start.reject(error);
    console.error(error);
  });
})();
