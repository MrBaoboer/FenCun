// SPDX-FileCopyrightText: 2026 MrBaoboer
// SPDX-License-Identifier: AGPL-3.0-only
// Additional terms under AGPL-3.0 §7 — see LICENSE.

"use client";
// 全局：一次性加载香水目录 + 解析实时情境（定位→和风天气），跨页共享
import { createContext, useContext, useEffect, useMemo, useState, useCallback, useRef } from "react";
import type { Perfume, Weather } from "@/lib/types";
import { loadCatalog } from "@/lib/catalog";
import { feelFromWeather } from "@/lib/season";
import {
  useStore,
  hasOwnData,
  shouldRehydrateOnStorage,
  shouldAskGeolocation,
  isStorageWipe,
  type CityOrigin,
} from "@/lib/store";
import { buildDemoState, DEMO_CITY } from "@/lib/demo";

type LocState = "idle" | "locating" | "ok" | "denied" | "error";

// 30 分钟粒度时钟桶：覆盖全球所有时区（含 UTC+5:30 等半小时时区）的 00:00 / 06:00 / 18:00 边界，
// 同时避免每分钟或每次 Alt-Tab 聚焦触发全站无意义重渲染。
const CLOCK_BUCKET_MS = 30 * 60 * 1000;
const clockBucket = (ts: number) => Math.floor(ts / CLOCK_BUCKET_MS) * CLOCK_BUCKET_MS;
const EMPTY_CATALOG_MAP: ReadonlyMap<number, Perfume> = new Map();

async function requestCityWeather(city: string): Promise<Weather | null> {
  try {
    const r = await fetch(`/api/context?city=${encodeURIComponent(city)}`);
    const d = await r.json();
    if (d.error || d.tempC == null) return null;
    return { ...d, approximate: false };
  } catch {
    return null;
  }
}

type CoordsOutcome =
  | { status: "ok"; data: Weather; lon: number; lat: number }
  | { status: "denied" }
  | { status: "error" };

function requestCoordsWeather(): Promise<CoordsOutcome> {
  return new Promise((resolve) => {
    if (!("geolocation" in navigator)) {
      resolve({ status: "denied" });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          // 截断到两位小数（≈1.1km 网格）再发出，避免零收益高精度坐标外泄且确保网格缓存命中
          const lon = pos.coords.longitude.toFixed(2);
          const lat = pos.coords.latitude.toFixed(2);
          const r = await fetch(`/api/context?lon=${lon}&lat=${lat}`);
          const d = await r.json();
          if (d.error || d.tempC == null) {
            resolve({ status: "error" });
            return;
          }
          resolve({ status: "ok", data: d, lon: Number(lon), lat: Number(lat) });
        } catch {
          resolve({ status: "error" });
        }
      },
      () => resolve({ status: "denied" }),
      { timeout: 9000, maximumAge: 10 * 60 * 1000 }
    );
  });
}

interface AppCtx {
  catalog: Perfume[] | null;
  catalogById: ReadonlyMap<number, Perfume>;
  catalogError: boolean;
  retryCatalog: () => void;
  weather: Weather | null;
  locState: LocState;
  resolveByCoords: () => void;
  resolveByCity: (city: string, opts?: { persist?: "manual" | "none"; force?: boolean }) => Promise<boolean>;
  nowMinute: number; // 半小时级时钟节拍：跨时段/午夜时驱动情境重算，不因聚焦/分钟空转触发全树重渲染
}

const Ctx = createContext<AppCtx | null>(null);

