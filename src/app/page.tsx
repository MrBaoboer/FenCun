// SPDX-FileCopyrightText: 2026 MrBaoboer
// SPDX-License-Identifier: AGPL-3.0-only
// Additional terms under AGPL-3.0 §7 — see LICENSE.

"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStore, type AdoptSnapshot } from "@/lib/store";
import { useApp } from "@/components/AppProvider";
import {
  useResolvedContext,
  useRecommendation,
  useLibraryPerfumes,
  useExplain,
  useNudges,
} from "@/lib/hooks";
import { alternativesFor } from "@/lib/recommend";
import { wearEntryFrom, dateKey } from "@/lib/journal";
import { nameParts, DISTANCE_LABEL } from "@/lib/format";
import { UndoToast } from "@/components/ui";
import { ContextBar } from "@/components/today/ContextBar";
import { NudgeCard } from "@/components/today/NudgeCard";
import { RecommendationCard } from "@/components/today/RecommendationCard";
import { AltList } from "@/components/today/AltList";
import { FeedbackBar } from "@/components/today/FeedbackBar";
import { ChangeBottleSheet } from "@/components/today/ChangeBottleSheet";
import { EmptyShelf } from "@/components/today/EmptyShelf";
import { shouldShowCatalogError } from "@/lib/catalog-state";

