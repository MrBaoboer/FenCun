// SPDX-FileCopyrightText: 2026 MrBaoboer
// SPDX-License-Identifier: AGPL-3.0-only
// Additional terms under AGPL-3.0 §7 — see LICENSE.

"use client";
import { useState } from "react";
import { useStore } from "@/lib/store";
import { useApp } from "@/components/AppProvider";
import { dayFloor } from "@/lib/recommend";
import { dateKey, wearEntryFrom } from "@/lib/journal";
import { Eyebrow } from "@/components/ui";
import type { Context, Perfume } from "@/lib/types";

const OPTIONS: { key: "too_weak" | "perfect" | "too_strong" | "scene_mismatch"; label: string; done: string }[] = [
  { key: "too_weak", label: "淡了点", done: "记下了，下次多喷一点。" },
  { key: "perfect", label: "刚好", done: "记住了。下次同样的天气和场合，照这个来。" },
  { key: "too_strong", label: "太冲了", done: "记下了，下次少喷半下。" },
  { key: "scene_mismatch", label: "不合场合", done: "记下了。这类场合，下次先想到的不会是它。" },
];

// 环境归因：仅在真实高温天气下把"淡了"归因给天气（降级近似情境绝不冒充实时高温）
function envEatsLongevity(ctx: Context): boolean {
  if (ctx.approximate) return false;
  return ctx.feel === "hot_humid" || ctx.feel === "hot_dry" || ctx.tempC >= 28;
}

// 嗅觉适应归因：连着几天用同一瓶，最先失灵的是你自己的鼻子，不是这瓶香。
function recentlyRepeated(
  wearLog: { d: string; perfumeId: number }[],
  perfumeId: number,
  nowMs: number
): boolean {
  const day = 24 * 3600 * 1000;
  const keys = [0, 1, 2].map((i) => dateKey(nowMs - i * day));
  return wearLog.filter((e) => e.perfumeId === perfumeId && keys.includes(e.d)).length >= 2;
}

// 在模块级构造提交负载（不在组件渲染函数体内直接调用 Date.now，保持 React 19 纯度基线）
function buildFeedbackSubmission(
  perfume: Perfume,
  ctx: Context,
  wearLog: { d: string; perfumeId: number }[],
  o: (typeof OPTIONS)[number],
  sprays?: [number, number]
) {
  const now = Date.now();
  const adaptAttributed = o.key === "too_weak" && recentlyRepeated(wearLog, perfume.id, now);
  const envAttributed = o.key === "too_weak" && !adaptAttributed && envEatsLongevity(ctx);
  const tags: string[] = [];
  if (adaptAttributed) tags.push("adaptation_attributed");
  if (envAttributed) tags.push("env_attributed");
  const feedback = {
    perfumeId: perfume.id,
    at: now,
    context: {
      season: ctx.season,
      daypart: ctx.daypart,
      tempC: ctx.tempC,
      occasion: ctx.occasion,
      feel: ctx.feel,
      humidity: ctx.humidity,
    },
    rating: o.key,
    sprays,
    tags: tags.length ? tags : undefined,
  };
  const reply = adaptAttributed
    ? "这几天你一直在用它——你闻不到，旁边的人未必。明天换一瓶，隔两天再回来闻它。"
    : envAttributed
    ? "记下了。今天这天气本来就吃留香。"
    : o.done;
  return { feedback, wearEntry: wearEntryFrom(perfume, ctx, now), reply };
}

export function FeedbackBar({
  perfume,
  ctx,
  sprays,
}: {
  perfume: Perfume;
  ctx: Context;
  sprays?: [number, number];
}) {
  const perfumeId = perfume.id;
  const { nowMinute } = useApp();
  const addFeedback = useStore((s) => s.addFeedback);
  const markWorn = useStore((s) => s.markWorn);
  const logWear = useStore((s) => s.logWear);
  const todayFloor = dayFloor(nowMinute);
  // 当日去重：今天已经记过这瓶 → 收起提问，但允许点「改一下」纠正手滑
  const todayFb = useStore(
    (s) => s.feedbacks.find((f) => f.perfumeId === perfumeId && dayFloor(f.at) === todayFloor) ?? null
  );
  const wearLog = useStore((s) => s.wearLog);
  const [done, setDone] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);

  const handleSelect = (o: (typeof OPTIONS)[number]) => {
    const { feedback, wearEntry, reply } = buildFeedbackSubmission(perfume, ctx, wearLog, o, sprays);
    addFeedback(feedback);
    markWorn(perfumeId);
    logWear(wearEntry); // 反馈即穿过——今天这瓶落进香历
    setEditing(false);
    setDone(reply);
  };

  if (todayFb && !done && !editing) {
    const label = OPTIONS.find((x) => x.key === todayFb.rating)?.label;
    return (
      <div className="card flex items-center justify-between gap-3 px-5 py-4">
        <p className="serif text-[0.9rem] text-ink-faint">
          今天这瓶记了{label ? `「${label}」` : "一笔"}。明天见。
        </p>
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="shrink-0 py-1 text-[0.78rem] text-ink-faint underline-offset-4 hover:text-ink hover:underline"
        >
          改一下
        </button>
      </div>
    );
  }

  return (
    <div className="card px-5 py-4">
      {done ? (
        <div className="flex items-center justify-between gap-3">
          <p className="serif animate-fade-in text-[0.95rem] font-medium text-ink-soft">{done}</p>
          <button
            type="button"
            onClick={() => {
              setDone(null);
              setEditing(true);
            }}
            className="shrink-0 py-1 text-[0.78rem] text-ink-faint underline-offset-4 hover:text-ink hover:underline"
          >
            改一下
          </button>
        </div>
      ) : (
        <>
          <div className="flex items-center justify-between">
            <Eyebrow>今天，刚好吗</Eyebrow>
            {editing && (
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="text-[0.76rem] text-ink-faint hover:text-ink"
              >
                取消
              </button>
            )}
          </div>
          <div className="mt-3.5 grid grid-cols-2 gap-2.5">
            {OPTIONS.map((o) => (
              <button
                key={o.key}
                type="button"
                data-active={todayFb?.rating === o.key}
                onClick={() => handleSelect(o)}
                className="chip serif py-2.5 text-[0.9rem] hover:text-ink"
              >
                {o.label}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
