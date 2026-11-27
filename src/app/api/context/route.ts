// SPDX-FileCopyrightText: 2026 MrBaoboer
// SPDX-License-Identifier: AGPL-3.0-only
// Additional terms under AGPL-3.0 §7 — see LICENSE.

// 情境感知：服务端代理和风天气（支持 Ed25519 JWT 与 API KEY，兼容 v1/v7），带 30 分钟网格缓存，失败优雅降级
import { NextRequest, NextResponse } from "next/server";
import { allow, clientKey, fromOwnOriginGet, withinWeatherBudget } from "@/lib/ratelimit";
import { TtlCache } from "@/lib/ttl-cache";
import {
  getQWeatherAuthHeaders,
  isConfigured,
  parseWeatherResponse,
  resolveApiVersion,
  sanitizeHost,
  weatherRequestSpec,
  type QWeatherAuthConfig,
} from "@/lib/qweather";

export const runtime = "nodejs";

function authConfig(): QWeatherAuthConfig {
  return {
    host: process.env.QWEATHER_HOST,
    apiKey: process.env.QWEATHER_KEY,
    projectId: process.env.QWEATHER_PROJECT_ID,
    credentialId: process.env.QWEATHER_CREDENTIAL_ID,
    privateKeyPem: process.env.QWEATHER_PRIVATE_KEY,
    apiVersion: process.env.QWEATHER_API_VERSION,
  };
}

interface WeatherResult {
  tempC: number;
  humidity: number;
  windSpeed: number;
  text: string;
  city: string;
  approximate?: boolean;
}
interface GeoResult {
  lon: number;
  lat: number;
  name: string;
}

// 天气 / 地理缓存统一复用 TtlCache（有界 LRU + TTL）：
// · weatherCache：网格坐标 → 实况天气（30 分钟）
// · geoCache：城市名 → 坐标/标准名（24 小时）
// · revGeoCache：网格坐标 → 反查城市名（24 小时，避免每 30 分钟刷天气时重复打 GeoAPI）
// · geoMissCache：查不到的城市名负缓存（10 分钟，堵住随机串刷上游）
const weatherCache = new TtlCache<WeatherResult>(30 * 60 * 1000, 500);
const geoCache = new TtlCache<GeoResult>(24 * 60 * 60 * 1000, 500);
const revGeoCache = new TtlCache<string>(24 * 60 * 60 * 1000, 500);
const geoMissCache = new TtlCache<true>(10 * 60 * 1000, 500);

/**
 * 只给**取到了天气**的那条响应加边缘缓存。
 *
 * 这条路由此前全站零 CDN 缓存（线上实测 `Cache-Control: public, max-age=0,
 * must-revalidate`），于是每个访客每次打开应用都是一次跨区函数调用——而同一座城市
 * 同一网格的答案对所有人是同一份。进程内那份 30 分钟网格缓存只在单个实例里有效，
 * Vercel 一冷启就没了。
 *
 * s-maxage 取 5 分钟：比上游的更新频率保守得多，也远短于进程内的 30 分钟，
 * 不会让用户读到明显过时的读数；stale-while-revalidate 让过期后的第一个人也不用等。
 * 浏览器侧仍然 max-age=0——切城市要立刻见效。
 *
 * ⚠️ 错误响应（weather_unavailable / rate_limited / bad_coords）**不带这个头**：
 * 把一次限流或一次上游抖动缓存 5 分钟，等于把一个人的坏运气分给所有人。
 */
const EDGE_CACHE = {
  "Cache-Control": "public, max-age=0, s-maxage=300, stale-while-revalidate=1800",
};

function gridKey(lon: number, lat: number) {
  return `${lon.toFixed(2)},${lat.toFixed(2)}`;
}

/** 日闸门触顶。走既有的 catch 落到 weather_unavailable，客户端契约不变 */
class WeatherBudgetExhausted extends Error {
  constructor() {
    super("weather daily budget exhausted");
  }
}

