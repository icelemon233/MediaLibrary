import { useEffect, useState } from "react";
import { Plus, ArrowLeft, Images, Pencil, Trash2 } from "lucide-react";
import { api, mediaUrl } from "../../shared/bridge";
import { useEditState } from "../../shared/use-edit-state";
import { Button, Input, Modal, Field, Empty } from "../../shared/ui";
import { Gallery } from "./Gallery";
import type { Album, AlbumCard } from "../../shared/types";
export function Albums({
  revision,
  onChanged,
  onError,
}: {
  revision: number;
  onChanged: () => void;
  onError: (e: unknown) => void;
}) {
  const [albums, setAlbums] = useState<AlbumCard[]>([]),
    [pending, setPending] = useState(false),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [active, setActive] = useState<Album | null>(null),
    [edit, setEdit] = useState<Album | null>(null),
    [name, setName] = useState(""),
    [remove, setRemove] = useState<Album | null>(null);
  useEditState(() => ({
    unsaved: edit !== null && name !== edit.name,
    recoverable: false,
    pending,
  }));
  useEffect(() => {
    let live = true;
    api<AlbumCard[]>("albums.cards")
      .then((cards) => {
        if (!live) return;
        setAlbums(cards);
        setActive((old) =>
          old
            ? (cards.find((c) => c.album.id === old.id)?.album ?? null)
            : null,
        );
      })
      .catch((e) => {
        if (live) onError(e);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [revision]);
  return (
    <section className="albums feature-page">
      {active ? (
        <>
          <div className="album-heading">
            <Button icon={<ArrowLeft />} onClick={() => setActive(null)}>
              相册
            </Button>
            <h1>{active.name}</h1>
          </div>
          <Gallery
            collection="all"
            albumId={active.id}
            revision={revision}
            onChanged={onChanged}
            onError={onError}
          />
        </>
      ) : (
        <>
          <div className="toolbar">
            <h1>相册</h1>
            <div className="toolbar-spacer" />
            <Button
              variant="primary"
              icon={<Plus />}
              onClick={() => {
                setError("");
                setEdit({ id: "", name: "", assetIds: [] });
                setName("");
              }}
            >
              新建相册
            </Button>
          </div>
          <div className="album-grid">
            {albums.map(({ album, covers, count }) => (
              <div className="album-card" key={album.id}>
                <button onClick={() => setActive(album)}>
                  <span className="album-cover" data-count={covers.length}>
                    {covers.length ? (
                      covers.map((id) => (
                        <img
                          key={id}
                          loading="lazy"
                          src={mediaUrl("thumb", id)}
                          alt=""
                        />
                      ))
                    ) : (
                      <Images size={38} />
                    )}
                  </span>
                  <strong>{album.name}</strong>
                  <span>{count.toLocaleString()} 组</span>
                </button>
                <div className="actions">
                  <Button
                    aria-label={"重命名 " + album.name}
                    icon={<Pencil />}
                    onClick={() => {
                      setError("");
                      setEdit(album);
                      setName(album.name);
                    }}
                  />
                  <Button
                    aria-label={"删除相册 " + album.name}
                    icon={<Trash2 />}
                    onClick={() => setRemove(album)}
                  />
                </div>
              </div>
            ))}
            {loading ? (
              <Empty>正在读取相册…</Empty>
            ) : (
              !albums.length && (
                <Empty>
                  <Images size={42} />
                  <p>从图库选择照片，加入相册</p>
                </Empty>
              )
            )}
          </div>
        </>
      )}
      <Modal
        title={edit?.id ? "重命名相册" : "新建相册"}
        open={edit !== null}
        onCancel={() => setEdit(null)}
        okText="保存"
        onOk={async () => {
          if (!edit || pending) return;
          if (!name.trim()) {
            setError("请输入相册名称");
            return;
          }
          setPending(true);
          try {
            await api("albums.save", { ...edit, name: name.trim() });
            setEdit(null);
            onChanged();
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setPending(false);
          }
        }}
      >
        <Field label="名称">
          <Input
            autoFocus
            aria-label="相册名称"
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        {error && (
          <p className="warning-text" role="alert">
            {error}
          </p>
        )}
      </Modal>
      <Modal
        title="删除相册"
        open={remove !== null}
        onCancel={() => setRemove(null)}
        okText="删除相册"
        onOk={async () => {
          if (!remove || pending) return;
          setPending(true);
          try {
            await api("albums.delete", { id: remove.id });
            setRemove(null);
            onChanged();
          } catch (e) {
            onError(e);
          } finally {
            setPending(false);
          }
        }}
      >
        <p>删除“{remove?.name}”及其相册关联。原文件保留。</p>
      </Modal>
    </section>
  );
}
