// SPDX-FileCopyrightText: 2026 MrBaoboer
// SPDX-License-Identifier: AGPL-3.0-only
// Additional terms under AGPL-3.0 §7 — see LICENSE.

// 和风天气（QWeather）认证与多版本协议适配（零外部依赖，仅用 node:crypto）。
//
// 应对两条硬截止日期（见 docs/开发与维护.md §9）：
//   1. 2027-01-01：API KEY 认证实行 1000 次/天帐号级硬顶；Ed25519 JWT 不受限。
//   2. 2027-08-01：/v7/weather/now 停服；替代接口是 /weather/v1/current/{lat}/{lon}。
//      注意 v1 的 humidity 是 0..1 比例，必须换算成全站统一的 0..100 百分数。
import { createPrivateKey, sign, type KeyObject } from "node:crypto";

export type QWeatherApiVersion = "v1" | "v7";

export interface QWeatherAuthConfig {
  host?: string;
  apiKey?: string;
  projectId?: string;
  credentialId?: string;
  privateKeyPem?: string;
  apiVersion?: string;
}

export interface ParsedWeatherNow {
  tempC: number;
  humidity: number;
  windSpeed: number;
  text: string;
}

function b64url(input: string | Buffer): string {
  return Buffer.from(input).toString("base64url");
}

/**
 * 将环境变量里的 PEM 私钥还原成标准多行 PEM（Vercel 面板常把换行写成字面量 `\n`）。
 */
export function normalizePem(raw: string): string {
  return raw.replace(/\\n/g, "\n").trim();
}

/**
 * 签发和风天气 EdDSA (Ed25519) JWT。
 * 规范：header `{ alg: "EdDSA", kid }`，payload `{ sub, iat: now - 30, exp: now + ttlSec }`。
 */
export function signQWeatherJwt(opts: {
  projectId: string;
  credentialId: string;
  privateKey: string | KeyObject;
  nowSec?: number;
  ttlSec?: number;
}): { token: string; expSec: number } {
  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  const ttlSec = Math.max(60, Math.min(86400, opts.ttlSec ?? 900));
  const iat = nowSec - 30;
  const exp = nowSec + ttlSec;
  const header = b64url(JSON.stringify({ alg: "EdDSA", kid: opts.credentialId }));
  const payload = b64url(JSON.stringify({ sub: opts.projectId, iat, exp }));
  const data = `${header}.${payload}`;
  const keyObj =
    typeof opts.privateKey === "string"
      ? createPrivateKey(normalizePem(opts.privateKey))
      : opts.privateKey;
  const sig = sign(null, Buffer.from(data, "utf8"), keyObj).toString("base64url");
  return { token: `${data}.${sig}`, expSec: exp };
}

export function hasJwtConfig(cfg: QWeatherAuthConfig): boolean {
  return Boolean(cfg.projectId?.trim() && cfg.credentialId?.trim() && cfg.privateKeyPem?.trim());
}

export function isConfigured(cfg: QWeatherAuthConfig): boolean {
  return Boolean(cfg.host?.trim() && (hasJwtConfig(cfg) || cfg.apiKey?.trim()));
}

/** 校验专属 Host 格式，防配置误填 scheme/路径/空白 */
export function sanitizeHost(raw?: string): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  if (!cleaned || !/^[a-z0-9.-]+$/i.test(cleaned)) return null;
  return cleaned;
}

/**
 * 选择实时天气接口版本：
 * - 显式配 QWEATHER_API_VERSION=v1 / v7 时按配置走；
 * - 未显式指定时，启用 JWT 默认走 v1（面向 2027 迁移），仅配 API KEY 保持 v7 零破坏兼容。
 */
export function resolveApiVersion(cfg: QWeatherAuthConfig): QWeatherApiVersion {
  const v = cfg.apiVersion?.trim().toLowerCase();
  if (v === "v1") return "v1";
  if (v === "v7") return "v7";
  return hasJwtConfig(cfg) ? "v1" : "v7";
}

/** 实时天气请求路径与参数。v1 纬度在前、最多两位小数；v7 经度在前走 location query */
export function weatherRequestSpec(
  version: QWeatherApiVersion,
  lon: number,
  lat: number
): { path: string; params: Record<string, string> } {
  if (version === "v1") {
    return {
      path: `/weather/v1/current/${lat.toFixed(2)}/${lon.toFixed(2)}`,
      params: { lang: "zh" },
    };
  }
  return {
    path: "/v7/weather/now",
    params: { location: `${lon.toFixed(2)},${lat.toFixed(2)}` },
  };
}