export default function TodayPage() {
  const ctx = useResolvedContext();
  const lib = useLibraryPerfumes();
  const rec = useRecommendation(ctx, lib);
  const userPerfumes = useStore((s) => s.userPerfumes);
  const wearLog = useStore((s) => s.wearLog);
  const pickedId = useStore((s) => s.pickedId);
  const setPickedId = useStore((s) => s.setPickedId);
  const markWorn = useStore((s) => s.markWorn);
  const snapshotAdopt = useStore((s) => s.snapshotAdopt);
  const undoAdopt = useStore((s) => s.undoAdopt);
  const logWear = useStore((s) => s.logWear);
  const recordSwap = useStore((s) => s.recordSwap);
  const recordDustyAdopt = useStore((s) => s.recordDustyAdopt);
  const hydrated = useStore((s) => s.hydrated);
  const { catalog, catalogError, retryCatalog, nowMinute } = useApp();

  const selectedId = pickedId;
  const setSelectedId = setPickedId;
  const [sheetOpen, setSheetOpen] = useState(false);
  // 一串快照，不是一张：「想比三瓶用法」正是这条撤销存在的理由，
  // 而连续采纳时只留最后一张，撤销就只回滚最后那一瓶——前两瓶的穿戴计数、
  // 香历与隐式差评照样留着。撤销掉一部分比不撤销更难解释。
  const [undoAdoptItem, setUndoAdoptItem] = useState<{
    name: string;
    count: number;
    snaps: AdoptSnapshot[];
    prevSelectedId: number | null;
  } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (undoTimer.current) clearTimeout(undoTimer.current); }, []);

  // 直接从 rec.ranked 取当前展示瓶（rec.ranked 已按同一份 ctx/bias 为柜内每瓶算过 ScoredPick，
  // 零重复 aggregateBias 与 buildPick）。
  const activePick = useMemo(() => {
    if (!rec) return null;
    if (selectedId != null) {
      const hit = rec.ranked.find((r) => r.perfume.id === selectedId);
      if (hit) return hit;
    }
    return rec.primary;
  }, [selectedId, rec]);

  const isSelected = !!(
    selectedId != null &&
    activePick &&
    rec?.primary &&
    activePick.perfume.id !== rec.primary.perfume.id
  );

  // 备选列表随当前展示瓶重算，复用 recommend.ts 的 avoid 滤网（换瓶后也不许混进「今天不建议」）
  const altsToShow = useMemo(
    () => (rec ? alternativesFor(rec, activePick, isSelected) : []),
    [rec, isSelected, activePick]
  );

  const todayKey = dateKey(nowMinute);
  const wornToday = !!(
    activePick && wearLog.some((e) => e.d === todayKey && e.perfumeId === activePick.perfume.id)
  );

  const primaryId = rec?.primary?.perfume.id ?? null;
  // 采纳一瓶（认可主推 / 换香 / 翻出吃灰瓶）→ 记穿戴 + 香历落账 + 打点证伪指标；
  // 把主推换掉同时记一笔"隐式差评"（分数说它行、你说它不行——7 天内两次就让它让位）
  const adopt = useCallback(
    (id: number, kind: "primary" | "swap" | "dusty") => {
      const snap = ctx ? snapshotAdopt(id, dateKey(Date.now())) : null;
      if (kind !== "primary") setSelectedId(id);
      markWorn(id);
      const p = lib.find((x) => x.id === id);
      if (p && ctx) logWear(wearEntryFrom(p, ctx));
      if (kind === "dusty") recordDustyAdopt();
      else if (kind === "swap" && primaryId != null && id !== primaryId)
        recordSwap(primaryId);
      if (snap && p) {
        setUndoAdoptItem((prev) => ({
          name: nameParts(p).primary,
          count: (prev?.count ?? 0) + 1,
          // 追加而不是覆盖；prevSelectedId 保留这一串开始之前的那个
          snaps: [...(prev?.snaps ?? []), snap],
          prevSelectedId: prev?.prevSelectedId ?? selectedId,
        }));
        if (undoTimer.current) clearTimeout(undoTimer.current);
        undoTimer.current = setTimeout(() => setUndoAdoptItem(null), 8000);
      }
    },
    [ctx, lib, logWear, markWorn, primaryId, recordDustyAdopt, recordSwap, selectedId, setSelectedId, snapshotAdopt]
  );

  const activeId = activePick?.perfume.id ?? null;
  const handleAdoptPrimary = useCallback(() => {
    if (activeId != null) adopt(activeId, "primary");
  }, [activeId, adopt]);
  const handleOpenSheet = useCallback(() => setSheetOpen(true), []);
  const handleCloseSheet = useCallback(() => setSheetOpen(false), []);
  const handleReset = useCallback(() => setSelectedId(null), [setSelectedId]);
  const handlePickAlt = useCallback((id: number) => adopt(id, "swap"), [adopt]);

  // 换瓶弹层与「也可以考虑」必须给同一瓶报同一个社交距离档。
  // rec.ranked 已经为柜里每一瓶算过 ScoredPick，直接复用，不再多算一遍、也不会算出第二个答案。
  const tierById = useMemo(
    () => new Map(rec?.ranked.map((r) => [r.perfume.id, r.usage.socialDistance] as const) ?? []),
    [rec]
  );

  const explain = useExplain(activePick, ctx);
  const nudges = useNudges(ctx, rec, lib);
  // 首屏层级治理：两张钩子同时出现时，预警（翻车风险）优先留在主推上方，
  // 吃灰提醒下移至主推卡之后，避免移动端「今日之选」整体被顶出首屏折叠线。
  const weatherNudge = nudges.find((n) => n.kind === "weather") ?? null;
  const dustyNudge = nudges.find((n) => n.kind === "dusty") ?? null;
  const topNudge = weatherNudge ?? dustyNudge;
  const belowNudge = weatherNudge ? dustyNudge : null;
  const topNudgeKind = topNudge?.kind;
  const belowNudgeKind = belowNudge?.kind;
  const handlePickTopNudge = useCallback(
    (id: number) => adopt(id, topNudgeKind === "dusty" ? "dusty" : "swap"),
    [adopt, topNudgeKind]
  );
  const handlePickBelowNudge = useCallback(
    (id: number) => adopt(id, belowNudgeKind === "dusty" ? "dusty" : "swap"),
    [adopt, belowNudgeKind]
  );

  return (
    <div className="flex flex-col gap-5">
      {/* 今日页的视觉开头是情境条（问候语随天气变），设计上刻意没有页面标题。
          但"没有 h1"对屏幕阅读器和搜索引擎都是缺一个入口——首页此前全站唯一的标题层级是一个 h3。
          用视觉隐藏的 h1 补上语义，不动已经立住的版面。 */}
      <h1 className="sr-only">今日 · 从你的香柜里挑一瓶</h1>
      <ContextBar ctx={ctx} />

      {hydrated && lib.length > 0 && ctx && topNudge && (
        <NudgeCard nudge={topNudge} onPick={handlePickTopNudge} />
      )}

      {!hydrated ? (
        <div className="h-56 animate-pulse bg-sunken/50" />
      ) : shouldShowCatalogError(catalogError, lib.length, userPerfumes.length) ? (
        <CatalogError count={userPerfumes.length - lib.length} onRetry={retryCatalog} />
      ) : catalog === null && !catalogError ? (
        <div className="h-56 animate-pulse bg-sunken/50" />
      ) : lib.length === 0 ? (
        <EmptyShelf />
      ) : !ctx ? (
        <p className="serif px-1 text-[0.82rem] leading-relaxed text-ink-faint">
          等天气到位，就从你的香柜里挑一瓶。
        </p>
      ) : activePick ? (
        <>
          {ctx.approximate && (
            <p className="serif px-1 text-[0.82rem] leading-relaxed text-ink-faint">
              这条推荐先按季节和时段来。
            </p>
          )}
          <RecommendationCard
            pick={activePick}
            ctx={ctx}
            isSelected={isSelected}
            wornToday={wornToday}
            libCount={lib.length}
            explainText={explain.text}
            explainLoading={explain.loading}
            explainSource={explain.source}
            onAdoptPrimary={handleAdoptPrimary}
            onChangeBottle={handleOpenSheet}
            onReset={handleReset}
            allAvoid={rec?.allAvoid ?? false}
          />
          {belowNudge && <NudgeCard nudge={belowNudge} onPick={handlePickBelowNudge} />}
          {/* 无香场合建议的是"今天不用"——既不该给备选（换哪瓶都一样不该用），
              也不该问「今天，刚好吗」（今天根本没喷，这个问题不成立） */}
          {activePick.usage.sprays[1] > 0 && (
            <>
              <AltList alts={altsToShow} base={activePick.perfume} onPick={handlePickAlt} />
              <FeedbackBar
                key={activePick.perfume.id}
                perfume={activePick.perfume}
                ctx={ctx}
                sprays={activePick.usage.sprays}
              />
            </>
          )}
        </>
      ) : null}

      {/* 换场合 / 换瓶 / 点备选之后，h2 香名、喷量、社交距离、留香整块换掉，
          此前对读屏用户全程静默——而这三项正是产品的全部输出。
          只播报规则算出来的档位与区间（不触反伪精确），不把整块包成 live region：
          那里面有 details 折叠、证据条与香调条，任何一次重渲染都会被整段重播。 */}
      <p role="status" aria-live="polite" className="sr-only">
        {activePick
          ? `${nameParts(activePick.perfume).primary}｜${activePick.usage.spraysLabel}｜${DISTANCE_LABEL[activePick.usage.socialDistance]}`
          : ""}
      </p>

      {undoAdoptItem && (
        <UndoToast
          message={
            undoAdoptItem.count > 1
              ? `已把「${undoAdoptItem.name}」等 ${undoAdoptItem.count} 瓶记进今天的香历`
              : `已把「${undoAdoptItem.name}」记进今天的香历`
          }
          onUndo={() => {
            undoAdopt(undoAdoptItem.snaps);
            setSelectedId(undoAdoptItem.prevSelectedId);
            if (undoTimer.current) clearTimeout(undoTimer.current);
            setUndoAdoptItem(null);
          }}
        />
      )}

      <ChangeBottleSheet
        open={sheetOpen}
        onClose={handleCloseSheet}
        perfumes={lib}
        tierById={tierById}
        currentId={activePick?.perfume.id ?? null}
        onSelect={handlePickAlt}
      />
    </div>
  );
}

// 目录（1.6MB JSON）加载失败、且确有瓶子因此拿不出来 → 明确告知"数据没丢 + 重试"，绝不把满柜误显示成空柜
function CatalogError({ count, onRetry }: { count: number; onRetry: () => void }) {
  return (
    <div className="card animate-fade-up flex flex-col items-center gap-5 px-6 py-12 text-center">
      <div>
        <h3 className="serif text-[1.3rem] font-bold text-ink">香水目录没加载出来</h3>
        {/* 空柜访客与满柜用户要说不同的话：前者没有"瓶"可丢，他需要的是那条不依赖目录的出口。 */}
        <p className="serif mx-auto mt-2.5 max-w-xs text-[0.9rem] leading-relaxed text-ink-soft">
          {count > 0 ? (
            <>有 {count} 瓶暂时取不出来，它们都还在。</>
          ) : (
            <>现在搜什么都查不到。也可以到香柜里「手动记一瓶」。</>
          )}
        </p>
      </div>
      <button onClick={onRetry} className="btn-primary px-6 py-3 text-[0.9rem]">
        重新加载
      </button>
    </div>
  );
}
