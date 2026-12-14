import { useState, useRef } from "react";
import {
  Download,
  FolderOpen,
  LogOut,
  Upload,
  HardDrive,
  Palette,
  Database,
} from "lucide-react";
import { api } from "../../shared/bridge";
import { useEditState } from "../../shared/use-edit-state";
import { Button, Modal } from "../../shared/ui";
import { SwitchRow } from "../../cinna/Hub";
import { FeedbackSwitch } from "../../cinna/FeedbackSwitch";
import type { Settings } from "../../shared/types";
import packageInfo from "../../../package.json";

export function SettingsPage({
  settings,
  busy,
  readOnly,
  available,
  onSaved,
  onError,
}: {
  settings: Settings;
  busy: boolean;
  readOnly: boolean;
  available: boolean;
  onSaved: (s: Settings) => void;
  onError: (e: unknown) => void;
}) {
  const [status, setStatus] = useState("");
  const [restore, setRestore] = useState(false);
  const [saving, setSaving] = useState(false);
  const [path, setPath] = useState("");
  const writing = useRef(false);
  useEditState(() => ({
    pending: saving,
    unsaved: !!path,
    recoverable: false,
  }));
  async function guarded(fn: () => Promise<void>) {
    if (writing.current) return;
    writing.current = true;
    setSaving(true);
    setStatus("");
    try {
      await fn();
    } catch (e) {
      onError(e);
    } finally {
      setSaving(false);
      writing.current = false;
    }
  }
  async function save(patch: Partial<Settings>) {
    const next = await api<Settings>("settings.save", {
      ...settings,
      ...patch,
    });
    onSaved(next);
  }
  const pick = () =>
    guarded(async () => {
      const next = await api<string | null>("folder.pick");
      if (!next) return;
      if (
        settings.library &&
        settings.library.toLowerCase() !== next.toLowerCase()
      )
        setPath(next);
      else await save({ library: next });
    });
  return (
    <section className="settings-page feature-page">
      <div className="toolbar">
        <h1>设置</h1>
      </div>
      <div className="content-scroll">
        <div className="settings-layout">
          <section className="setting-group">
            <h2>
              <HardDrive />
              图库位置
            </h2>
            <div className="setting-line">
              <span className="library-location" title={settings.library}>
                {settings.library || "尚未选择图库"}
              </span>
              <Button
                disabled={saving || busy || readOnly}
                icon={<FolderOpen />}
                onClick={pick}
              >
                {settings.library ? "更换图库" : "选择图库"}
              </Button>
            </div>
          </section>
          <section className="setting-group">
            <h2>
              <Palette />
              外观与交互
            </h2>
            <div className="setting-line">
              <span>主题</span>
              <SwitchRow
                options={
                  [
                    ["system", "跟随系统"],
                    ["light", "浅色"],
                    ["dark", "深色"],
                  ] as const
                }
                value={settings.theme}
                label="主题"
                disabled={saving || busy}
                onChange={(theme) => void guarded(() => save({ theme }))}
              />
            </div>
            <div className="setting-line">
              <span>关闭窗口时</span>
              <SwitchRow
                options={
                  [
                    ["tray", "进入托盘"],
                    ["exit", "退出应用"],
                  ] as const
                }
                value={settings.closeToTray ? "tray" : "exit"}
                label="关闭窗口时"
                disabled={saving || busy}
                onChange={(v) =>
                  void guarded(() => save({ closeToTray: v === "tray" }))
                }
              />
            </div>
            <div className="setting-line">
              <span>交互音效</span>
              <FeedbackSwitch />
            </div>
          </section>
          <section className="setting-group">
            <h2>
              <Database />
              图库资料
            </h2>
            <div className="setting-line">
              <p>备份相册、标签和整理记录。原始照片与视频需单独备份。</p>
              <div className="actions">
                <Button
                  icon={<Download />}
                  disabled={!available || busy || saving}
                  onClick={() =>
                    void guarded(async () => {
                      if (await api<boolean>("catalog.backup"))
                        setStatus("备份已导出");
                    })
                  }
                >
                  导出备份
                </Button>
                <Button
                  icon={<Upload />}
                  disabled={!available || readOnly || busy || saving}
                  onClick={() => setRestore(true)}
                >
                  恢复备份
                </Button>
              </div>
            </div>
            {status && <span role="status">{status}</span>}
          </section>
          <div className="setting-line version-line">
            <span>MediaLibrary {packageInfo.version} · Cinna</span>
            <Button
              icon={<LogOut />}
              disabled={saving}
              onClick={() => api("window.exit").catch(onError)}
            >
              退出应用
            </Button>
          </div>
        </div>
      </div>
      <Modal
        open={!!path}
        title="切换图库？"
        okText="切换图库"
        cancelText="取消"
        onCancel={() => setPath("")}
        onOk={() =>
          guarded(async () => {
            await save({ library: path });
            setPath("");
          })
        }
      >
        <p className="break-path">{path}</p>
        <p>切换不会移动原文件。各图库的相册和整理记录单独保存。</p>
      </Modal>
      <Modal
        title="恢复图库资料"
        open={restore}
        onCancel={() => setRestore(false)}
        okText="选择备份"
        onOk={() =>
          guarded(async () => {
            const result = await api("catalog.restore");
            setRestore(false);
            if (result) setStatus("已恢复图库资料");
          })
        }
      >
        <p>将先备份当前资料。不会移动照片和视频原文件。</p>
      </Modal>
    </section>
  );
}