/**
 * 解析实时天气响应，统一输出全站口径（tempC ℃，humidity 0..100，windSpeed km/h）。
 * v1 的 humidity 为 0..1 比例，漏换算会让闷热与回潮规则静默失效——此函数由单测守住。
 */
export function parseWeatherResponse(
  payload: unknown,
  version: QWeatherApiVersion
): ParsedWeatherNow | null {
  if (!payload || typeof payload !== "object") return null;
  const d = payload as Record<string, unknown>;

  if (version === "v1") {
    const tempObj = d.temperature as { value?: unknown } | undefined;
    const tempC = typeof tempObj?.value === "number" ? tempObj.value : Number(tempObj?.value);
    if (!Number.isFinite(tempC)) return null;

    const rawHum = typeof d.humidity === "number" ? d.humidity : Number(d.humidity);
    let humidity = 50;
    if (Number.isFinite(rawHum) && rawHum >= 0) {
      // v1 规范返回 0..1 比例（如 0.72 → 72%）；若上游已给百分数（>1）则直接钳位
      humidity = Math.max(0, Math.min(100, rawHum <= 1 ? Math.round(rawHum * 100) : Math.round(rawHum)));
    }

    const windObj = d.wind as { speed?: { value?: unknown } } | undefined;
    const rawWind =
      typeof windObj?.speed?.value === "number"
        ? windObj.speed.value
        : Number(windObj?.speed?.value);
    const windSpeed = Number.isFinite(rawWind) && rawWind >= 0 ? rawWind : 0;

    const cond = d.condition as { text?: unknown } | undefined;
    const text = typeof cond?.text === "string" && cond.text.trim() ? cond.text.trim() : "—";
    return { tempC, humidity, windSpeed, text };
  }

  // v7 响应：{ code: "200", now: { temp, humidity, windSpeed, text } }
  if (d.code !== "200" || !d.now || typeof d.now !== "object") return null;
  const now = d.now as Record<string, unknown>;
  const tempC = parseFloat(String(now.temp ?? ""));
  if (!Number.isFinite(tempC)) return null;
  const rawHum = parseFloat(String(now.humidity ?? ""));
  const rawWind = parseFloat(String(now.windSpeed ?? ""));
  const text = typeof now.text === "string" && now.text.trim() ? now.text.trim() : "—";
  return {
    tempC,
    humidity: Number.isFinite(rawHum) ? Math.max(0, Math.min(100, rawHum)) : 50,
    windSpeed: Number.isFinite(rawWind) && rawWind >= 0 ? rawWind : 0,
    text,
  };
}

// 进程内 JWT 缓存：同一组凭据 15 分钟内复用签名，临期 60 秒前刷新
let cachedJwt: { cacheKey: string; token: string; expSec: number } | null = null;
let cachedPrivateKey: { pem: string; key: KeyObject } | null = null;

export function getQWeatherAuthHeaders(
  cfg: QWeatherAuthConfig,
  nowSec = Math.floor(Date.now() / 1000)
): Record<string, string> | null {
  if (hasJwtConfig(cfg)) {
    const projectId = cfg.projectId!.trim();
    const credentialId = cfg.credentialId!.trim();
    const pem = normalizePem(cfg.privateKeyPem!);
    const cacheKey = `${projectId}:${credentialId}:${pem.length}`;
    if (cachedJwt && cachedJwt.cacheKey === cacheKey && cachedJwt.expSec - nowSec > 60) {
      return { Authorization: `Bearer ${cachedJwt.token}` };
    }
    if (!cachedPrivateKey || cachedPrivateKey.pem !== pem) {
      cachedPrivateKey = { pem, key: createPrivateKey(pem) };
    }
    const { token, expSec } = signQWeatherJwt({
      projectId,
      credentialId,
      privateKey: cachedPrivateKey.key,
      nowSec,
    });
    cachedJwt = { cacheKey, token, expSec };
    return { Authorization: `Bearer ${token}` };
  }
  if (cfg.apiKey?.trim()) {
    return { "X-QW-Api-Key": cfg.apiKey.trim() };
  }
  return null;
}
