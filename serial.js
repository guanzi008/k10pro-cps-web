(() => {
  const serial = navigator.serial;
  const ids = new WeakMap();
  const ports = new Map();
  let nextPort = 0;

  function path(port) {
    if (!ids.has(port)) ids.set(port, `USB ${++nextPort}`);
    return ids.get(port);
  }

  // A timed-out read leaves the underlying read pending for the next CPS deadline.
  function withTimeout(promise, timeout) {
    if (timeout <= 0) return promise;
    let timer;
    const expired = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new DOMException("串口等待超时", "TimeoutError")), timeout);
    });
    return Promise.race([promise, expired]).finally(() => clearTimeout(timer));
  }

  async function list() {
    if (!serial) return JSON.stringify([]);
    const known = await serial.getPorts();
    ports.clear();
    return JSON.stringify(known.map((port) => {
      const info = port.getInfo();
      const vid = info.usbVendorId?.toString(16).padStart(4, "0") || "";
      const pid = info.usbProductId?.toString(16).padStart(4, "0") || "";
      const normalRadio = vid === "36b7" && pid === "0001";
      const id = path(port);
      ports.set(id, port);
      return { path: id, device: id, kind: "USB 串口", vid, pid, normalRadio,
        product: vid && pid ? `${vid.toUpperCase()}:${pid.toUpperCase()}` : "" };
    }));
  }

  async function choose() {
    try {
      const port = await serial.requestPort();
      return path(port);
    } catch (error) {
      if (error.name === "NotFoundError") throw new DOMException("已取消选择串口", "AbortError");
      throw error;
    }
  }

  async function open(id) {
    const port = ports.get(id);
    if (!port) throw new Error("串口已移除，请重新选择或刷新。");
    await port.open({ baudRate: 38400, dataBits: 8, stopBits: 1, parity: "none", flowControl: "none" });
    const reader = port.readable.getReader();
    const writer = port.writable.getWriter();
    let pendingRead;
    let buffered = new Uint8Array();
    let closed = false;
    let lost = false;
    let closing;

    function close() {
      if (closing) return closing;
      closed = true;
      port.removeEventListener("disconnect", onDisconnect);
      closing = (async () => {
        const cancel = reader.cancel().catch(() => {});
        // Aborting the writable stream releases any write that missed its deadline.
        const abort = writer.abort().catch(() => {});
        await Promise.all([cancel, abort]);
        reader.releaseLock();
        writer.releaseLock();
        await port.close();
      })();
      return closing;
    }

    function onDisconnect() { lost = true; }

    port.addEventListener("disconnect", onDisconnect);
    return {
      async read(limit, timeout) {
        if (closed || lost) return null;
        if (!buffered.length) {
          pendingRead ||= reader.read();
          let result;
          try {
            result = await withTimeout(pendingRead, timeout);
          } catch (error) {
            if (error.name !== "TimeoutError") lost = true;
            throw error;
          }
          pendingRead = null;
          if (result.done) {
            lost = true;
            return null;
          }
          buffered = result.value;
        }
        const chunk = buffered.subarray(0, limit);
        buffered = buffered.subarray(chunk.length);
        return chunk;
      },
      async write(data, timeout) {
        if (closed || lost) throw new Error("串口连接已断开。");
        try {
          await withTimeout(writer.write(data), timeout);
        } catch (error) {
          lost = true;
          void close().catch(() => {});
          throw error;
        }
        return data.length;
      },
      close,
      disconnected() { return closed || lost || port.connected === false; },
    };
  }

  window.k10WebSerial = { available: Boolean(serial), list, choose, open };
})();
