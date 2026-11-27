// SPDX-FileCopyrightText: 2026 MrBaoboer
// SPDX-License-Identifier: AGPL-3.0-only
// Additional terms under AGPL-3.0 §7 — see LICENSE.

"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useApp } from "@/components/AppProvider";
import { useStore } from "./store";
import { seasonFromDateTemp, feelFromWeather, daypartFromHour } from "./season";
import { recommend, aggregateBias, dayFloor } from "./recommend";
import { pickNudges, type Nudge } from "./nudges";
import { DISTANCE_LABEL } from "./format";
import { TtlCache } from "./ttl-cache";
import type { Context, Perfume, ScoredPick } from "./types";

// Nudge 的类型与计算都在 lib/nudges.ts。这里转出，免得消费方为一个类型跨两个文件。
export type { Nudge } from "./nudges";
export { DUSTY_MS } from "./nudges";

type RecResult = ReturnType<typeof recommend>;

// 实时情境（天气 + 季节/体感/时段 + 场景）
export function useResolvedContext(): Context | null {
  const { weather, locState, nowMinute } = useApp();
  const occasion = useStore((s) => s.occasion);
  const scene = useStore((s) => s.scene);
  return useMemo(() => {
    // 用 AppProvider 的分钟级节拍作时钟源：长开标签页跨时段/跨午夜时，daypart/季节/问候随之刷新
    const now = new Date(nowMinute);
    // 场景补丁（自然语言优先于 chip）
    const sceneFields = {
      occasion: scene?.occasion ?? occasion,
      formality: scene?.formality,
      intimacy: scene?.intimacy,
      avoid: scene?.avoid,
      tension: scene?.tension,
      duration: scene?.duration,
      meal: scene?.meal,
      fragranceFree: scene?.fragranceFree,
      riskNote: scene?.riskNote,
      sceneLabel: scene?.label,
      rawText: scene?.rawText,
    };
    if (weather) {
      return {
        tempC: weather.tempC,
        humidity: weather.humidity,
        windSpeed: weather.windSpeed,
        weatherText: weather.text,
        city: weather.city,
        feel: feelFromWeather(weather.tempC, weather.humidity),
        daypart: daypartFromHour(now.getHours()),
        season: seasonFromDateTemp(now, weather.tempC),
        ...sceneFields,
        approximate: weather.approximate,
      };
    }
    // 拿不到天气（拒绝定位/失败）→ 季节+时段降级情境，仍能推荐（不再死路）；still locating 时返回 null
    if (locState === "denied" || locState === "error") {
      const season = seasonFromDateTemp(now, null);
      const seasonalTemp = season === "summer" ? 27 : season === "winter" ? 6 : season === "spring" ? 18 : 16;
      return {
        // 季节代表温度：feel 保持 mild（不触发闷热/寒凉的强规则），但盛夏/隆冬的代表温度会让
        // 天气乘子按 mild 段梯度产生 ±5% 的季节性倾斜（夏奖清爽、冬奖暖香）——这是刻意保留的行为：
        // 降级时我们确实知道季节；不冒充的是"实时天气"（approximate 态不弹天气预警、不调 LLM）
        tempC: seasonalTemp,
        humidity: 50,
        windSpeed: 0,
        weatherText: "",
        city: "",
        feel: "mild",
        daypart: daypartFromHour(now.getHours()),
        season,
        ...sceneFields,
        approximate: true,
      };
    }
    return null;
  }, [weather, locState, occasion, scene, nowMinute]);
}

// 用户库内的香水对象：主目录 ∪ 扩展集快照 ∪ 手动记录（三层数据分层，柜里的每一瓶都能被找到）。
// 直接复用 AppProvider 一次性建好的 catalogById，不再在每次调用时重建 1500 项的 Map。
export function useLibraryPerfumes(): Perfume[] {
  const { catalogById } = useApp();
  const userPerfumes = useStore((s) => s.userPerfumes);
  const extPerfumes = useStore((s) => s.extPerfumes);
  const customPerfumes = useStore((s) => s.customPerfumes);
  return useMemo(() => {
    const extraById =
      extPerfumes.length > 0 || customPerfumes.length > 0
        ? new Map<number, Perfume>([
            ...extPerfumes.map((p) => [p.id, p] as const),
            ...customPerfumes.map((p) => [p.id, p] as const),
          ])
        : null;
    const out: Perfume[] = [];
    for (const u of userPerfumes) {
      const hit = catalogById.get(u.perfumeId) ?? extraById?.get(u.perfumeId);
      if (hit) out.push(hit);
    }
    return out;
  }, [catalogById, userPerfumes, extPerfumes, customPerfumes]);
}