/**
 * 日闸门在**这里**消费，而不是在路由入口。
 *
 * 放在入口时它数的是「进站请求」，与和风的实际调用量没有任何对应关系，两个方向都错：
 * · 一次缓存命中扣 1 个 token 却打 0 次和风——30 分钟网格缓存省下的配额完全不反映在闸门上；
 * · 一次 miss 扣 1 个 token 却打 2 次和风（反查城市名 + 取实况）。
 * 于是 cap=5000 实际对应 0～10000 次调用，这个数字对配额没有约束力。
 *
 * 更要紧的是它当时还排在 allow() 与坐标校验**之前**：`?lon=999&lat=999` 这种
 * 直接 400、根本不碰和风的请求照样扣配额，单 IP 零成本就能把当天预算刷光，
 * 之后落到这个实例的所有真实用户当天只剩 weather_unavailable。
 * 对照 explain 那条路由是 `!allow(...) || !withinDailyBudget()`，限流在前、闸门在后——
 * 两条代理付费上游的路由口径相反，这条是错的那条。
 *
 * 挪到这里之后，计数器的语义就等于和风控制台里的调用次数。
 */
async function qweather(path: string, params: Record<string, string>) {
  const cfg = authConfig();
  const host = sanitizeHost(cfg.host);
  const authHeaders = getQWeatherAuthHeaders(cfg);
  if (!host || !authHeaders) throw new Error("qweather unconfigured");
  if (!withinWeatherBudget()) throw new WeatherBudgetExhausted();
  const url = new URL(`https://${host}${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  // 凭据一律走请求头（优先 Ed25519 JWT Bearer，兼容 X-QW-Api-Key），绝不进 URL query
  const res = await fetch(url, {
    headers: authHeaders,
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`qweather ${res.status}`);
  return res.json();
}

export async function GET(req: NextRequest) {
  // 挡住第三方网页借 <img src="/api/context?lon=..."> 递增坐标跨站消耗和风额度
  if (!fromOwnOriginGet(req)) {
    return NextResponse.json({ error: "bad_origin" }, { status: 403 });
  }

  const sp = req.nextUrl.searchParams;
  const lon = sp.get("lon");
  const lat = sp.get("lat");
  const city = sp.get("city");

  const cfg = authConfig();
  if (!isConfigured(cfg) || !sanitizeHost(cfg.host)) {
    return NextResponse.json({ error: "weather_unconfigured" }, { status: 200 });
  }
  // 限流：单客户端 60 秒最多 20 次（切城市/定位）
  // 日闸门与 allow() 分工不同：allow 挡单客户端狂刷，它挡换 IP 的分布式刷量。
  // 闸门本身在 qweather() 里消费（见那里的说明）——它要数的是上游调用，不是进站请求。
  if (!allow(`ctx:${clientKey(req)}`, 20, 60_000)) {
    // 语义上该回 429，但客户端（AppProvider）只解析 body 判 d.error，
    // 返回 429 对它没有增益、反而可能把其他消费方打进降级链，
    // 所以保持 200 + 原响应体不变，只加 Retry-After 头方便规范客户端/脚本自行退避。
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 200, headers: { "Retry-After": "60" } }
    );
  }

  try {
    let lonNum: number, latNum: number, cityName: string;

    if (lon && lat) {
      lonNum = parseFloat(lon);
      latNum = parseFloat(lat);
      // 用区间判定而不是 isNaN：parseFloat("Infinity") 不是 NaN，`?lon=99999&lat=999`
      // 也照样通过。每个不同取值就是一个新的 gridKey，必然 miss，然后打两次上游
      //（反查城市名 + 取实况）——比构造一个能命中的城市名省事得多的配额放大路径。
      if (!(lonNum >= -180 && lonNum <= 180) || !(latNum >= -90 && latNum <= 90)) {
        return NextResponse.json({ error: "bad_coords" }, { status: 400 });
      }
      cityName = "";
    } else if (city) {
      // city 此前一个字都没校验。它经 searchParams.set 编码后拼进上游 URL，
      // 构造不出注入或 SSRF，所以这是**成本**问题不是安全问题：
      // 查不到的随机串永远不进 geoCache（下面只在查到时才写），于是每次都重打上游。
      // ⚠️ 控制字符只许写**转义形态**。这一行原本嵌的是两个裸字节（U+0000 与 U+001F），
      // 运行期没问题——坏的是工程可见性：git 因此把整个文件判成二进制，
      // `git show`/PR 页面对它只输出「Binary files differ」、一行 diff 都没有，
      // `grep` 与 `git grep` 也只回一句「Binary file matches」。
      // 全站唯一既校验不可信入参、又持有天气密钥的文件，恰好是评审里看不见的那一个，
      // 而 gitleaks 走的正是 git patch 通道。见 .gitattributes 与 ci-workflow.test.mjs 的同名断言。
      if (city.length > 40 || /[\x00-\x1f]/.test(city)) {
        return NextResponse.json({ error: "bad_city" }, { status: 400 });
      }
      // 查不到的城市名走一条短 TTL 的负缓存，堵住"随机串每次都打上游"这条路
      if (geoMissCache.get(city)) {
        return NextResponse.json({ error: "city_not_found" }, { status: 200 });
      }
      const geoHit = geoCache.get(city);
      if (geoHit) {
        lonNum = geoHit.lon;
        latNum = geoHit.lat;
        cityName = geoHit.name;
      } else {
        const geo = await qweather("/geo/v2/city/lookup", { location: city });
        const loc = geo?.location?.[0];
        if (!loc) {
          geoMissCache.set(city, true);
          return NextResponse.json({ error: "city_not_found" }, { status: 200 });
        }
        lonNum = parseFloat(loc.lon);
        latNum = parseFloat(loc.lat);
        cityName = loc.name;
        if (!Number.isNaN(lonNum) && !Number.isNaN(latNum)) {
          geoCache.set(city, { lon: lonNum, lat: latNum, name: cityName });
        }
      }
    } else {
      return NextResponse.json({ error: "missing_location" }, { status: 400 });
    }

    const ck = gridKey(lonNum, latNum);
    const cached = weatherCache.get(ck);
    if (cached) {
      const data = cityName ? { ...cached, city: cityName } : cached;
      return NextResponse.json(data, { headers: EDGE_CACHE });
    }

    // 坐标定位且尚未获知城市名时，先查 24h 网格反查缓存；未命中则与实况天气并行请求，
    // 消除冷启动串行瀑布（响应耗时减半，且日闸门触顶仍即时向上传播）。
    if (!cityName) {
      cityName = revGeoCache.get(ck) ?? "";
    }
    const apiVer = resolveApiVersion(cfg);
    const spec = weatherRequestSpec(apiVer, lonNum, latNum);
    const weatherPromise = qweather(spec.path, spec.params);
    const cityPromise = cityName
      ? Promise.resolve(cityName)
      : qweather("/geo/v2/city/lookup", { location: `${lonNum},${latNum}` })
          .then((geo) => {
            const name = geo?.location?.[0]?.name;
            if (typeof name === "string" && name) {
              revGeoCache.set(ck, name);
              return name;
            }
            return "你所在的位置";
          })
          .catch((e) => {
            if (e instanceof WeatherBudgetExhausted) throw e;
            return "你所在的位置";
          });

    const [w, resolvedCity] = await Promise.all([weatherPromise, cityPromise]);
    const parsed = parseWeatherResponse(w, apiVer);
    if (!parsed) {
      return NextResponse.json({ error: "weather_failed" }, { status: 200 });
    }
    const data: WeatherResult = {
      tempC: parsed.tempC,
      humidity: parsed.humidity,
      windSpeed: parsed.windSpeed,
      text: parsed.text,
      city: resolvedCity,
    };
    weatherCache.set(ck, data);
    return NextResponse.json(data, { headers: EDGE_CACHE });
  } catch (e) {
    // 闸门触顶不是"上游出错"，不该按 error 级别刷日志——它是预期内的自我保护
    if (e instanceof WeatherBudgetExhausted) {
      return NextResponse.json({ error: "weather_unavailable" }, { status: 200 });
    }
    // 上游错误细节（如 "qweather 401"）只进服务端日志，不透传给客户端，
    // 避免泄露上游状态/配置信息。客户端契约不变：body 带 error 字段即走降级链。
    console.error("[api/context] upstream error:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "weather_unavailable" }, { status: 200 });
  }
}
