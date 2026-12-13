(() => {
  const bluetooth = navigator.bluetooth;
  const devices = new Map();
  const notificationSettleMs = 300;

  async function scan(service, batteryService) {
    const device = await bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: [service, batteryService],
    });
    devices.clear();
    devices.set(device.id, device);
    return JSON.stringify([{ address: device.id, name: device.name || "", matched: true }]);
  }

  async function open(address, serviceID, writeID, notifyID, batteryService, batteryValue) {
    const device = devices.get(address);
    if (!device?.gatt) throw new Error("请选择本次搜索发现的蓝牙设备。");
    let tx;
    let rx;
    let receive;
    let disconnected;
    let closed = false;
    let timer;
    let stage = "建立蓝牙连接";

    function onReceive(event) {
      const value = event.target.value;
      receive?.(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
    }

    function onDisconnect() { disconnected?.("电台断开了蓝牙连接"); }

    function close() {
      closed = true;
      receive = null;
      disconnected = null;
      rx?.removeEventListener("characteristicvaluechanged", onReceive);
      device.removeEventListener("gattserverdisconnected", onDisconnect);
      device.gatt.disconnect();
    }

    const connect = async () => {
      const gatt = await device.gatt.connect();
      // A canceled or timed-out connect may finish after the host has closed it.
      if (closed) {
        gatt.disconnect();
        throw new Error("蓝牙连接已关闭。");
      }
      stage = "发现 FF12 写频服务";
      const service = await gatt.getPrimaryService(serviceID);
      tx = await service.getCharacteristic(writeID);
      rx = await service.getCharacteristic(notifyID);
      if (!tx.properties.write || !(rx.properties.notify || rx.properties.indicate)) {
        throw new Error("该设备没有 K10 Pro 的蓝牙写频特征。");
      }
      if (closed) throw new Error("蓝牙连接已关闭。");
      rx.addEventListener("characteristicvaluechanged", onReceive);
      device.addEventListener("gattserverdisconnected", onDisconnect);
      stage = "启用 FFF3 应答通知";
      await rx.startNotifications();
      // The stock K8 app lets the radio settle after subscribing before HELLO.
      await new Promise((resolve) => setTimeout(resolve, notificationSettleMs));
      if (closed || !gatt.connected) throw new Error("订阅 FFF3 后电台已断开。");
    };

    try {
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${stage}超时。`)), 15000);
      });
      await Promise.race([connect(), deadline]);
    } catch (error) {
      close();
      if (error.name === "NotFoundError") throw new Error("该设备缺少 FF12 写频服务或 FFF2/FFF3 特征。");
      throw error;
    } finally {
      clearTimeout(timer);
    }

    return {
      listen(onReceive, onLost) {
        receive = onReceive;
        disconnected = onLost;
        if (!device.gatt.connected) onDisconnect();
      },
      async send(data) {
        await tx.writeValueWithResponse(data);
      },
      async battery() {
        const service = await device.gatt.getPrimaryService(batteryService);
        const characteristic = await service.getCharacteristic(batteryValue);
        const value = await characteristic.readValue();
        return value.byteLength === 1 ? value.getUint8(0) : null;
      },
      async close() { close(); },
    };
  }

  window.k10WebBluetooth = { available: Boolean(bluetooth), scan, open };
})();