// 推荐
export function useRecommendation(ctx: Context | null, precomputedLib?: Perfume[]) {
  const fallbackLib = useLibraryPerfumes();
  const lib = precomputedLib ?? fallbackLib;
  const feedbacks = useStore((s) => s.feedbacks);
  const userPerfumes = useStore((s) => s.userPerfumes);
  const swapAways = useStore((s) => s.swapAways);
  const { nowMinute } = useApp();
  return useMemo(() => {
    if (!ctx || lib.length === 0) return null;
    // 复用 AppProvider 时钟节拍：跨午夜时 daySeed 与轮换新鲜度自动刷新，同时保持渲染纯度
    const now = nowMinute;
    const bias = aggregateBias(feedbacks, now);
    // 本地日历日做轮换种子：跨天在本地零点切换，而不是 UTC 零点（北京早上 8 点）——
    // "今日推荐"不能在"今天"进行到 1/3 时换答案
    const daySeed = Math.floor(dayFloor(now) / (24 * 3600 * 1000));
    const lastWornAt = new Map(
      userPerfumes.filter((u) => u.lastWornAt != null).map((u) => [u.perfumeId, u.lastWornAt!])
    );
    const swapMap = new Map(Object.entries(swapAways).map(([k, v]) => [Number(k), v]));
    return recommend(lib, ctx, bias, { daySeed, lastWornAt, swapAways: swapMap, now });
  }, [lib, ctx, feedbacks, userPerfumes, swapAways, nowMinute]);
}


// 发现型钩子：吃灰提醒(S5) + 天气突变预警(S4)——传播主线。
// 计算本身在 lib/nudges.ts（纯函数、now 是入参、可单测），这里只做订阅与记忆化。
export function useNudges(ctx: Context | null, rec: RecResult | null, precomputedLib?: Perfume[]): Nudge[] {
  const fallbackLib = useLibraryPerfumes();
  const lib = precomputedLib ?? fallbackLib;
  const userPerfumes = useStore((s) => s.userPerfumes);
  const feedbacks = useStore((s) => s.feedbacks);
  const { nowMinute } = useApp();

  return useMemo(
    () => (ctx && rec ? pickNudges({ lib, userPerfumes, feedbacks, ctx, rec, now: nowMinute }) : []),
    [ctx, rec, lib, userPerfumes, feedbacks, nowMinute]
  );
}

// 客户端解释缓存（有界 LRU + 6 小时 TTL，跨组件/重渲染持久且防止长开标签页内存增长）——
// 仅缓存真正的 deepseek 结果，瞬时降级（限流/超时落到 template）不锁死缓存。
const explainCache = new TtlCache<{ text: string; source: "deepseek" }>(6 * 60 * 60 * 1000, 200);

/** 构造 /api/explain 的稳定缓存键：凡是会进请求体且影响正文措辞的字段都在键里 */
export function buildExplainKey(pick: ScoredPick, ctx: Context): string {
  return [
    pick.perfume.id,
    ctx.city,
    ctx.occasion,
    Math.round(ctx.tempC),
    ctx.weatherText,
    ctx.feel,
    ctx.daypart,
    pick.verdict,
    ctx.sceneLabel ?? "",
    ctx.rawText ?? "",
    pick.usage.spraysLabel,
    pick.usage.placement.join(","),
    pick.usage.note ?? "",
    pick.risks[0] ?? "",
  ].join("|");
}

