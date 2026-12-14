const { spawn } = require("node:child_process");
const { EventEmitter } = require("node:events");
const { createInterface } = require("node:readline");
const { randomUUID } = require("node:crypto");

const MAXIMUM_REQUEST_BYTES = 8 * 1024 * 1024;
const MAXIMUM_RESPONSE_BYTES = 32 * 1024 * 1024;

class NativeClient extends EventEmitter {
  constructor(executable, argumentsList, { timeout = 75_000 } = {}) {
    super();
    this.pending = new Map();
    this.timeout = timeout;
    this.child = spawn(executable, argumentsList, {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.ready = new Promise((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.ready.catch(() => {});
    this.readyTimer = setTimeout(
      () => this.fail(new Error("图库服务启动超时。")),
      30_000,
    );
    this.lines = createInterface({ input: this.child.stdout });
    this.lines.on("line", (line) => this.receive(line));
    this.child.stderr.on("data", () => {});
    this.child.stdin.on("error", (error) => this.fail(error));
    this.child.on("error", (error) => this.fail(error));
    this.child.on("exit", (code) => {
      this.exitCode = code;
      this.fail(
        new Error(
          this.closing
            ? "图库服务已退出。"
            : "图库服务已关闭，请重新打开应用。",
        ),
      );
    });
  }

  receive(line) {
    if (Buffer.byteLength(line, "utf8") > MAXIMUM_RESPONSE_BYTES) {
      this.fail(new Error("图库服务响应过大。"));
      return;
    }
    let message;
    try {
      message = JSON.parse(line.replace(/^\uFEFF/, ""));
    } catch {
      this.fail(new Error("图库服务返回了无效响应。"));
      return;
    }
    if (message.event) {
      if (message.event === "ready") {
        clearTimeout(this.readyTimer);
        this.state = message.data;
        this.resolveReady(message.data);
      } else if (
        message.event === "startup-error" ||
        message.event === "existing-instance"
      ) {
        const error = new Error(message.data || "MediaLibrary 已在运行。");
        error.code = message.event;
        this.fail(error);
      } else this.emit("event", message.event, message.data);
      return;
    }
    const request = this.pending.get(message.id);
    if (!request) return;
    clearTimeout(request.timer);
    this.pending.delete(message.id);
    if (typeof message.error === "string")
      request.reject(new Error(message.error));
    else request.resolve(message.result);
  }

  fail(error) {
    if (this.offlineError) return;
    this.offlineError = error;
    clearTimeout(this.readyTimer);
    this.rejectReady(error);
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    this.pending.clear();
    if (!this.closing) this.emit("offline", error);
  }

  async call(method, parameters = {}, timeout = this.timeout) {
    await this.ready;
    if (this.closing) throw new Error("应用正在退出，请等待当前操作完成。");
    if (this.offlineError) throw this.offlineError;
    if (
      !parameters ||
      typeof parameters !== "object" ||
      Array.isArray(parameters)
    )
      throw new Error("参数格式无效。");
    return this.send(method, parameters, timeout);
  }

  send(method, parameters, timeout) {
    if (this.pending.size >= 192)
      return Promise.reject(new Error("本机请求过多，请稍后重试。"));
    const id = randomUUID();
    const line = JSON.stringify({ id, method, params: parameters });
    if (Buffer.byteLength(line, "utf8") > MAXIMUM_REQUEST_BYTES)
      return Promise.reject(new Error("请求过大。"));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("操作响应超时。任务可能仍在运行，请查看整理记录。"));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(line + "\n", (error) => {
        if (error) this.fail(error);
      });
    });
  }

  close() {
    if (this.closing) return this.closing;
    this.closing = (async () => {
      if (
        !this.child.pid ||
        this.child.exitCode !== null ||
        this.child.signalCode !== null
      )
        return;
      const exited = new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this.child.off("exit", onExit);
          reject(new Error("图库服务仍在安全收尾，请稍后再次退出。"));
        }, 90_000);
        const onExit = (code) => {
          clearTimeout(timer);
          if (code === 0 || code === 3) resolve();
          else reject(new Error("图库服务退出异常，请检查整理记录。"));
        };
        this.child.once("exit", onExit);
      });
      if (this.offlineError) this.child.stdin.end();
      else {
        try {
          await this.send("shutdown", {}, 85_000);
        } catch (error) {
          this.child.stdin.end();
          await exited;
          if (this.exitCode !== 0 && this.exitCode !== 3) throw error;
        }
        this.child.stdin.end();
      }
      await exited;
      this.lines.close();
    })();
    this.closing.catch(() => {
      this.closing = null;
    });
    return this.closing;
  }
}

module.exports = { NativeClient, MAXIMUM_REQUEST_BYTES };
