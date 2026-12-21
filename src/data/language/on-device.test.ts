import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createTranslation,
  detectLanguage,
  PROBE_TIMEOUT_MS,
  summarizeOnDevice,
  summarizerAvailability,
  TRANSLATE_CONCURRENCY,
  translationAvailability,
} from './on-device';

const g = globalThis as Record<string, unknown>;
afterEach(() => {
  delete g['Translator'];
  delete g['LanguageDetector'];
  delete g['Summarizer'];
});

describe('on-device translation', () => {
  it('says unavailable where the browser has no translator, instead of failing', async () => {
    expect(await translationAvailability('tr', 'en')).toBe('unavailable');
    expect(await createTranslation('tr', 'en')).toBeNull();
  });

  it('translates each distinct text once', async () => {
    let calls = 0;
    g['Translator'] = {
      availability: async () => 'available',
      create: async () => ({ translate: async (t: string) => (calls++, `EN:${t}`) }),
    };
    const translate = (await createTranslation('tr', 'en'))!;
    expect(await translate('merhaba')).toBe('EN:merhaba');
    await translate('merhaba');
    expect(calls).toBe(1);
  });

  it('gives null when the model cannot be created (no user gesture, policy)', async () => {
    g['Translator'] = { availability: async () => 'downloadable', create: async () => Promise.reject(new Error('NotAllowedError')) };
    expect(await createTranslation('tr', 'en')).toBeNull();
  });

  it('bounds concurrent translate calls so long chats do not flood the browser queue', async () => {
    let inFlight = 0;
    let peak = 0;
    g['Translator'] = {
      availability: async () => 'available',
      create: async () => ({
        translate: async (t: string) => {
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          await new Promise((r) => setTimeout(r, 5));
          inFlight -= 1;
          return `EN:${t}`;
        },
      }),
    };
    const translate = (await createTranslation('tr', 'en'))!;
    const out = await Promise.all(Array.from({ length: 12 }, (_, i) => translate(`satir ${i}`)));
    expect(out).toHaveLength(12);
    expect(peak).toBeLessThanOrEqual(TRANSLATE_CONCURRENCY);
    expect(peak).toBeGreaterThan(1);
  });
});

describe('detectLanguage', () => {
  it('uses Chrome’s detector when it is confident and destroys the instance afterwards', async () => {
    const destroy = vi.fn();
    g['LanguageDetector'] = {
      availability: async () => 'available',
      create: async () => ({
        detect: async () => [{ detectedLanguage: 'de', confidence: 0.9 }],
        destroy,
      }),
    };
    expect(await detectLanguage('Guten Tag')).toBe('de');
    expect(destroy).toHaveBeenCalledOnce();
  });

  it('recognises Turkish by its letters where there is no detector', async () => {
    expect(await detectLanguage('Şemayı nasıl sadeleştiririm, örnek verir misin?')).toBe('tr');
    expect(await detectLanguage('How do I simplify the scheme?')).toBeNull();
  });
});

describe('a browser model that never answers', () => {
  // Seen in CI: the API exists, its model does not, and the call never
  // settles — the fork dialog, waiting on it, never opened.
  const never = () => new Promise<never>(() => undefined);

  it('is taken as unavailable, promptly', async () => {
    vi.useFakeTimers();
    try {
      g['Translator'] = { availability: never, create: never };
      const answer = translationAvailability('tr', 'en');
      await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT_MS + 1);
      expect(await answer).toBe('unavailable');
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves language detection to the heuristic', async () => {
    vi.useFakeTimers();
    try {
      g['LanguageDetector'] = { availability: never, create: never };
      const answer = detectLanguage('Şemayı nasıl sadeleştiririm?');
      await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT_MS + 1);
      expect(await answer).toBe('tr');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('on-device summarization', () => {
  it('reports unavailable and returns null when Chrome Summarizer API is absent', async () => {
    expect(await summarizerAvailability('en')).toBe('unavailable');
    expect(await summarizeOnDevice('user: hi\n\nassistant: hello')).toBeNull();
  });

  it('falls back to default language when requested outputLanguage is unsupported', async () => {
    const availability = vi.fn(async (opts?: { outputLanguage?: string }) =>
      opts?.outputLanguage === 'tr' ? 'unavailable' : 'available',
    );
    const destroy = vi.fn();
    const create = vi.fn(async () => ({
      summarize: async () => '- Goal: build a bridge.',
      destroy,
    }));
    g['Summarizer'] = { availability, create };

    expect(await summarizerAvailability('tr')).toBe('available');
    const summary = await summarizeOnDevice('user: merhaba', { outputLanguage: 'tr' });
    expect(summary).toBe('- Goal: build a bridge.');
    expect(create).toHaveBeenCalledWith(expect.not.objectContaining({ outputLanguage: 'tr' }));
    expect(destroy).toHaveBeenCalledOnce();
  });

  it('splits transcripts that exceed inputQuota into chunks and synthesizes the partial briefs', async () => {
    const seen: string[] = [];
    const destroy = vi.fn();
    g['Summarizer'] = {
      availability: async () => 'available',
      create: async () => ({
        inputQuota: 100,
        measureInputUsage: async (input: string) => input.length,
        summarize: async (input: string) => {
          seen.push(input);
          return `BRIEF(${input.slice(0, 8)})`;
        },
        destroy,
      }),
    };

    const transcript = [
      'user: first turn with plenty of details to fill a chunk',
      'assistant: second turn with another block of details',
      'user: third turn asking for the final step now',
    ].join('\n\n');

    const summary = await summarizeOnDevice(transcript);
    // At least 2 chunk calls + 1 synthesis merge call.
    expect(seen.length).toBeGreaterThanOrEqual(3);
    expect(seen.at(-1)).toContain('BRIEF(');
    expect(summary).toContain('BRIEF(');
    expect(destroy).toHaveBeenCalledOnce();
  });

  it('returns null promptly when Summarizer.availability hangs', async () => {
    vi.useFakeTimers();
    try {
      g['Summarizer'] = {
        availability: () => new Promise<never>(() => undefined),
        create: () => new Promise<never>(() => undefined),
      };
      const answer = summarizerAvailability('en');
      await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT_MS + 1);
      expect(await answer).toBe('unavailable');
    } finally {
      vi.useRealTimers();
    }
  });
});
