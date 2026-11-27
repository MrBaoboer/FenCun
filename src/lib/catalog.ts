// SPDX-FileCopyrightText: 2026 MrBaoboer
// SPDX-License-Identifier: AGPL-3.0-only
// Additional terms under AGPL-3.0 §7 — see LICENSE.

// 目录与分片的取数层。**刻意不 import MiniSearch**。
//
// 这两个函数原本和搜索住在同一个模块（lib/perfumes.ts），而 AppProvider 只需要
// loadCatalog——AppProvider 在根 layout 里，于是 MiniSearch 跟着上到了全部四页，
// 而只有 /library 的搜索框会用到它。今日 / 香历 / 我的三页各白背约 6KB gzip。
// 按依赖拆开比把 import 改成动态更干净：调用方一个字都不用改，也不会把
// buildSearch 的同步签名逼成异步。
import type { Perfume } from "./types";

let cache: Perfume[] | null = null;
let catalogInflight: Promise<Perfume[]> | null = null;

export async function loadCatalog(): Promise<Perfume[]> {
  if (cache) return cache;
  // 合并并发在途请求（React StrictMode 双挂 / 并发重试只发一次网络与 JSON 解析）
  if (!catalogInflight) {
    catalogInflight = fetch("/data/perfumes.min.json")
      .then((res) => {
        if (!res.ok) throw new Error("香水目录加载失败");
        return res.json() as Promise<Perfume[]>;
      })
      .then((data) => {
        cache = data;
        return data;
      })
      .catch((err) => {
        catalogInflight = null;
        throw err;
      });
  }
  return catalogInflight;
}

// 扩展集详情按 id % 64 分片，取过的整片留在内存里（一片约 580KB raw，取一次够用很久）
const extShardCache = new Map<number, Perfume[]>();
const extShardInflight = new Map<number, Promise<Perfume[] | null>>();

export async function fetchExtPerfume(id: number): Promise<Perfume | null> {
  const shardNo = ((id % 64) + 64) % 64;
  let shard = extShardCache.get(shardNo) ?? null;
  if (!shard) {
    let pending = extShardInflight.get(shardNo);
    if (!pending) {
      pending = fetch(`/data/ext/${String(shardNo).padStart(2, "0")}.json`)
        .then((res) => (res.ok ? (res.json() as Promise<Perfume[]>) : null))
        .then((data) => {
          if (data) extShardCache.set(shardNo, data);
          return data;
        })
        .catch(() => null)
        .finally(() => {
          extShardInflight.delete(shardNo);
        });
      extShardInflight.set(shardNo, pending);
    }
    shard = await pending;
    if (!shard) return null;
  }
  return shard.find((p) => p.id === id) ?? null;
}
