# Context Handoff, Multi-Turn Degradation, and the Late-2026 Landscape

*Research note, 20 December 2026. Companion to [dil-token-verimliligi.md](dil-token-verimliligi.md).
Covers why structured conversation handoffs improve answer quality (not only token cost), how
on-device browser AI changes local-only summarization, and how this extension compares to similar
tools as of December 2026.*

## 1. Why clean handoffs beat raw context stuffing

Two 2025–2026 lines of research change how conversation transfer should be understood:

- **Multi-turn degradation — Laban et al. (2025/2026), *LLMs Get Lost in Multi-Turn Conversation*
  ([arXiv:2505.06120](https://arxiv.org/abs/2505.06120)):** Across 200,000+ simulated
  conversations and 15 open- and closed-weight models, multi-turn performance dropped by an average
  of **39%** compared to single-turn equivalents. The drop is driven by unreliability rather than
  capability loss: models make premature assumptions in early turns, accumulate "answer bloat", and
  fail to recover even after later corrections.
- **Context rot — Chroma Research (2025), *Context Rot*:** Even on models advertising 1M-token
  context windows, reasoning accuracy decays well before the hard ceiling as distractors,
  superseded turns, and loosely related history accumulate — extending the classic *Lost in the
  Middle* effect into practical conversation lengths.
- **Cross-lingual token arbitrage — Çolak (June 2026,
  [arXiv:2606.03618](https://arxiv.org/abs/2606.03618)):** Pre-flight local translation to English
  plus structured context packaging cut prompt tokens by **34–47%** on multilingual coding agents
  (including Turkish) while maintaining or improving task accuracy. Crucially, the pipeline enforces
  a **token-budget regression guard** so a rewrite is never shipped if it inflates token count.
- **Cross-lingual retrieval mismatch — Gupta et al. (2025,
  [arXiv:2507.22923](https://arxiv.org/abs/2507.22923)):** Translating a conversation into English
  while leaving attached documents in the user's original language breaks lexical matching unless
  retrieval queries cover both languages.

### Direct engineering implications implemented in this codebase

| Research finding | Implementation in `unshackled-llm-bridge` |
|---|---|
| Early wrong guesses poison multi-turn chats (Laban et al.) | Summarizer prompts explicitly instruct dropping dead-end/superseded assistant paths while preserving confirmed decisions and rejected options. |
| Token-budget regression guard (Çolak 2026) | `fork.ts` compares estimated tokens before and after compact-context translation; if translation does not save tokens, the original text is kept untouched. |
| LaTeX/structured syntax damage during NMT | `compact.ts` preserves display math (`$$…$$`) and inline math (`$…$`) alongside code fences, inline code, URLs, and emails. |
| Cross-lingual document retrieval mismatch (Gupta et al.) | `fork.ts` ranks document landmarks against **both** the original conversation and the compacted translation, so Turkish documents match Turkish terms even when compact context is enabled. |
| Truncation & budget efficiency | `limits.ts` uses water-filling budget allocation (short messages keep 100% of their text; remaining budget goes to long messages) and closes/balances Markdown code fences around truncation markers. `landmarks.ts` water-fills unused budget across documents and weights recent turns higher. |

## 2. On-device browser AI (Chrome 138+ through late 2026)

Chrome's desktop Built-in AI suite stabilized three task-specific APIs starting in Chrome 138:

1. **LanguageDetector API** — lightweight local language detection (already used in
   `src/data/language/on-device.ts`).
2. **Translator API** — lightweight on-device expert translation models (already used for compact
   context; updated with bounded concurrency to prevent queue timeouts on long chats and explicit
   resource cleanup via `destroy()`).
3. **Summarizer API** — on-device summarization powered by Gemini Nano, exposing
   `Summarizer.availability(options)`, `Summarizer.create(options)`, `inputQuota`,
   `measureInputUsage(text)`, `summarize(text, { context })`, and `destroy()`.

Because Summarizer runs completely on the user's device, it fits ADR-001 (local-only, zero
telemetry, no conversation data leaving the browser). Wiring it as a zero-key local path means
users without an Anthropic API key still get summary-mode handoffs — with automatic chunking when a
transcript exceeds `inputQuota` — while users who configure an Anthropic key keep frontier-model
summaries.

## 3. Similar tools and competitive landscape (December 2026)

| Category / Tool | Approach | Where `unshackled-llm-bridge` differs |
|---|---|---|
| **Provider native imports** (Gemini Import, Claude Import) | One-way import of history or memory into one vendor's product. | Provider-neutral, **round-trip** (carry answers back to the origin thread), **delta relay** (only new turns since last hop), never feeds a training pipeline. |
| **Memory-sync extensions** (MemoryPlugin, PromptPal) | Shared cloud/local memory vault injected into new chats across platforms. | Local-only preference distillation counted from the user's own archive with explicit per-preference evidence and opt-in editing, zero account or cloud sync. |
| **Chat transfer / capsule extensions** (AI Memory Capsule, ThreadPort, Continue AI) | One-way export/summary pasted into a target chat box. | Context travels **attached as a file** (composer stays clean), **document landmarking** (outline + relevant sections for PDF/Office/EPUB), **generic adapter** for arbitrary and local-model sites (e.g. Ollama), **parallel comparison with contradiction-aware answer contrast**. |
| **Local exporters** (ChatCapsule, AI Exporter) | Export transcripts to Markdown/JSON/Obsidian. | Combines local Markdown/JSON archive & export with live cross-platform forking, relay, and attachment replay. |

## References

- Laban et al., *LLMs Get Lost in Multi-Turn Conversation*, Microsoft Research & Salesforce
  Research, 2025/2026 — https://arxiv.org/abs/2505.06120
- Chroma Research, *Context Rot: How Increasing Input Tokens Impacts LLM Performance*, 2025 —
  https://research.trychroma.com/context-rot
- Çolak, *Cross-Lingual Token Arbitrage: Optimizing Code Agent Context Windows via Local LLM
  Preprocessing*, June 2026 — https://arxiv.org/abs/2606.03618
- Gupta et al., *How and Where to Translate? The Impact of Translation Strategies in Cross-lingual
  LLM Prompting*, 2025 — https://arxiv.org/abs/2507.22923
- Chrome for Developers, *Built-in AI: Summarizer, Translator, and Language Detector APIs* (Chrome
  138+) — https://developer.chrome.com/docs/ai/built-in-apis
