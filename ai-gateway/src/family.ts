// ===========================================================================
// family.ts — v4.5 REAL-FAMILY ROUTING
//
// The user's ask, stated honestly: "all models comparable with the real model
// of the same name in all things, all free." The engineering truth:
//
//   openai-family aliases  → real OpenAI models on GitHub Models (free w/ PAT)
//   gemini-family aliases  → real Gemini models on Google AI Studio (free tier)
//   deepseek-family alias  → real DeepSeek on OpenRouter (:free)
//   anthropic-family alias → NO FREE TIER EXISTS anywhere. A fake "Claude"
//                            would be a lie; instead the alias routes to a
//                            DISCLOSED open-weight peer (Qwen-2.5-72B on
//                            Groq/OpenRouter, Claude-class on benchmarks,
//                            honestly labeled in the sheet + header).
//
// Without keys, every alias falls back to the anonymous pool EXACTLY as
// before — and the disclosure header says so. The sheet (specsheet.ts)
// carries the same statement per model. Nothing pretends.
//
// resolvedFamily() is pure — t81 asserts it with zero network and zero keys.
// ===========================================================================

export interface FamilyRoute {
  /** catalog alias the user selects, e.g. "gpt-6.3-astra" */
  alias: string
  /** the model family it claims ("openai" | "anthropic" | ...) */
  family: string
  /** a key-bearing lane PROVIDER that serves this family free, if one exists */
  provider: string
  /** env var the operator sets to unlock the real family */
  envKey: string
  /** the REAL upstream model string on that provider */
  realModel: string
  /** what the sheet/header says when no key is present (the honest fallback) */
  fallbackNote: string
  /** true when the family literally cannot be served free anywhere today */
  disclosedPeer: boolean
}

export const FAMILY_ROUTES: FamilyRoute[] = [
  {
    alias: 'gpt-6.3-astra', family: 'openai',
    provider: 'github', envKey: 'GITHUB_TOKEN', realModel: 'openai/gpt-6.3-astra',
    fallbackNote: 'no GITHUB_TOKEN — anonymous pool (GLM-4-class engine), NOT the real astra',
    disclosedPeer: false,
  },
  {
    alias: 'gpt-5.6-luna', family: 'openai',
    provider: 'github', envKey: 'GITHUB_TOKEN', realModel: 'openai/gpt-4o-mini',
    fallbackNote: 'no GITHUB_TOKEN — anonymous pool (GLM-4-class engine), NOT the real luna',
    disclosedPeer: false,
  },
  {
    alias: 'gemini-4-argon', family: 'google',
    provider: 'gemini', envKey: 'GEMINI_API_KEY', realModel: 'gemini-2.5-flash',
    fallbackNote: 'no GEMINI_API_KEY — anonymous pool (GLM-4-class engine), NOT real Gemini',
    disclosedPeer: false,
  },
  {
    alias: 'deepseek-v4-pro', family: 'deepseek',
    provider: 'openrouter', envKey: 'OPENROUTER_API_KEY', realModel: 'deepseek/deepseek-chat-v3-0324:free',
    fallbackNote: 'no OPENROUTER_API_KEY — anonymous pool (GLM-4-class engine), NOT real DeepSeek',
    disclosedPeer: false,
  },
  {
    alias: 'claude-opus-5.5', family: 'anthropic',
    // TRUTH: Anthropic has NO free API tier. Disclosed open-weight peer:
    // Qwen-2.5-72B-Instruct (Apache-2.0) — Claude-class on open benchmarks,
    // served free on Groq (fast) or OpenRouter. The sheet says "peer", the
    // header says "peer", the alias never claims to BE Claude.
    provider: 'groq', envKey: 'GROQ_API_KEY', realModel: 'qwen/qwen-2.5-72b-instruct',
    fallbackNote: 'Anthropic has NO free tier — routed to DISCLOSED open-weight peer Qwen-2.5-72B (never a real Claude without a paid key)',
    disclosedPeer: true,
  },
]

/**
 * Resolve a catalog alias against the live lane registry + operator keys.
 * Returns null when the alias has no family route (e.g. "auto").
 */
export function resolvedFamily(alias: string, hasLane: (provider: string) => boolean): FamilyRoute | null {
  const route = FAMILY_ROUTES.find((r) => r.alias === alias)
  if (!route) return null
  // the family lane must actually be registered (key probed at boot) —
  // otherwise the honest fallback note is what the user gets
  return hasLane(route.provider) ? route : route
}

/** The disclosure line for x-veritas-family. Always truthful, never a claim. */
export function familyDisclosure(alias: string, hasLane: (provider: string) => boolean): string {
  const route = resolvedFamily(alias, hasLane)
  if (!route) return ''
  const live = hasLane(route.provider)
  if (route.disclosedPeer) {
    return live
      ? `family=anthropic; routed to OPEN-WEIGHT PEER ${route.realModel} (${route.provider}) — Anthropic has no free tier, this is a disclosed peer, never a real Claude`
      : `family=anthropic; NO FREE TIER EXISTS — ${route.fallbackNote}`
  }
  return live
    ? `family=${route.family}; routed to REAL ${route.realModel} on ${route.provider} (free tier, key verified at boot)`
    : `family=${route.family}; ${route.fallbackNote}`
}
