// SPDX-FileCopyrightText: 2026 MrBaoboer
// SPDX-License-Identifier: AGPL-3.0-only
// Additional terms under AGPL-3.0 §7 — see LICENSE.

// 轻量有界 TTL + LRU 缓存（零依赖，供服务端路由与客户端解释缓存复用）。
// 写入超上限时先清过期项，仍满再按最近最少使用（LRU）淘汰最冷条目；
// 命中读取时提升为最新，保证高频热键（如北京天气、常见场景短语）不被冷键挤掉。
export class TtlCache<T> {
  private readonly store = new Map<string, { at: number; data: T }>();

  constructor(
    private readonly ttlMs: number,
    private readonly maxSize: number
  ) {}

  get(key: string, now: number = Date.now()): T | undefined {
    const hit = this.store.get(key);
    if (!hit) return undefined;
    if (now - hit.at > this.ttlMs) {
      this.store.delete(key);
      return undefined;
    }
    // 命中提权（LRU）：删后再插把该键挪到 Map 末尾
    this.store.delete(key);
    this.store.set(key, hit);
    return hit.data;
  }

  set(key: string, data: T, now: number = Date.now()): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxSize) {
      for (const [k, v] of this.store) {
        if (now - v.at > this.ttlMs) this.store.delete(k);
      }
      if (this.store.size >= this.maxSize) {
        const oldest = this.store.keys().next().value;
        if (oldest !== undefined) this.store.delete(oldest);
      }
    }
    this.store.set(key, { at: now, data });
  }

  delete(key: string): void {
    this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
  }

  get size(): number {
    return this.store.size;
  }
}