export function useApp() {
  const c = useContext(Ctx);
  if (!c) throw new Error("useApp must be used within AppProvider");
  return c;
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [catalog, setCatalog] = useState<Perfume[] | null>(null);
  const [catalogError, setCatalogError] = useState(false);
  const [weather, setWeather] = useState<Weather | null>(null);
  const [locState, setLocState] = useState<LocState>("idle");
  const [nowMinute, setNowMinute] = useState(() => clockBucket(Date.now()));
  const hydrated = useStore((s) => s.hydrated);
  const setStoredCity = useStore((s) => s.setCity);
  const catalogById = useMemo<ReadonlyMap<number, Perfume>>(
    () => (catalog ? new Map(catalog.map((p) => [p.id, p])) : EMPTY_CATALOG_MAP),
    [catalog]
  );

  // 客户端手动 rehydrate 持久化状态（配合 store 的 skipHydration）。
  //
  // ⚠️ `useStore.persist` 可能根本不存在：storage 句柄拿不到时（Chrome「阻止所有 Cookie」、
  // 跨源沙箱 iframe、Firefox 关掉 dom.storage），zustand 走的是 `if (!storage) return config(...)`
  // 那条早退分支，`api.persist` 从头到尾没被赋值。裸调用会在这里抛 TypeError，
  // 而 AppProvider 挂在**根 layout** 上、app/error.tsx 只包 page 段接不住它，
  // 用户看到的是 Next 内置的英文 "Application error"。更糟的是 hydrated 永远为 false，
  // 于是我们专门为存储故障造的那条告知通道（SiteNotice）恰恰在存储彻底不可用时一个字都不显示。
  useEffect(() => {
    if (useStore.persist) {
      useStore.persist.rehydrate();
      return;
    }
    // 存储不可用：应用照常跑（这一次会话内的操作全都有效），只是什么也留不下——明说。
    useStore.setState({
      hydrated: true,
      persistError: "storage_unavailable",
    });
  }, []);

  // 多标签页：另一页写盘之后，这一页必须跟着把内存态重读一遍。
  //
  // persist 是**全量写、没有 merge**：两个标签页各自持有一份内存态，谁后点谁覆盖。
  // 于是在 A 页加了三瓶香、写了手记，回到早就开着的 B 页随手点一下反馈——
  // A 页那三瓶、那条手记、连同「演示香柜已退场」这个标记，一起被 B 页的旧快照盖掉，
  // 六瓶示例复活。而这些数据只有本机一份、没有云端，覆盖不可逆。
  //
  // 重读会让这一页跟上另一页的改动（zustand 的默认 merge 是持久化态覆盖内存态），
  // 代价是这一页上未落盘的临时选择可能被换掉——比静默丢掉别人写下的东西轻得多。
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      const s = useStore.getState();
      if (s.hydrateError || s.storageWiped) return;
      // 盘被抹掉是另一件事，不能当"另一页写了新东西"来重读——重读会把内存里这一份
      // 原样写回去，等于撤销用户刚做的清除（见 store.ts:isStorageWipe）。
      if (isStorageWipe(e.key, e.newValue)) {
        s.noteStorageWiped();
        return;
      }
      if (!shouldRehydrateOnStorage(e.key, e.newValue, s.hydrateError)) return;
      void useStore.persist?.rehydrate();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // 天气保鲜的记账：最近一次成功获取的时间 + 来源（城市 or 坐标），供 30 分钟后静默重取
  const weatherFetchedAtRef = useRef<number | null>(null);
  const lastSourceRef = useRef<
    { kind: "city"; city: string } | { kind: "coords"; lon: number; lat: number } | null
  >(null);
  const activeCityRef = useRef<string | null>(null);
  const refreshInflightRef = useRef(false);

  // 定位是否赢下**首次启动的并行竞态**。只给首屏自动兜底那一路用，绝不拦用户主动切城或重置。
  const geoWonRef = useRef(false);

  // 静默保鲜天气：超过 30 分钟按上次来源静默重取，失败保留旧值不抖动 UI
  const maybeRefreshWeather = useCallback(() => {
    const fetchedAt = weatherFetchedAtRef.current;
    const src = lastSourceRef.current;
    if (fetchedAt == null || !src || refreshInflightRef.current) return;
    if (Date.now() - fetchedAt < 30 * 60 * 1000) return;
    refreshInflightRef.current = true;
    const url =
      src.kind === "city"
        ? `/api/context?city=${encodeURIComponent(src.city)}`
        : `/api/context?lon=${src.lon}&lat=${src.lat}`;
    fetch(url)
      .then((r) => r.json())
      .then((d) => {
        if (d.error || d.tempC == null) return;
        setWeather(src.kind === "city" ? { ...d, approximate: false } : d);
      })
      .catch(() => {})
      .finally(() => {
        weatherFetchedAtRef.current = Date.now();
        refreshInflightRef.current = false;
      });
  }, []);

  // 跨时段/午夜时钟检查 + 后台保鲜：只在跨过 30 分钟边界时才更新 nowMinute，
  // 切回标签页或聚焦窗口不会引发整棵 React 树无谓重渲染。
  useEffect(() => {
    const tick = () => {
      const next = clockBucket(Date.now());
      setNowMinute((cur) => (cur === next ? cur : next));
      maybeRefreshWeather();
    };
    const id = setInterval(tick, 60_000);
    const onVis = () => {
      if (document.visibilityState === "visible") tick();
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("focus", tick);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("focus", tick);
    };
  }, [maybeRefreshWeather]);

  // 天气成光：按体感微调氛围色温（寒凉偏冷、闷热偏润），这是**在当前主题之内**的微调，
  // 不改主题本身。
  //
  // 主题本身这里一个字都不写：它已经由 layout 的内联脚本在首帧定死（默认明韵，
  // 用户切过才是暗香），之后的唯一改写方是 ThemeToggle。
  // 这里原本挂着一份「按 hour 判断昼夜」的逻辑，而且依赖 nowMinute 分钟节拍——
  // 于是页面开着跨过 18:00 会当着用户的面自己翻成暗色。主题是产品的固定面貌，不该自己变。
  useEffect(() => {
    const root = document.documentElement;
    if (!weather) return;
    const feel = feelFromWeather(weather.tempC, weather.humidity);
    if (feel === "cold" || feel === "hot_humid") root.dataset.weather = feel;
    else root.removeAttribute("data-weather");
  }, [weather]);

  // 浏览器 chrome 的 theme-color 跟随应用主题（data-theme 是唯一事实源）：
  // 应用主题默认明韵、只由手动切换改写，而非 prefers-color-scheme，两套口径不能各走各的
  useEffect(() => {
    let meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement("meta");
      meta.setAttribute("name", "theme-color");
      document.head.appendChild(meta);
    }
    const sync = () =>
      meta!.setAttribute(
        "content",
        // 取值必须跟着 --color-paper 走（globals.css:10 / :60）
        document.documentElement.dataset.theme === "night" ? "#131315" : "#f1eee7"
      );
    sync();
    const mo = new MutationObserver(sync);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => mo.disconnect();
  }, []);

  // 注册轻量 PWA 离线缓存（生产环境生效，弱网/电梯离线仍可打开香柜与主目录）
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }, []);

  // 目录加载：失败自动重试一次；仍失败才置 error（供 UI 显示"重试"，绝不把满柜误判为空柜）
  const loadCatalogSafe = useCallback(() => {
    const attempt = (isRetry: boolean) => {
      loadCatalog()
        .then((c) => {
          setCatalog(c);
          setCatalogError(false);
        })
        .catch(() => {
          if (!isRetry) setTimeout(() => attempt(true), 1500);
          else setCatalogError(true);
        });
    };
    attempt(false);
  }, []);
  const retryCatalog = useCallback(() => {
    setCatalogError(false);
    loadCatalogSafe();
  }, [loadCatalogSafe]);
  useEffect(() => {
    loadCatalogSafe();
  }, [loadCatalogSafe]);

  const applyCityWeather = useCallback((city: string, data: Weather) => {
    setWeather(data);
    setLocState("ok");
    weatherFetchedAtRef.current = Date.now();
    lastSourceRef.current = { kind: "city", city };
    activeCityRef.current = data.city || city;
  }, []);

  const fetchCityWeather = useCallback(
    async (city: string): Promise<boolean> => {
      const data = await requestCityWeather(city);
      if (!data) {
        setLocState((cur) => (cur === "locating" ? "error" : cur));
        return false;
      }
      applyCityWeather(city, data);
      return true;
    },
    [applyCityWeather]
  );

  const applyCoordsOutcome = useCallback((res: CoordsOutcome, soft: boolean) => {
    if (res.status !== "ok") {
      if (!soft) setLocState(res.status);
      return;
    }
    geoWonRef.current = true;
    setWeather(res.data);
    setLocState("ok");
    weatherFetchedAtRef.current = Date.now();
    lastSourceRef.current = { kind: "coords", lon: res.lon, lat: res.lat };
    if (typeof res.data.city === "string" && res.data.city) {
      activeCityRef.current = res.data.city;
      useStore.getState().setGeoCity(res.data.city);
    }
  }, []);

  /**
   * 申请定位（用户主动点击「再试一次自动定位」走这里）。
   */
  const resolveByCoords = useCallback(
    (opts?: { soft?: boolean }) => {
      const soft = opts?.soft === true;
      if (!soft) setLocState("locating");
      void requestCoordsWeather().then((res) => applyCoordsOutcome(res, soft));
    },
    [applyCoordsOutcome]
  );

  const inflightRef = useRef(false);
  const resolveByCity = useCallback(
    async (city: string, opts?: { persist?: "manual" | "none"; force?: boolean }) => {
      if (inflightRef.current) return false; // 防并发重复请求
      // 同城去重以当前真实生效的城市为准（而非曾手填过的历史值），避免自动定位切城后无法再切回原城
      if (!opts?.force && activeCityRef.current === city) return true;
      inflightRef.current = true;
      setLocState("locating");
      // 显式切城/重置/导入时不再受启动期 geoWonRef 阻断
      geoWonRef.current = false;
      const ok = await fetchCityWeather(city);
      inflightRef.current = false;
      // persist="none" 用于「重置到初始状态」：只刷新北京天气，保留 cityOrigin="demo" 不升级成 manual
      if (ok && opts?.persist !== "none") {
        setStoredCity(city);
      }
      return ok;
    },
    [fetchCityWeather, setStoredCity]
  );

  // 首次解析拆成两条独立并行通道，彻底消除「等 1.34MB 目录下载完才发天气请求」的冷启动瀑布：
  // ① 天气通道：rehydrate 一完成即刻并发启动（首次访客直接以 DEMO_CITY 并行定位兜底，不增任何弹窗）；
  // ② 示例香柜通道：目录到达后装载六瓶示例与香历，enterDemo 自带守卫会保留定位已先拿到的真实城市。
  const weatherBootRef = useRef(false);
  useEffect(() => {
    if (weatherBootRef.current || !hydrated) return;
    weatherBootRef.current = true;
    const s = useStore.getState();
    const willEnterDemo =
      !s.hydrateError && !s.demo && !s.demoDismissed && !hasOwnData(s as unknown as Record<string, unknown>);
    const initialCity = s.city ?? (willEnterDemo ? DEMO_CITY : null);
    const initialOrigin: CityOrigin = s.city ? s.cityOrigin : willEnterDemo ? "demo" : "none";

    if (initialCity) {
      requestCityWeather(initialCity).then((data) => {
        if (geoWonRef.current) return;
        if (data) applyCityWeather(initialCity, data);
        else setLocState("error");
      });
      if (shouldAskGeolocation(initialOrigin)) {
        void requestCoordsWeather().then((res) => applyCoordsOutcome(res, true));
      }
    } else {
      void requestCoordsWeather().then((res) => applyCoordsOutcome(res, false));
    }
  }, [hydrated, applyCityWeather, applyCoordsOutcome]);

  const demoBootRef = useRef(false);
  useEffect(() => {
    if (demoBootRef.current || !hydrated || !catalog) return;
    demoBootRef.current = true;
    const s = useStore.getState();
    if (!s.hydrateError && !s.demo && !s.demoDismissed && !hasOwnData(s as unknown as Record<string, unknown>)) {
      const d = buildDemoState(catalog, Date.now());
      if (d) useStore.getState().enterDemo(d);
    }
  }, [hydrated, catalog]);

  const ctxValue = useMemo<AppCtx>(
    () => ({
      catalog,
      catalogById,
      catalogError,
      retryCatalog,
      weather,
      locState,
      resolveByCoords,
      resolveByCity,
      nowMinute,
    }),
    [catalog, catalogById, catalogError, retryCatalog, weather, locState, resolveByCoords, resolveByCity, nowMinute]
  );

  return <Ctx.Provider value={ctxValue}>{children}</Ctx.Provider>;
}