// DeepSeek 解释（防抖 + 缓存 + AbortController 取消在途请求）
export function useExplain(pick: ScoredPick | null, ctx: Context | null) {
  const [remote, setRemote] = useState<{
    key: string;
    text: string;
    source: "deepseek" | "template";
  } | null>(null);
  const reqId = useRef(0);

  const key = pick && ctx ? buildExplainKey(pick, ctx) : "";

  // 同步可决定的四条分支在渲染期直接派生（无香 / 无天气降级 / 命中缓存 / 已有远端结果），
  // 不在 effect 里同步 setState，既消除了级联重渲染，也让切瓶首帧零闪回。
  const immediate = useMemo<{ text: string; loading: boolean; source: "deepseek" | "template" | "" } | null>(() => {
    if (!pick || !ctx) return { text: "", loading: false, source: "" };
    // 无香场合：绝不交给 LLM，规则文案直接输出，不留软化的余地。
    if (pick.usage.sprays[1] === 0) {
      return {
        text: pick.risks[0] ?? "今天这个场合，把香水留在家里更稳妥。",
        loading: false,
        source: "template",
      };
    }
    // 无天气降级：不调 DeepSeek（避免臆造天气），直接用规则要点
    if (ctx.approximate) {
      return {
        text: pick.reasons.map((r) => r.replace(/。$/, "")).join("，") + "。",
        loading: false,
        source: "template",
      };
    }
    const cached = explainCache.get(key);
    if (cached) return { text: cached.text, loading: false, source: cached.source };
    return null;
  }, [pick, ctx, key]);

  const needFetch = !immediate && Boolean(pick && ctx && key);

  useEffect(() => {
    if (!needFetch || !pick || !ctx) return;
    const id = ++reqId.current;
    const ac = new AbortController();

    // 防抖：等 350ms 内无新变化才真正请求（连点场合/换瓶只发最后一次，单次点击更跟手）
    const timer = setTimeout(() => {
      fetch("/api/explain", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: ac.signal,
        body: JSON.stringify({
          name: pick.perfume.nameZh || pick.perfume.name,
          brandZh: pick.perfume.brandZh,
          accords: pick.perfume.accords.slice(0, 4).map((a) => a.zh),
          styleTags: pick.perfume.styleTags,
          verdict: pick.verdict,
          scene: ctx.sceneLabel ? { label: ctx.sceneLabel, rawText: ctx.rawText } : null,
          context: {
            city: ctx.city,
            tempC: ctx.tempC,
            humidity: ctx.humidity,
            weatherText: ctx.weatherText,
            feel: ctx.feel,
            season: ctx.season,
            daypart: ctx.daypart,
            occasion: ctx.occasion,
          },
          usage: {
            spraysLabel: pick.usage.spraysLabel,
            placement: pick.usage.placement,
            distance: DISTANCE_LABEL[pick.usage.socialDistance],
            durationHint: pick.usage.durationHint,
          },
          reasons: pick.reasons,
          risks: pick.risks,
        }),
      })
        .then((r) => r.json())
        .then((d) => {
          if (id !== reqId.current) return;
          if (d.text) {
            const src: "deepseek" | "template" = d.source === "deepseek" ? "deepseek" : "template";
            if (src === "deepseek") explainCache.set(key, { text: d.text, source: "deepseek" });
            setRemote({ key, text: d.text, source: src });
          } else {
            setRemote({ key, text: pick.reasons[0] ?? "", source: "template" });
          }
        })
        .catch((err: unknown) => {
          if (ac.signal.aborted || id !== reqId.current) return;
          if (err && typeof err === "object" && "name" in err && (err as { name: string }).name === "AbortError") {
            return;
          }
          setRemote({ key, text: pick.reasons[0] ?? "", source: "template" });
        });
    }, 350);

    return () => {
      clearTimeout(timer);
      ac.abort(); // 已发出的在途请求一并取消，不再白占连接与渲染过期结果
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, needFetch]);

  if (immediate) return immediate;
  if (remote && remote.key === key) {
    return { text: remote.text, loading: false, source: remote.source };
  }
  return { text: pick?.reasons[0] ?? "", loading: needFetch, source: "" as const };
}
