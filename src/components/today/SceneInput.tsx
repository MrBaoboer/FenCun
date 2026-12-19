// SPDX-FileCopyrightText: 2026 MrBaoboer
// SPDX-License-Identifier: AGPL-3.0-only
// Additional terms under AGPL-3.0 §7 — see LICENSE.

"use client";
import { useState } from "react";
import { useStore } from "@/lib/store";

// 星形在 viewBox 里必须自身居中：原路径纵向占 y∈[3,17]（视觉中心 y=10），
// 而画布中心是 y=12——即使父容器 items-center，图标也会恒偏上 2/24 高度。
// 下移 2 个单位后 x、y 皆为 [5,19]，中心与画布中心重合，才真正与输入框文字垂直居中对齐。
function Sparkle() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" className="block shrink-0 self-center text-accent">
      <path d="M12 5l1.5 5.2L19 12l-5.5 1.8L12 19l-1.5-5.2L5 12l5.5-1.8L12 5Z" fill="currentColor" />
    </svg>
  );
}

export function SceneInput() {
  const scene = useStore((s) => s.scene);
  const setScene = useStore((s) => s.setScene);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch("/api/parse-intent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: t }),
      });
      const d = await r.json();
      // matched === false 只可能来自启发式兜底、且一条规则都没命中。
      // 那时它返回的 label 是**用户原话的回显**、occasion 被静默定成 casual——
      // 屏上却写着「氛寸读到 · <原话>」，把"我把你的话原样念了一遍"演成了"我读懂了"，
      // 而下面的推荐其实是按 casual 算的。回显不是理解，这种时候要照实说没读懂。
      if (d?.occasion && d?.label && d?.matched !== false) {
        setScene({
          occasion: d.occasion,
          formality: d.formality,
          intimacy: d.intimacy,
          avoid: d.avoid,
          tension: d.tension,
          duration: d.duration,
          meal: d.meal,
          fragranceFree: d.fragranceFree,
          riskNote: d.riskNote,
          label: d.label,
          // 与 parse-intent 的入参截断（120 字）、explain 的 clipped(120) 同一口径。
          // 三处对齐之前，超长的场景描述会让解释链在该场景存续期间每次都静默 400。
          rawText: t.slice(0, 120),
        });
        setText("");
      } else {
        // 解析没成不能悄悄咽下去——用户点了箭头、等完 loading，得知道发生了什么
        setErr("这句没读懂。换个说法试试，或直接点上面的场合。");
      }
    } catch {
      setErr("网络没跟上，再试一次。");
    }
    setBusy(false);
  }

  if (scene) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-md bg-brand-wash px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <Sparkle />
          <span className="serif truncate text-[0.85rem] text-ink">
            <span className="text-ink-faint">氛寸读到 · </span>
            <span className="font-semibold">{scene.label}</span>
          </span>
        </div>
        <button
          onClick={() => setScene(null)}
          className="shrink-0 text-[1.08rem] leading-none text-ink-faint hover:text-ink"
          aria-label="清除场景"
        >
          ×
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
    <form
      onSubmit={submit}
      aria-describedby={err ? "scene-input-err" : undefined}
      className="flex items-center gap-2 rounded-md border border-field px-3 py-2 focus-within:border-accent"
    >
      <Sparkle />
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="或直接说一句，如「第一次见投资人」"
        maxLength={120}
        className="serif w-full bg-transparent text-[0.85rem] text-ink placeholder:text-ink-faint"
      />
      <button
        type="submit"
        disabled={busy || !text.trim()}
        className="relative shrink-0 text-accent transition-opacity after:absolute after:left-1/2 after:top-1/2 after:h-11 after:w-11 after:-translate-x-1/2 after:-translate-y-1/2 after:content-[''] disabled:text-ink-faint disabled:opacity-50"
        aria-label="解析场景"
      >
        {busy ? (
          <span className="text-[0.8rem]">…</span>
        ) : (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
            <path d="M5 12h13M13 6l6 6-6 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </button>
    </form>
      {err && (
        <p id="scene-input-err" role="status" className="serif px-1 text-[0.8rem] text-warn">
          {err}
        </p>
      )}
    </div>
  );
}
