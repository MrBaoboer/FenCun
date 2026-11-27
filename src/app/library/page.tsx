// SPDX-FileCopyrightText: 2026 MrBaoboer
// SPDX-License-Identifier: AGPL-3.0-only
// Additional terms under AGPL-3.0 §7 — see LICENSE.

"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useStore, type RemovedBundle } from "@/lib/store";
import { useApp } from "@/components/AppProvider";
import { useLibraryPerfumes, DUSTY_MS } from "@/lib/hooks";
import { Eyebrow, UndoToast } from "@/components/ui";
import { SearchAdd } from "@/components/library/SearchAdd";
import { ShelfCard } from "@/components/library/ShelfCard";
import { PerfumeCard } from "@/components/library/PerfumeCard";
import { shouldShowCatalogError } from "@/lib/catalog-state";

export default function LibraryPage() {
  const router = useRouter();
  const lib = useLibraryPerfumes();
  const userPerfumes = useStore((s) => s.userPerfumes);
  const removePerfume = useStore((s) => s.removePerfume);
  const restorePerfume = useStore((s) => s.restorePerfume);
  const setPickedId = useStore((s) => s.setPickedId);
  const hydrated = useStore((s) => s.hydrated);
  const { catalog, catalogError, retryCatalog, nowMinute } = useApp();
  const [detailId, setDetailId] = useState<number | null>(null);
  // 手动记录的香水（id < 0）删掉就搜不回来：不用突兀的原生 window.confirm，改用站内同款内联确认态
  const [confirmCustom, setConfirmCustom] = useState<{ id: number; name: string } | null>(null);

  // 撤销而非二次确认：给一条 8 秒的后悔路，既不打断也不至于失手清空。
  const [undoItem, setUndoItem] = useState<{ name: string; bundle: RemovedBundle } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (undoTimer.current) clearTimeout(undoTimer.current); }, []);

  const commitRemove = useCallback(
    (id: number, name: string) => {
      const bundle = removePerfume(id);
      setDetailId((cur) => (cur === id ? null : cur));
      setConfirmCustom(null);
      setUndoItem({ name, bundle });
      if (undoTimer.current) clearTimeout(undoTimer.current);
      undoTimer.current = setTimeout(() => setUndoItem(null), 8000);
    },
    [removePerfume]
  );

  const handleRemove = useCallback(
    (id: number, name: string) => {
      if (id < 0) {
        setConfirmCustom({ id, name });
        return;
      }
      commitRemove(id, name);
    },
    [commitRemove]
  );

  const handleOpen = useCallback((id: number) => setDetailId(id), []);
  const handleCloseDetail = useCallback(() => setDetailId(null), []);
  const handleWearToday = useCallback(
    (id: number) => {
      setPickedId(id);
      setDetailId(null);
      router.push("/");
    },
    [setPickedId, router]
  );
  const wornMap = useMemo(
    () => new Map(userPerfumes.map((u) => [u.perfumeId, u])),
    [userPerfumes]
  );

  return (
    <div className="flex flex-col gap-6">
      <header className="flex items-baseline justify-between border-b border-line pb-4">
        <div>
          <Eyebrow>香柜 · Shelf</Eyebrow>
          <h1 className="serif mt-1.5 text-[1.7rem] font-bold text-ink">我的香柜</h1>
        </div>
        <span className="disp text-[0.8rem] tracking-wide text-ink-faint">
          {!hydrated || (catalog === null && !catalogError)
            ? "—"
            : lib.length > 0
              ? `${lib.length} 瓶在柜`
              : "空"}
        </span>
      </header>

      <SearchAdd />

      {confirmCustom && (
        <div
          role="alert"
          className="animate-fade-in rounded-card border border-warn/40 bg-warn-wash px-4 py-3.5"
        >
          <p className="serif text-[0.88rem] leading-relaxed text-ink">
            「{confirmCustom.name}」是手动记的，移出后如果错过撤销就找不回来了。确定移出香柜？
          </p>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={() => commitRemove(confirmCustom.id, confirmCustom.name)}
              className="btn-primary flex-1 py-2 text-[0.82rem]"
            >
              确认移出
            </button>
            <button
              type="button"
              onClick={() => setConfirmCustom(null)}
              className="btn-ghost flex-1 py-2 text-[0.82rem]"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {!hydrated ? (
        <div className="grid grid-cols-2 gap-3">
          <div className="h-32 animate-pulse bg-sunken/50" />
          <div className="h-32 animate-pulse bg-sunken/50" />
        </div>
      ) : shouldShowCatalogError(catalogError, lib.length, userPerfumes.length) ? (
        // 与今日页同一条判据：看的是「有几瓶因此拿不出来」，不是「柜里有没有瓶」。
        // 扩展集与手动记录的香整条存在本机，目录挂了也一瓶不少。
        <div className="card px-6 py-12 text-center">
          <p className="serif text-[0.95rem] font-medium leading-relaxed text-ink-soft">
            {userPerfumes.length > lib.length
              ? `香水目录没加载出来，有 ${userPerfumes.length - lib.length} 瓶暂时取不出来。`
              : "香水目录没加载出来，现在搜不出结果。要记一瓶，用搜索框里的「手动记一瓶」。"}
          </p>
          <button onClick={retryCatalog} className="btn-primary mt-4 px-6 py-3 text-[0.9rem]">
            重新加载
          </button>
        </div>
      ) : catalog === null && !catalogError ? (
        // 目录还在加载：继续骨架屏——满柜用户在这个窗口期不该看到「香柜还空着」（那句话对他们是假的）
        <div className="grid grid-cols-2 gap-3">
          <div className="h-32 animate-pulse bg-sunken/50" />
          <div className="h-32 animate-pulse bg-sunken/50" />
        </div>
      ) : lib.length === 0 ? (
        <div className="card px-6 py-12 text-center">
          <p className="serif text-[0.95rem] font-medium leading-relaxed text-ink-soft">
            香柜还空着<br />
            在上面搜一搜你拥有的香水
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          {lib.map((p) => {
            const u = wornMap.get(p.id);
            const dusty = u
              ? u.lastWornAt
                ? nowMinute - u.lastWornAt > DUSTY_MS
                : nowMinute - u.addedAt > DUSTY_MS
              : false;
            return (
              <ShelfCard
                key={p.id}
                p={p}
                dusty={dusty}
                wornCount={u?.wornCount ?? 0}
                onRemove={handleRemove}
                onOpen={handleOpen}
              />
            );
          })}
        </div>
      )}

      <PerfumeCard
        p={lib.find((x) => x.id === detailId) ?? null}
        onClose={handleCloseDetail}
        onWearToday={handleWearToday}
      />

      {undoItem && (
        <UndoToast
          message={`已把「${undoItem.name}」移出香柜`}
          onUndo={() => {
            restorePerfume(undoItem.bundle);
            if (undoTimer.current) clearTimeout(undoTimer.current);
            setUndoItem(null);
          }}
        />
      )}
    </div>
  );
}
