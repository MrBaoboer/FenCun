// SPDX-FileCopyrightText: 2026 MrBaoboer
// SPDX-License-Identifier: AGPL-3.0-only
// Additional terms under AGPL-3.0 §7 — see LICENSE.

"use client";
import { memo } from "react";
import { SILLAGE_WORD, durationShort, nameParts } from "@/lib/format";
import type { Perfume } from "@/lib/types";

export const ShelfCard = memo(function ShelfCard({
  p,
  dusty,
  wornCount = 0,
  onRemove,
  onOpen,
}: {
  p: Perfume;
  dusty?: boolean;
  wornCount?: number;
  onRemove: (id: number, primaryName: string) => void;
  onOpen: (id: number) => void;
}) {
  const np = nameParts(p);
  return (
    // 容器不再扮演 button（role="button" 内嵌真 <button> 是 a11y 反模式）：
    // 香名是真按钮，借 ::after 铺满整卡做点击区；删除钮以 z-10 浮在其上，两者互不嵌套
    <div className="card shelf-item relative flex flex-col p-4 transition-shadow hover:border-line-strong">
      {dusty && (
        <span className="eyebrow absolute right-3 top-3.5 !text-[0.68rem] !text-warn">很久没用</span>
      )}
      <button
        type="button"
        onClick={() => onOpen(p.id)}
        className={`w-full text-left after:absolute after:inset-0 after:content-[''] ${
          dusty ? "pr-14" : ""
        }`}
      >
        <span className={`block truncate text-[1.08rem] text-ink ${np.primaryIsZh ? "serif font-bold" : "disp font-semibold"}`}>
          {np.primary}
        </span>
      </button>
      <div className="mt-1 truncate text-[0.74rem] text-ink-faint">
        {np.secondary ? <span className="en-italic">{np.secondary}</span> : null}
        {np.secondary ? " · " : ""}
        {p.brandZh}
      </div>

      {/* 底栏拆成两行微排：375px 双列下原先把风格标签 + 扩散/留香 + 删除钮挤在一行，
          六张卡全员截断成「可能…」「大半…」「一整…」。错行后完整可读，并顺带呈现穿戴资产。 */}
      <div className="mt-auto flex items-end justify-between gap-2 border-t border-line pt-3 text-[0.7rem] text-ink-faint">
        <div className="flex min-w-0 flex-col gap-0.5 leading-snug">
          <div className="truncate">
            <span className="serif text-ink-soft">{p.styleTags[0]}</span>
            {wornCount > 0 && <span className="ml-1.5 text-ink-faint">· 穿 {wornCount} 次</span>}
          </div>
          <div className="disp truncate tracking-wide text-ink-faint">
            {SILLAGE_WORD[p.sillageTier]} · {durationShort(p.longevity)}
          </div>
        </div>
        <button
          type="button"
          onClick={() => onRemove(p.id, np.primary)}
          // 删除入口，热区补到 44——比导航更该给足：点错的代价是一瓶香水从柜里消失
          className="relative z-10 -m-2 -mr-3 flex h-11 w-11 shrink-0 items-center justify-center text-ink-faint opacity-50 transition-all hover:text-warn hover:opacity-100 focus:opacity-100"
          aria-label="移出香柜"
          title="移出香柜"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none">
            <path d="M6 7h12M9 7V5h6v2M8 7l1 12h6l1-12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
    </div>
  );
});
