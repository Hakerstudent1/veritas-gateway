// specsheet-deps.ts — the single seam between server.ts internals and the
// specsheet module. server.ts calls bindSpecSheetDeps(...) right after its
// own definitions exist and before mounting routes; specsheet.ts reads the
// objects lazily at call time (no circular imports, no Proxy tricks):
//
//   import { bindSpecSheetDeps } from './specsheet-deps'
//   bindSpecSheetDeps({ CATALOG, engine, estimateTokens, chatOnce })
export interface SpecSheetDeps {
  CATALOG: Array<{ id: string; upstream: string; label: string }>
  engine: { stats: () => unknown }
  estimateTokens: (text: string, usage?: unknown) => number
  chatOnce: (model: string, prompt: string) => Promise<string>
  metricsSnapshot: () => { throughput?: { tok_per_sec?: any } } & Record<string, unknown>
}

let deps: SpecSheetDeps | null = null

export function bindSpecSheetDeps(d: SpecSheetDeps): void {
  deps = d
}

export function getDeps(): SpecSheetDeps {
  if (!deps) throw new Error('specsheet-deps not bound (server.ts must call bindSpecSheetDeps before mounting specsheet routes)')
  return deps
}

// convenience pass-throughs so specsheet.ts can import plain names
export const CATALOG = {
  some: (fn: (m: { id: string }) => boolean) => getDeps().CATALOG.some(fn),
  find: (fn: (m: { id: string }) => boolean) => getDeps().CATALOG.find(fn),
  map: (fn: (m: any) => unknown) => getDeps().CATALOG.map(fn),
  all: () => getDeps().CATALOG,
}
export const engine = { stats: () => getDeps().engine.stats() }
export const estimateTokens = (text: string, usage?: unknown): number => getDeps().estimateTokens(text, usage)
export const chatOnce = (model: string, prompt: string): Promise<string> => getDeps().chatOnce(model, prompt)
export function liveThroughput(): { p50: number | null; p95: number | null; mean: number | null; samples: number } {
  const t = getDeps().metricsSnapshot().throughput?.tok_per_sec ?? {}
  return { p50: t.p50 ?? null, p95: t.p95 ?? null, mean: t.mean ?? null, samples: 0 }
}
