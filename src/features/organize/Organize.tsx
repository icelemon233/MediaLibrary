import { useEffect, useRef, useState } from "react";
import {
  FolderOpen,
  ArrowRight,
  Check,
  GitMerge,
  Split,
  RefreshCw,
  RotateCcw,
  Play,
  ChevronLeft,
  ChevronRight,
  CheckCheck,
  History,
  Pencil,
} from "lucide-react";
import { api, mediaUrl } from "../../shared/bridge";
import { storedDraftState } from "../../shared/edit-state";
import { useEditState } from "../../shared/use-edit-state";
import {
  Button,
  Input,
  Select,
  Modal,
  Field,
  Empty,
  ErrorNotice,
} from "../../shared/ui";
import type {
  Plan,
  PlanGroup,
  PlanItem,
  EventTarget,
} from "../../shared/types";
import { bytes } from "../../shared/types";
import { groupDateInput, normalizeGroupDates } from "./group-dates";
const labels: Record<string, string> = {
  copy: "复制",
  move: "迁移",
  trash: "移入回收区",
  skip: "跳过重复",
  keep: "保留位置",
  pending: "待确认",
};
const statuses: Record<string, string> = {
  draft: "分组待确认",
  preparing: "生成预览",
  ready: "预览已生成",
  running: "正在执行",
  partial: "部分完成",
  complete: "已完成",
  cancelled: "已暂停",
  interrupted: "可恢复",
  undone: "已撤销",
  stale: "需重新扫描",
};
export function Organize({
  revision,
  awaitingImport = false,
  busy,
  readOnly,
  onError,
}: {
  revision: number;
  awaitingImport?: boolean;
  busy: boolean;
  readOnly: boolean;
  onError: (e: unknown) => void;
}) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const [adjusting, setAdjusting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const requestPending = useRef(false);
  const [plans, setPlans] = useState<Plan[]>([]),
    [eventTargets, setEventTargets] = useState<EventTarget[]>([]),
    [activeId, setActiveId] = useState<string | null>(null),
    [plan, setPlan] = useState<Plan | null>(null),
    [groups, setGroups] = useState<PlanGroup[]>([]),
    [groupId, setGroupId] = useState(""),
    [rows, setRows] = useState<PlanItem[]>([]),
    [total, setTotal] = useState(0),
    [offset, setOffset] = useState(0),
    [selected, setSelected] = useState<Set<string>>(new Set()),
    [groupSelection, setGroupSelection] = useState<Set<string>>(new Set()),
    [confirm, setConfirm] = useState(false),
    [undo, setUndo] = useState(false),
    [dateOpen, setDateOpen] = useState(false),
    [manualDate, setManualDate] = useState(""),
    [dateBasis, setDateBasis] = useState("manual"),
    [targetGroup, setTargetGroup] = useState(""),
    [error, setError] = useState<string | null>(null),
    [dirty, setDirty] = useState(false);
  const activePlan = useRef<{ id: string | null; snapshot: Plan | null }>({
    id: null,
    snapshot: null,
  });
  const loadRequest = useRef(0);
  useEditState(() => {
    const canRestore =
      !!activeId &&
      plan?.id === activeId &&
      activePlan.current.snapshot === plan &&
      ["draft", "ready", "preparing"].includes(plan.status);
    const stored = canRestore
      ? storedDraftState(
          dirty,
          localStorage,
          `plan-draft-${activeId}`,
          JSON.stringify({ revision: plan.revision, groups }),
        )
      : { unsaved: dirty, recoverable: false, pending: false };
    return {
      ...stored,
      pending: submitting,
      unsaved:
        stored.unsaved ||
        (dateOpen && (!!manualDate || dateBasis !== "manual")),
    };
  });
  const selectPlan = (id: string | null) => {
    if (activePlan.current.id === id) return;
    activePlan.current = { id, snapshot: null };
    setAdjusting(false);
    setActiveId(id);
    setPlan(null);
    setGroups([]);
    setGroupId("");
    setRows([]);
    setTotal(0);
    setOffset(0);
    setSelected(new Set());
    setGroupSelection(new Set());
    setTargetGroup("");
    setDirty(false);
    setError(null);
  };
  const editable =
    !readOnly &&
    plan &&
    ["draft", "ready", "preparing"].includes(plan.status) &&
    (plan.status !== "ready" || adjusting || dirty) &&
    !submitting &&
    !busy;
  const quickPreview = Boolean(
    plan?.status === "draft" &&
    !dirty &&
    groups.length > 0 &&
    groups.every(
      (g) =>
        !g.confirmed &&
        groupDateInput(g.start) &&
        (g.category !== "event" ||
          (g.name.trim() && groupDateInput(g.end) && g.start <= g.end)),
    ),
  );
  const canStart =
    !!plan &&
    !busy &&
    !submitting &&
    !readOnly &&
    !dirty &&
    !adjusting &&
    ["ready", "partial", "cancelled", "interrupted"].includes(plan.status);
  const mutableRows = rows.filter((item) => !item.preserveName);
  const canChangePlan = !busy && !submitting && !readOnly;
  const current = groups.find((g) => g.id === groupId);
  const load = async (id: string) => {
    const selection = activePlan.current;
    if (selection.id !== id) return;
    const request = ++loadRequest.current;
    selection.snapshot = null;
    let p: Plan;
    try {
      p = await api<Plan>("plan.get", { id });
    } catch (error) {
      if (activePlan.current === selection && request === loadRequest.current)
        throw error;
      return;
    }
    if (activePlan.current !== selection || request !== loadRequest.current)
      return;
    selection.snapshot = p;
    setPlan(p);
    const key = `plan-draft-${id}`;
    let restored = false;
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const draft = JSON.parse(raw) as {
          revision: number;
          groups: PlanGroup[];
        };
        if (
          draft.revision === p.revision &&
          ["draft", "ready", "preparing"].includes(p.status)
        ) {
          setGroups(draft.groups.map(normalizeGroupDates));
          setDirty(true);
          restored = true;
        } else localStorage.removeItem(key);
      }
    } catch {
      setError("无法读取暂存分组，已保留原草稿。");
    }
    if (!restored) {
      setGroups((p.groups || []).map(normalizeGroupDates));
      setDirty(false);
    }
    setGroupId((old) =>
      p.groups?.some((g) => g.id === old) ? old : p.groups?.[0]?.id || "",
    );
  };
  useEffect(() => {
    let current = true;
    const selection = activePlan.current;
    api<Plan[]>("plans.list")
      .then((result) => {
        if (!current) return;
        setPlans(result);
        if (
          !awaitingImport &&
          activePlan.current === selection &&
          !selection.id &&
          result.length
        )
          selectPlan(result[0].id);
      })
      .catch((error) => {
        if (current) onError(error);
      });
    api<EventTarget[]>("events.targets")
      .then((result) => {
        if (current) setEventTargets(result);
      })
      .catch((error) => {
        if (current) onError(error);
      });
    return () => {
      current = false;
    };
  }, [revision, onError, awaitingImport]);
  useEffect(() => {
    if (dirty && activeId && plan?.id === activeId) {
      try {
        localStorage.setItem(
          `plan-draft-${activeId}`,
          JSON.stringify({ revision: plan.revision, groups }),
        );
      } catch {
        setError("草稿暂存失败，请生成预览来保存分组调整。");
      }
    }
  }, [dirty, activeId, groups, plan?.id, plan?.revision]);
  useEffect(() => {
    if (activeId) {
      load(activeId).catch(onError);
      setOffset(0);
      setSelected(new Set());
    }
    return () => {
      loadRequest.current++;
    };
  }, [activeId, revision, onError]);
  useEffect(() => {
    if (
      !activeId ||
      !groupId ||
      !plan ||
      plan.id !== activeId ||
      !plan.groups?.some((group) => group.id === groupId)
    ) {
      setRows([]);
      setTotal(0);
      return;
    }
    const selection = activePlan.current;
    if (selection.snapshot !== plan) return;
    let current = true;
    api<{ items: PlanItem[]; total: number }>("plan.items", {
      id: activeId,
      groupId,
      offset,
    })
      .then((result) => {
        if (
          !current ||
          activePlan.current !== selection ||
          selection.snapshot !== plan
        )
          return;
        setRows(result.items);
        setTotal(result.total);
      })
      .catch((error) => {
        if (
          current &&
          activePlan.current === selection &&
          selection.snapshot === plan
        )
          onError(error);
      });
    return () => {
      current = false;
    };
  }, [activeId, groupId, offset, plan, onError]);
  const chooseSource = async () => {
    if (requestPending.current || !canChangePlan) return;
    requestPending.current = true;
    setSubmitting(true);
    try {
      const source = await api<string | null>("folder.pick");
      if (source) {
        await api("plan.create", { source, mode: "import" });
        selectPlan(null);
      }
    } catch (e) {
      onError(e);
    } finally {
      requestPending.current = false;
      setSubmitting(false);
    }
  };
  const migrate = async () => {
    if (requestPending.current || !canChangePlan) return;
    requestPending.current = true;
    setSubmitting(true);
    try {
      await api("plan.create", { mode: "migrate" });
      selectPlan(null);
    } catch (e) {
      onError(e);
    } finally {
      requestPending.current = false;
      setSubmitting(false);
    }
  };
  const change = (id: string, updates: Partial<PlanGroup>) => {
    setGroups((old) =>
      old.map((g) => (g.id === id ? { ...g, ...updates } : g)),
    );
    setDirty(true);
  };
  const save = async () => {
    if (activeId) await api("plan.save", { id: activeId, groups });
  };
  const mutate = async (command: string, args: Record<string, unknown>) => {
    const selection = activePlan.current;
    if (
      !activeId ||
      selection.id !== activeId ||
      !canChangePlan ||
      requestPending.current
    )
      return;
    requestPending.current = true;
    setSubmitting(true);
    try {
      await save();
      await api(command, { id: activeId, ...args });
      await load(activeId);
      if (activePlan.current === selection) {
        setSelected(new Set());
        setOffset(0);
      }
    } catch (e) {
      if (activePlan.current === selection) setError((e as Error).message);
    } finally {
      requestPending.current = false;
      setSubmitting(false);
    }
  };
  const prepare = async () => {
    const selection = activePlan.current;
    if (
      !activeId ||
      selection.id !== activeId ||
      !canChangePlan ||
      requestPending.current
    )
      return;
    requestPending.current = true;
    setSubmitting(true);
    try {
      setError(null);
      const reviewed = quickPreview
        ? groups.map((g) => ({ ...g, confirmed: true }))
        : groups;
      await api("plan.prepare", { id: activeId, groups: reviewed });
      if (activePlan.current === selection) {
        setGroups(reviewed);
        setAdjusting(false);
        setDirty(false);
        setSelected(new Set());
        setGroupSelection(new Set());
      }
    } catch (e) {
      if (activePlan.current === selection) setError((e as Error).message);
    } finally {
      requestPending.current = false;
      setSubmitting(false);
    }
  };
  const merge = () => {
    const chosen = groups.filter((g) => groupSelection.has(g.id));
    if (chosen.length < 2) return;
    if (new Set(chosen.map((g) => g.existingFolder).filter(Boolean)).size > 1) {
      setError("不同已有事件请使用图库迁移来合并。");
      return;
    }
    const first = chosen[0];
    const merged = {
      ...first,
      confirmed: false,
      start: chosen.map((g) => g.start).sort()[0],
      end: chosen
        .map((g) => g.end)
        .sort()
        .at(-1)!,
      fileIds: chosen.flatMap((g) => g.fileIds),
    };
    setGroups((old) =>
      old.flatMap((g) =>
        g.id === first.id ? [merged] : groupSelection.has(g.id) ? [] : [g],
      ),
    );
    setGroupId(first.id);
    setGroupSelection(new Set());
    setDirty(true);
  };
  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const execute = async () => {
    if (
      !canStart ||
      requestPending.current ||
      activeId !== plan?.id ||
      activePlan.current.snapshot !== plan
    )
      return;
    requestPending.current = true;
    setSubmitting(true);
    try {
      await api("plan.execute", {
        id: activeId,
        revision: plan!.revision,
        confirmed: true,
      });
      setConfirm(false);
    } catch (e) {
      onError(e);
    } finally {
      requestPending.current = false;
      setSubmitting(false);
    }
  };
  return (
    <section className="organize feature-page">
      <div className="toolbar">
        <h1>整理</h1>
        <div className="toolbar-spacer" />
        {plans.length > 0 && (
          <Button
            disabled={busy || submitting}
            icon={<History />}
            onClick={() => setHistoryOpen(true)}
          >
            整理记录
          </Button>
        )}
        <Button
          disabled={!canChangePlan}
          icon={<RefreshCw />}
          onClick={migrate}
        >
          迁移预览
        </Button>
        <Button
          variant={plan ? "secondary" : "primary"}
          disabled={!canChangePlan}
          icon={<FolderOpen />}
          onClick={chooseSource}
        >
          选择来源文件夹
        </Button>
      </div>
      <div className="organize-content">
        {!plan ? (
          <Empty>
            <FolderOpen size={40} />
            <p>
              {busy
                ? "正在准备整理计划"
                : plans.length
                  ? "选择一条整理记录"
                  : "选择来源文件夹，预览归档结果"}
            </p>
          </Empty>
        ) : (
          <div className="plan-workspace" data-plan-id={plan.id}>
            <div className="plan-summary">
              <div className="truncate" title={plan.source}>
                <b>
                  {plan.mode === "migrate"
                    ? "图库迁移"
                    : plan.source.split(/[\\/]/).at(-1)}
                </b>
                <span>
                  {statuses[plan.status] || plan.status} · {bytes(plan.bytes)}
                </span>
              </div>
              <div className="actions">
                {editable && (
                  <>
                    {!quickPreview &&
                      groups.length > 1 &&
                      groups.some(
                        (g) => !g.confirmed && groupDateInput(g.start),
                      ) && (
                        <Button
                          disabled={busy}
                          icon={<CheckCheck />}
                          onClick={() => {
                            setGroups((g) =>
                              g.map((x) => ({
                                ...x,
                                confirmed: !!groupDateInput(x.start),
                              })),
                            );
                            setDirty(true);
                          }}
                        >
                          确认已知日期
                        </Button>
                      )}
                    {adjusting && !dirty && (
                      <Button onClick={() => setAdjusting(false)}>
                        返回预览
                      </Button>
                    )}
                    {(!adjusting || dirty) && (
                      <Button
                        variant="primary"
                        disabled={busy || !groups.length}
                        onClick={prepare}
                      >
                        {quickPreview ? "确认分组并预览" : "生成预览"}
                      </Button>
                    )}
                  </>
                )}
                {plan.status === "ready" &&
                  !adjusting &&
                  !dirty &&
                  !readOnly && (
                    <Button
                      disabled={!canChangePlan}
                      icon={<Pencil />}
                      onClick={() => setAdjusting(true)}
                    >
                      编辑分组
                    </Button>
                  )}
                {["ready", "partial", "cancelled", "interrupted"].includes(
                  plan.status,
                ) &&
                  !dirty &&
                  !adjusting && (
                    <Button
                      variant="primary"
                      disabled={!canStart}
                      icon={<Play />}
                      onClick={() => setConfirm(true)}
                    >
                      {plan.status === "ready" ? "执行归档" : "继续执行"}
                    </Button>
                  )}
                {["complete", "partial", "cancelled", "interrupted"].includes(
                  plan.status,
                ) && (
                  <Button
                    disabled={busy || readOnly}
                    icon={<RotateCcw />}
                    onClick={() => setUndo(true)}
                  >
                    撤销
                  </Button>
                )}
              </div>
            </div>
            <div className="plan-counts">
              {Object.entries(plan.actions)
                .filter(([, n]) => n > 0)
                .map(([key, value]) => (
                  <span
                    key={key}
                    className={key === "pending" ? "warning-text" : ""}
                  >
                    {labels[key] || key} <b>{value}</b>
                  </span>
                ))}
              {dirty && <span>分组已调整，需重新生成预览</span>}
            </div>
            <ErrorNotice message={error} onClose={() => setError(null)} />
            {plan.errors && plan.errors.length > 0 && (
              <details className="scan-errors">
                <summary>扫描中有 {plan.errors.length} 项需要处理</summary>
                {plan.errors.map((e, i) => (
                  <p key={i}>{e}</p>
                ))}
              </details>
            )}
            <div className="plan-columns">
              {groups.length > 1 && (
                <div className="group-list">
                  <div className="group-tools">
                    <span>{groups.length} 个分组</span>
                    {editable && (
                      <Button
                        aria-label="合并选中分组"
                        icon={<GitMerge />}
                        disabled={!editable || groupSelection.size < 2}
                        onClick={merge}
                      />
                    )}
                  </div>
                  {groups.map((g) => (
                    <div
                      className={
                        "group-row" + (g.id === groupId ? " active" : "")
                      }
                      key={g.id}
                    >
                      {editable && (
                        <input
                          type="checkbox"
                          aria-label={"选择分组 " + g.name}
                          disabled={!editable}
                          checked={groupSelection.has(g.id)}
                          onChange={() =>
                            setGroupSelection((old) => {
                              const n = new Set(old);
                              if (n.has(g.id)) n.delete(g.id);
                              else n.add(g.id);
                              return n;
                            })
                          }
                        />
                      )}
                      <button
                        onClick={() => {
                          setTargetGroup("");
                          setGroupId(g.id);
                          setOffset(0);
                          setSelected(new Set());
                        }}
                      >
                        <span className="truncate">
                          {g.name || "未命名"}
                          {g.confirmed && <Check size={13} />}
                        </span>
                        <small>
                          {groupDateInput(g.start) || "日期待确认"} ·{" "}
                          {g.fileIds.length}
                        </small>
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div className="group-detail">
                {current && (
                  <>
                    {editable && (
                      <div className="group-form">
                        <Field label="归档类别">
                          <Select
                            aria-label="归档类别"
                            disabled={!editable}
                            value={current.category}
                            options={[
                              { value: "event", label: "事件" },
                              { value: "daily", label: "日常" },
                              { value: "screenshots", label: "截图" },
                              { value: "downloads", label: "下载图片" },
                            ]}
                            onChange={(v) =>
                              change(current.id, {
                                category: String(v) as PlanGroup["category"],
                                existingFolder: null,
                              })
                            }
                          />
                        </Field>
                        {current.category === "event" && (
                          <Field label="事件名称">
                            <Input
                              disabled={
                                !editable || current.category !== "event"
                              }
                              value={current.name}
                              onChange={(e) =>
                                change(current.id, { name: e.target.value })
                              }
                            />
                          </Field>
                        )}
                        {plan.mode === "import" &&
                          eventTargets.length > 0 &&
                          current.category === "event" && (
                            <Field label="并入已有事件">
                              <Select
                                aria-label="并入已有事件"
                                disabled={!editable}
                                value={current.existingFolder || "new"}
                                options={[
                                  { value: "new", label: "新建事件" },
                                  ...eventTargets.map((e) => ({
                                    value: e.folder,
                                    label: e.folder,
                                  })),
                                ]}
                                onChange={(value) => {
                                  const target = eventTargets.find(
                                    (e) => e.folder === value,
                                  );
                                  if (target) {
                                    const start =
                                      groupDateInput(current.start) &&
                                      current.start < target.start
                                        ? current.start
                                        : target.start;
                                    const end =
                                      current.end > target.end
                                        ? current.end
                                        : target.end;
                                    change(current.id, {
                                      existingFolder: target.folder,
                                      name: target.name,
                                      start,
                                      end,
                                    });
                                  } else
                                    change(current.id, {
                                      existingFolder: null,
                                    });
                                }}
                              />
                            </Field>
                          )}
                        <Field label="开始日期">
                          <Input
                            type="date"
                            disabled={!editable}
                            value={groupDateInput(current.start)}
                            onChange={(e) =>
                              change(current.id, {
                                start: groupDateInput(e.target.value),
                              })
                            }
                          />
                        </Field>
                        {current.category === "event" && (
                          <Field label="结束日期">
                            <Input
                              type="date"
                              disabled={!editable}
                              value={groupDateInput(current.end)}
                              onChange={(e) =>
                                change(current.id, {
                                  end: groupDateInput(e.target.value),
                                })
                              }
                            />
                          </Field>
                        )}
                        <label className="check-line">
                          <input
                            type="checkbox"
                            checked={current.confirmed}
                            disabled={!editable}
                            onChange={(e) =>
                              change(current.id, {
                                confirmed: e.target.checked,
                              })
                            }
                          />
                          确认这个分组
                        </label>
                      </div>
                    )}
                    {editable && selected.size > 0 && (
                      <div className="items-actions">
                        <span>
                          {selected.size
                            ? `已选 ${selected.size} 个文件`
                            : "关联文件会一起调整"}
                        </span>
                        <Button
                          icon={<Split />}
                          disabled={!selected.size}
                          onClick={() =>
                            mutate("plan.split", { fileIds: [...selected] })
                          }
                        >
                          另建分组
                        </Button>
                        <Button
                          disabled={!selected.size}
                          onClick={() =>
                            mutate("plan.detach", { fileIds: [...selected] })
                          }
                        >
                          解除关联
                        </Button>
                        {groups.length > 1 && (
                          <>
                            <Select
                              aria-label="移到分组"
                              placeholder="移到分组"
                              value={targetGroup}
                              options={groups
                                .filter((g) => g.id !== groupId)
                                .map((g) => ({
                                  value: g.id,
                                  label: g.name + " · " + g.start,
                                }))}
                              onChange={(v) => setTargetGroup(String(v))}
                            />
                            <Button
                              aria-label="移动选中项到分组"
                              icon={<ArrowRight />}
                              disabled={!selected.size || !targetGroup}
                              onClick={() =>
                                mutate("plan.move", {
                                  fileIds: [...selected],
                                  target: targetGroup,
                                })
                              }
                            />
                          </>
                        )}
                        <Button
                          disabled={!selected.size}
                          onClick={() => setDateOpen(true)}
                        >
                          指定日期
                        </Button>
                      </div>
                    )}
                    <div className="plan-items" data-editable={!!editable}>
                      <table>
                        <thead>
                          <tr>
                            <th>
                              <input
                                aria-label="选择本页文件"
                                type="checkbox"
                                disabled={!editable}
                                checked={
                                  mutableRows.length > 0 &&
                                  mutableRows.every((i) =>
                                    selected.has(i.file.id),
                                  )
                                }
                                onChange={(e) =>
                                  setSelected(
                                    e.target.checked
                                      ? new Set(
                                          mutableRows.map((i) => i.file.id),
                                        )
                                      : new Set(),
                                  )
                                }
                              />
                            </th>
                            <th>文件</th>
                            <th>拍摄时间</th>
                            <th>归档结果</th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((item) => (
                            <tr key={item.file.id}>
                              <td>
                                <input
                                  type="checkbox"
                                  aria-label={"选择 " + item.file.name}
                                  disabled={!editable || item.preserveName}
                                  checked={selected.has(item.file.id)}
                                  onChange={() => toggle(item.file.id)}
                                />
                              </td>
                              <td>
                                <div className="plan-file">
                                  <img
                                    src={mediaUrl("thumb", item.file.id)}
                                    alt=""
                                    loading="lazy"
                                    onError={(e) => {
                                      e.currentTarget.style.visibility =
                                        "hidden";
                                    }}
                                  />
                                  <div>
                                    <span title={item.file.path}>
                                      {item.file.name}
                                    </span>
                                    <small>
                                      {item.file.camera} ·{" "}
                                      {bytes(item.file.size)}
                                      {item.file.kind === "raw" ? " · RAW" : ""}
                                    </small>
                                  </div>
                                </div>
                              </td>
                              <td>
                                {item.file.capturedAt?.replace("T", " ") ||
                                  "待确认"}
                                {item.file.reviewReason && (
                                  <small className="warning-text">
                                    {item.file.reviewReason}
                                  </small>
                                )}
                              </td>
                              <td>
                                <span
                                  className={
                                    item.action === "pending"
                                      ? "warning-text"
                                      : ""
                                  }
                                >
                                  {labels[item.action]}
                                </span>
                                {item.destination && (
                                  <small title={item.destination}>
                                    {item.destination.replace(
                                      plan.library + "\\",
                                      "",
                                    )}
                                  </small>
                                )}
                                {item.reason && <small>{item.reason}</small>}
                                {editable &&
                                  plan.mode === "migrate" &&
                                  item.duplicateOf && (
                                    <button
                                      className="inline-action"
                                      onClick={() =>
                                        mutate("plan.keepDuplicate", {
                                          fileId: item.file.id,
                                        })
                                      }
                                    >
                                      保留这组
                                    </button>
                                  )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {total > 150 && (
                      <div className="pagination">
                        <span>{total} 个文件</span>
                        <Button
                          aria-label="上一页"
                          icon={<ChevronLeft />}
                          disabled={offset === 0}
                          onClick={() => setOffset((o) => Math.max(0, o - 150))}
                        />
                        <span>
                          {Math.floor(offset / 150) + 1} /{" "}
                          {Math.max(1, Math.ceil(total / 150))}
                        </span>
                        <Button
                          aria-label="下一页"
                          icon={<ChevronRight />}
                          disabled={offset + 150 >= total}
                          onClick={() => setOffset((o) => o + 150)}
                        />
                      </div>
                    )}
                  </>
                )}
                {!current && (
                  <Empty>
                    <FolderOpen />
                    <p>这个目录没有可整理的照片或视频</p>
                  </Empty>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
      <Modal
        title="整理记录"
        open={historyOpen}
        onCancel={() => setHistoryOpen(false)}
        footer={null}
      >
        <div className="plan-history">
          {plans.map((p) => (
            <button
              className={p.id === activeId ? "active" : ""}
              key={p.id}
              data-plan-id={p.id}
              onClick={() => {
                if (dirty && activeId) {
                  try {
                    if (
                      storedDraftState(
                        true,
                        localStorage,
                        "plan-draft-" + activeId,
                        JSON.stringify({ revision: plan?.revision, groups }),
                      ).unsaved
                    ) {
                      setError("请先保存当前分组");
                      setHistoryOpen(false);
                      return;
                    }
                  } catch {
                    setError("请先保存当前分组");
                    setHistoryOpen(false);
                    return;
                  }
                }
                selectPlan(p.id);
                setHistoryOpen(false);
              }}
            >
              <strong>
                {p.mode === "migrate"
                  ? "图库迁移"
                  : p.source.split(/[\\/]/).at(-1)}
              </strong>
              <span>
                {statuses[p.status] || p.status} · {p.count.toLocaleString()}{" "}
                个文件
              </span>
              <time>
                {new Date(p.createdAt).toLocaleString("zh-CN", {
                  month: "2-digit",
                  day: "2-digit",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </time>
            </button>
          ))}
        </div>
      </Modal>
      <Modal
        title="确认归档"
        open={confirm}
        onCancel={() => setConfirm(false)}
        onOk={execute}
        okText="执行归档"
        cancelText="返回预览"
      >
        <p className="break-path">{plan?.library}</p>
        <div className="confirmation-counts">
          {Object.entries(plan?.actions || {})
            .filter(([, n]) => n > 0)
            .map(([action, n]) => (
              <div key={action}>
                <span>{labels[action]}</span>
                <strong>{n}</strong>
              </div>
            ))}
        </div>
        {plan?.mode === "import" ? (
          (plan.actions.copy ?? 0) > 0 && (
            <p>文件会复制并校验，来源文件保留。</p>
          )
        ) : (
          <p>按预览移动和重命名现有文件，并保存恢复记录。</p>
        )}
        {(plan?.actions.pending ?? 0) > 0 && <p>待确认项目保留原位置。</p>}
      </Modal>
      <Modal
        title="撤销这次归档"
        open={undo}
        onCancel={() => setUndo(false)}
        okText="撤销归档"
        onOk={async () => {
          await api("plan.undo", { id: activeId });
          setUndo(false);
        }}
      >
        <p>
          恢复本次操作前的位置。之后被修改或占用的文件会保留，并列出需要处理的项目。
        </p>
      </Modal>
      <Modal
        title="指定拍摄日期"
        open={dateOpen}
        onCancel={() => setDateOpen(false)}
        okText="保存日期"
        onOk={async () => {
          if (dateBasis === "manual" && !manualDate) return;
          await mutate("plan.date", {
            fileIds: [...selected],
            date: manualDate,
            basis: dateBasis,
          });
          setDateOpen(false);
        }}
      >
        <Field label="时间依据">
          <Select
            aria-label="时间依据"
            value={dateBasis}
            options={[
              { value: "manual", label: "手动指定日期" },
              { value: "metadata", label: "采用文件元数据时间" },
              { value: "filename", label: "采用文件名时间" },
            ]}
            onChange={(value) => setDateBasis(String(value))}
          />
        </Field>
        {dateBasis === "manual" && (
          <Field label="日期">
            <Input
              type="date"
              value={manualDate}
              onChange={(e) => setManualDate(e.target.value)}
            />
          </Field>
        )}
        <p>所选关联组一起更新，原文件内的元数据保留。</p>
      </Modal>
    </section>
  );
}
