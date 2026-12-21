/**
 * Chrome's built-in, on-device translation and language detection.
 *
 * The models run on the user's machine (Chrome 138+): nothing is sent to a
 * translation service, which is the only way translating a conversation fits
 * an extension whose promise is that conversations stay local. Where the API
 * is missing — another browser, an older Chrome, a managed policy — every
 * function here says so rather than failing, and the option is not offered.
 */

export type Availability = 'available' | 'downloadable' | 'downloading' | 'unavailable';

interface TranslatorInstance {
  translate(text: string): Promise<string>;
  destroy?(): void;
}

interface MonitorTarget {
  addEventListener(type: 'downloadprogress', listener: (event: { loaded: number }) => void): void;
}

interface TranslatorStatic {
  availability(options: { sourceLanguage: string; targetLanguage: string }): Promise<Availability>;
  create(options: {
    sourceLanguage: string;
    targetLanguage: string;
    monitor?: (target: MonitorTarget) => void;
  }): Promise<TranslatorInstance>;
}

interface DetectorInstance {
  detect(text: string): Promise<{ detectedLanguage: string; confidence: number }[]>;
  destroy?(): void;
}

interface DetectorStatic {
  availability(): Promise<Availability>;
  create(): Promise<DetectorInstance>;
}

interface SummarizerCreateOptions {
  type?: 'tldr' | 'key-points' | 'teaser' | 'headline';
  format?: 'markdown' | 'plain-text';
  length?: 'short' | 'medium' | 'long';
  sharedContext?: string;
  outputLanguage?: string;
  monitor?: (target: MonitorTarget) => void;
}

interface SummarizerInstance {
  summarize(input: string, options?: { context?: string }): Promise<string>;
  inputQuota?: number;
  measureInputUsage?(input: string, options?: { context?: string }): Promise<number>;
  destroy?(): void;
}

interface SummarizerStatic {
  availability(options?: SummarizerCreateOptions): Promise<Availability>;
  create(options?: SummarizerCreateOptions): Promise<SummarizerInstance>;
}

/**
 * How long a question to the browser's models may take. Seen in CI: where
 * the API exists but its model does not, a call can simply never answer —
 * and the fork dialog, waiting on it, never opened. A question that is not
 * answered in time is answered "no".
 */
export const PROBE_TIMEOUT_MS = 1500;
/** Creating a translator may download a model; past this it is given up on. */
export const CREATE_TIMEOUT_MS = 120_000;
/** One piece of text; a paragraph translates in well under a second. */
export const TRANSLATE_TIMEOUT_MS = 30_000;
/** One on-device summarization call (Gemini Nano). */
export const SUMMARIZE_ON_DEVICE_TIMEOUT_MS = 60_000;
/** Fallback character cap per chunk when the browser does not expose inputQuota. */
const FALLBACK_CHUNK_CHARS = 12_000;
const SUMMARIZER_SHARED_CONTEXT =
  'AI chat transcript being handed off to another assistant. Preserve goals, confirmed decisions, rejected options, constraints, code identifiers, and the open question; drop pleasantries and superseded guesses.';
/**
 * Maximum concurrent calls sent to Chrome's on-device translator at once.
 * Flooding hundreds of lines simultaneously queues them inside the browser
 * while each call's timeout is already ticking; bounding concurrency starts
 * each timer only when that piece actually runs.
 */
export const TRANSLATE_CONCURRENCY = 4;

/** Runs at most `limit` async tasks at a time, preserving FIFO order. */
function limitConcurrency(limit: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const queue: (() => void)[] = [];
  const next = () => {
    active -= 1;
    queue.shift()?.();
  };
  return <T>(task: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const run = () => {
        active += 1;
        task().then(
          (value) => {
            next();
            resolve(value);
          },
          (error: unknown) => {
            next();
            reject(error);
          },
        );
      };
      if (active < limit) run();
      else queue.push(run);
    });
}

