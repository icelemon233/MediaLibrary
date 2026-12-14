import { useEffect, useState } from "react";
import { RotateCcw, Trash2 } from "lucide-react";
import { api, mediaUrl } from "../../shared/bridge";
import { Button, Input, Modal, Empty } from "../../shared/ui";
import type { Asset, CatalogPage } from "../../shared/types";
import { bytes } from "../../shared/types";
export function Trash({
  revision,
  busy,
  readOnly,
  onError,
}: {
  revision: number;
  busy: boolean;
  readOnly: boolean;
  onError: (e: unknown) => void;
}) {
  const [files, setFiles] = useState<Asset[]>([]),
    [loading, setLoading] = useState(true),
    [sending, setSending] = useState(false),
    [total, setTotal] = useState(0),
    [offset, setOffset] = useState(0),
    [purge, setPurge] = useState<Asset | null>(null),
    [text, setText] = useState("");
  useEffect(() => {
    let active = true;
    setLoading(true);
    api<CatalogPage>("catalog.query", {
      collection: "trash",
      offset,
      limit: 100,
    })
      .then((p) => {
        if (!active) return;
        if (offset > 0 && offset >= p.total) {
          setOffset(
            Math.max(0, Math.floor(Math.max(0, p.total - 1) / 100) * 100),
          );
          return;
        }
        setFiles(p.items);
        setTotal(p.total);
      })
      .catch((e) => {
        if (active) onError(e);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [revision, offset, onError]);
  return (
    <section className="feature-page">
      <div className="toolbar">
        <h1>回收站</h1>
      </div>
      <div className="content-scroll">
        {loading && !files.length ? (
          <Empty>正在读取回收站…</Empty>
        ) : !files.length ? (
          <Empty>
            <Trash2 size={40} />
            <p>回收站为空</p>
          </Empty>
        ) : (
          <table className="trash-table">
            <thead>
              <tr>
                <th>文件</th>
                <th>大小</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {files.map((file) => (
                <tr key={file.id}>
                  <td>
                    <div className="plan-file">
                      <img src={mediaUrl("thumb", file.coverId)} alt="" />
                      <div>
                        <span>
                          {file.files[0].originalPath.split(/[\\/]/).at(-1)}
                        </span>
                        <small
                          title={file.files
                            .map((f) => f.originalPath)
                            .join("\n")}
                        >
                          {file.files.length} 个关联文件
                        </small>
                      </div>
                    </div>
                  </td>
                  <td>{bytes(file.files.reduce((n, f) => n + f.size, 0))}</td>
                  <td>
                    <div className="actions">
                      <Button
                        disabled={busy || readOnly}
                        icon={<RotateCcw />}
                        onClick={() =>
                          api("trash.restore", {
                            fileId: file.files[0].id,
                          }).catch(onError)
                        }
                      >
                        恢复
                      </Button>
                      <Button
                        disabled={busy || readOnly}
                        variant="danger"
                        icon={<Trash2 />}
                        onClick={() => {
                          setPurge(file);
                          setText("");
                        }}
                      >
                        永久删除
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {total > 100 && (
          <div className="pagination">
            <Button
              disabled={offset === 0}
              onClick={() => setOffset((o) => Math.max(0, o - 100))}
            >
              上一页
            </Button>
            <span>
              {offset + 1} — {Math.min(offset + 100, total)} / {total}
            </span>
            <Button
              disabled={offset + 100 >= total}
              onClick={() => setOffset((o) => o + 100)}
            >
              下一页
            </Button>
          </div>
        )}
      </div>
      <Modal
        title="永久删除文件"
        open={purge !== null}
        onCancel={() => setPurge(null)}
        footer={
          <div className="actions">
            <Button onClick={() => setPurge(null)}>取消</Button>
            <Button
              variant="danger"
              disabled={text !== "永久删除" || sending || busy || readOnly}
              onClick={async () => {
                if (!purge || sending || busy || readOnly) return;
                setSending(true);
                try {
                  await api("trash.purge", {
                    fileIds: purge!.files.map((f) => f.id),
                    confirmation: text,
                  });
                  setPurge(null);
                } catch (e) {
                  onError(e);
                } finally {
                  setSending(false);
                }
              }}
            >
              永久删除
            </Button>
          </div>
        }
      >
        <p>永久删除这组中的 {purge?.files.length} 个文件。</p>
        <ul>
          {purge?.files.map((file) => (
            <li key={file.id}>{file.originalPath.split(/[\\/]/).at(-1)}</li>
          ))}
        </ul>
        <Input
          aria-label="输入永久删除确认"
          placeholder="输入“永久删除”确认"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </Modal>
    </section>
  );
}