/** `promise`, or `fallback` if it has not settled within `ms`. */
export function within<T>(ms: number, promise: Promise<T>, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

const api = () =>
  globalThis as unknown as {
    Translator?: TranslatorStatic;
    LanguageDetector?: DetectorStatic;
    Summarizer?: SummarizerStatic;
  };

/** Whether this pair can be translated here, and whether a model must download first. */
export async function translationAvailability(source: string, target: string): Promise<Availability> {
  const { Translator } = api();
  if (!Translator) return 'unavailable';
  return within(
    PROBE_TIMEOUT_MS,
    Translator.availability({ sourceLanguage: source, targetLanguage: target }),
    'unavailable',
  );
}

/**
 * A translate function for one pair. Creating it may download the model the
 * first time, which Chrome allows only right after a user gesture — so this
 * is called from the change of the option itself. Repeated texts are
 * translated once.
 */
export async function createTranslation(
  source: string,
  target: string,
  onProgress?: (fraction: number) => void,
): Promise<((text: string) => Promise<string>) | null> {
  const { Translator } = api();
  if (!Translator) return null;
  const instance = await within<TranslatorInstance | null>(
    CREATE_TIMEOUT_MS,
    Translator.create({
      sourceLanguage: source,
      targetLanguage: target,
      ...(onProgress
        ? { monitor: (m: MonitorTarget) => m.addEventListener('downloadprogress', (e) => onProgress(e.loaded)) }
        : {}),
    }),
    null,
  );
  if (!instance) return null;
  const done = new Map<string, Promise<string>>();
  const schedule = limitConcurrency(TRANSLATE_CONCURRENCY);
  return (text) => {
    // A text the translator does not answer for in time goes untranslated:
    // the original is always a correct thing to send. The timeout begins only
    // when the bounded queue actually dispatches this piece.
    if (!done.has(text)) {
      done.set(
        text,
        schedule(() => within(TRANSLATE_TIMEOUT_MS, instance.translate(text), text)),
      );
    }
    return done.get(text)!;
  };
}

/**
 * The conversation's language, from what the user wrote. Chrome's detector
 * where it exists; otherwise only Turkish is recognised, by its letters —
 * the case this was built for — and anything else is left undetected.
 */
export async function detectLanguage(sample: string): Promise<string | null> {
  const text = sample.slice(0, 4000);
  if (!text.trim()) return null;
  const { LanguageDetector } = api();
  if (LanguageDetector) {
    const detected = await within(
      PROBE_TIMEOUT_MS,
      (async () => {
        if ((await LanguageDetector.availability()) !== 'available') return null;
        const detector = await LanguageDetector.create();
        try {
          const [best] = await detector.detect(text);
          return best && best.confidence >= 0.6 ? (best.detectedLanguage.split('-')[0] ?? null) : null;
        } finally {
          detector.destroy?.();
        }
      })(),
      null,
    );
    if (detected) return detected;
  }
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  const turkish = text.match(/[ğĞışŞİçÇöÖüÜ]/g)?.length ?? 0;
  return letters > 0 && turkish / letters > 0.01 ? 'tr' : null;
}

function summarizerOptions(outputLanguage?: string): SummarizerCreateOptions {
  return {
    type: 'key-points',
    format: 'markdown',
    length: 'long',
    sharedContext: SUMMARIZER_SHARED_CONTEXT,
    ...(outputLanguage ? { outputLanguage } : {}),
  };
}

/**
 * Whether Chrome's built-in on-device Summarizer API (Gemini Nano, Chrome 138+)
 * is usable here. Zero API key and nothing leaves the device.
 */
export async function summarizerAvailability(outputLanguage?: string): Promise<Availability> {
  const { Summarizer } = api();
  if (!Summarizer) return 'unavailable';
  const timedOut = Symbol('timeout');
  const primary = await within<Availability | typeof timedOut>(
    PROBE_TIMEOUT_MS,
    Summarizer.availability(summarizerOptions(outputLanguage)),
    timedOut,
  );
  if (primary === timedOut) return 'unavailable';
  if (primary !== 'unavailable' || !outputLanguage) return primary;
  // On-device models support a smaller set of explicit output languages; fall
  // back to default output if the requested language is unsupported.
  return within(PROBE_TIMEOUT_MS, Summarizer.availability(summarizerOptions()), 'unavailable');
}

/**
 * Summarizes a transcript locally with Chrome's on-device Summarizer API.
 * Automatically splits transcripts that exceed `inputQuota` at paragraph
 * boundaries and synthesizes the partial briefs into one handoff note.
 */
export async function summarizeOnDevice(
  transcript: string,
  options?: { outputLanguage?: string; onProgress?: (fraction: number) => void },
): Promise<string | null> {
  const { Summarizer } = api();
  if (!Summarizer || !transcript.trim()) return null;

  const monitor = options?.onProgress
    ? { monitor: (m: MonitorTarget) => m.addEventListener('downloadprogress', (e) => options.onProgress!(e.loaded)) }
    : {};

  // Check if the preferred outputLanguage is supported; otherwise omit it so
  // Chrome uses its default model configuration.
  let createOpts = { ...summarizerOptions(options?.outputLanguage), ...monitor };
  if (options?.outputLanguage) {
    const langAvail = await within(
      PROBE_TIMEOUT_MS,
      Summarizer.availability(summarizerOptions(options.outputLanguage)),
      'unavailable',
    );
    if (langAvail === 'unavailable') createOpts = { ...summarizerOptions(), ...monitor };
  }

  const instance = await within<SummarizerInstance | null>(
    CREATE_TIMEOUT_MS,
    Summarizer.create(createOpts),
    null,
  );
  if (!instance) return null;

  try {
    const chunks = await splitForQuota(transcript, instance);
    if (chunks.length === 1) {
      const result = await within<string | null>(
        SUMMARIZE_ON_DEVICE_TIMEOUT_MS,
        instance.summarize(chunks[0]!),
        null,
      );
      return result?.trim() || null;
    }

    const partials: string[] = [];
    for (const chunk of chunks) {
      const part = await within<string | null>(
        SUMMARIZE_ON_DEVICE_TIMEOUT_MS,
        instance.summarize(chunk, { context: 'Part of a longer AI chat transcript.' }),
        null,
      );
      if (!part?.trim()) return null;
      partials.push(part.trim());
    }

    const combined = partials.join('\n\n');
    const merged = await within<string | null>(
      SUMMARIZE_ON_DEVICE_TIMEOUT_MS,
      instance.summarize(combined, { context: 'Combine these consecutive chat-part summaries into one concise handoff brief.' }),
      null,
    );
    return (merged?.trim() || combined).trim() || null;
  } finally {
    instance.destroy?.();
  }
}

/** Splits `text` on paragraph/turn boundaries so each chunk fits inside `instance.inputQuota`. */
async function splitForQuota(text: string, instance: SummarizerInstance): Promise<string[]> {
  const quota = instance.inputQuota;
  const measure = instance.measureInputUsage?.bind(instance);

  const fits = async (candidate: string): Promise<boolean> => {
    if (quota && measure) {
      const usage = await within(PROBE_TIMEOUT_MS, measure(candidate), Number.POSITIVE_INFINITY);
      return usage <= quota * 0.85;
    }
    if (quota) return candidate.length <= Math.max(1000, Math.floor(quota * 3));
    return candidate.length <= FALLBACK_CHUNK_CHARS;
  };

  if (await fits(text)) return [text];

  const paragraphs = text.split(/\n{2,}/);
  const chunks: string[] = [];
  let current = '';

  for (const para of paragraphs) {
    const next = current ? `${current}\n\n${para}` : para;
    if (await fits(next)) {
      current = next;
      continue;
    }
    if (current) {
      chunks.push(current);
      current = '';
    }
    if (await fits(para)) {
      current = para;
    } else {
      // Single oversized paragraph: slice by character proportion.
      const step = quota ? Math.max(1000, Math.floor(quota * 2.5)) : FALLBACK_CHUNK_CHARS;
      for (let i = 0; i < para.length; i += step) {
        chunks.push(para.slice(i, i + step));
      }
    }
  }
  if (current) chunks.push(current);
  return chunks.length > 0 ? chunks : [text];
}
