/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from 'vitest';
import { configFromPreset, defaultSettings, TranslateService } from '../src';
import { jsonResponse, makeMangaPage, mockOpenAi, toNorm } from './helpers';
import { napiBackend } from './helpers';

const memoryDb = () => {
  const m = new Map<string, unknown>();
  return { get: async (s: string, k: string) => m.get(`${s}/${k}`), put: async (s: string, k: string, v: unknown) => void m.set(`${s}/${k}`, v), delete: async () => undefined, entries: async () => [] } as any;
};

describe('a local model that runs out of video memory', () => {
  it('is retried lighter and the page is still translated', async () => {
    const { bytes, bubbles } = await makeMangaPage();
    let fails = 2;
    const mock = mockOpenAi(() => {
      if (fails-- > 0) return jsonResponse({ error: 'CUDA error: out of memory' }, 500);
      return JSON.stringify({ blocks: bubbles.map((b) => ({ box: toNorm(b.textBox, 800, 1100), text: b.text, translation: 'ПРИВЕТ', type: 'DIALOGUE', vertical: false })), entities: [], summary: '' });
    });
    const settings = { ...defaultSettings(), providers: [{ ...configFromPreset('lmstudio', 'vlm'), id: 'v', vision: true }], visionProviderId: 'v', twoStepTranslation: false, qaMode: 'off' } as any;
    const svc = new TranslateService(memoryDb(), { get: async () => undefined } as any, napiBackend, async () => settings, mock.fetchImpl);
    const stages: string[] = [];
    const { result } = await svc.translate(bytes, 'image/png', { generic: true, onStage: (e) => e.message && stages.push(e.message) });
    expect(result.page.blocks.length).toBe(bubbles.length);
    expect(stages.filter((m) => /видеопамяти/.test(m))).toHaveLength(2);
    // Made lighter: kept under its own key, so the full-quality key is tried again next time.
    expect(result.degraded).toBe(true);
    expect(result.key.endsWith(':lite')).toBe(true);
    const calls = mock.calls.length;
    const again = await svc.translate(bytes, 'image/png', { generic: true });
    expect(again.cached).toBe(false);
    expect(mock.calls.length).toBeGreaterThan(calls);
  });

  it('is reported with its own error code', async () => {
    const { httpError } = await import('../src/llm/http');
    const e = await httpError(jsonResponse({ error: 'model requires more system memory (12.3 GiB) than is available (8.1 GiB)' }, 500), 'Ollama', 'http://127.0.0.1:11434', 'qwen');
    expect(e.code).toBe('OUT_OF_MEMORY');
  });
});

describe('models.json', () => {
  it('the file in the repository is valid and matches the built-in list', async () => {
    const { readFileSync } = await import('node:fs');
    const { validCatalog, MODEL_TIERS } = await import('../src');
    const c = JSON.parse(readFileSync(new URL('../../../models.json', import.meta.url), 'utf8'));
    expect(validCatalog(c)).toBe(true);
    expect(validCatalog({ ...c, tiers: [null] })).toBe(false);
    expect(validCatalog({ ...c, families: [null] })).toBe(false);
    expect(c.tiers.map((t: any) => t.model)).toEqual(MODEL_TIERS.map((t) => t.model));
  });

  it('a better model is offered only when it really is better', async () => {
    const { betterModel, MODEL_TIERS, setCatalog, tierForVram } = await import('../src');
    expect(betterModel('qwen3.5:4b-q4_K_M', MODEL_TIERS, 12)?.model).toBe('qwen3.5:9b-q4_K_M');
    expect(betterModel('qwen3.5:9b-q4_K_M', MODEL_TIERS, 12)).toBeUndefined();
    expect(betterModel('qwen3.5:9b-q8_0', MODEL_TIERS, 12)).toBeUndefined(); // bigger than recommended: user's choice
    expect(betterModel('qwen2.5vl:7b', MODEL_TIERS, 12)?.model).toBe('qwen3.5:9b-q4_K_M'); // older family
    // A downloaded list replaces the built-in one; a broken one is ignored.
    expect(setCatalog({ version: 1, updated: 'x', tiers: [{ vramGb: 2, model: 'next-vl:3b', sizeGb: 2, quality: 'q', secondsPerPage: '1' }], families: [] } as any)).toBe(true);
    expect(tierForVram(12).model).toBe('next-vl:3b');
    expect(setCatalog({ version: 2 } as any)).toBe(false);
    setCatalog(null);
    expect(tierForVram(12).model).toBe('qwen3.5:9b-q4_K_M');
  });
});

describe('filters chosen by the user', () => {
  it('«Только баблы» and «Только выбранный язык» leave other text as it is', async () => {
    const { runStandalonePipeline, configFromPreset, DEFAULT_PROFILES } = await import('../src');
    const { bytes, bubbles } = await makeMangaPage();
    const answer = JSON.stringify({
      blocks: [
        { box: toNorm(bubbles[0].textBox, 800, 1100), text: 'たなかさん待って', translation: 'Танака, подожди!', type: 'DIALOGUE', vertical: true },
        { box: toNorm(bubbles[1].textBox, 800, 1100), text: 'BOOM', translation: 'БУМ', type: 'SFX', vertical: false },
      ],
      entities: [],
      summary: '',
    });
    const run = async (extra: object) => {
      const mock = mockOpenAi(() => answer);
      const out = await runStandalonePipeline(
        { bytes, config: { mode: 'standalone', privacy: 'local', sourceLang: 'ja', targetLang: 'ru', quality: 'balanced', profile: DEFAULT_PROFILES[0], glossary: [], translateSfx: true, sfxStyle: 'translated', vision: { ...configFromPreset('lmstudio', 'vlm'), vision: true }, translator: null, ...extra } as any },
        { backend: napiBackend, fetchImpl: mock.fetchImpl },
      );
      return out.page.blocks.map((b) => b.translate);
    };
    expect(await run({})).toEqual([true, true]);
    expect(await run({ bubblesOnly: true })).toEqual([true, false]);
    expect(await run({ onlySourceLang: true })).toEqual([true, false]); // BOOM is not Japanese
  });
});

describe('text size scale', () => {
  it('a new size redraws the cached page without asking the model again', async () => {
    const { bytes, bubbles } = await makeMangaPage();
    const mock = mockOpenAi(() => JSON.stringify({ blocks: bubbles.map((b) => ({ box: toNorm(b.textBox, 800, 1100), text: b.text, translation: 'ПОДОЖДИ МЕНЯ', type: 'DIALOGUE', vertical: false })), entities: [], summary: '' }));
    const settings = { ...defaultSettings(), providers: [{ ...configFromPreset('lmstudio', 'vlm'), id: 'v', vision: true }], visionProviderId: 'v', twoStepTranslation: false, qaMode: 'off' } as any;
    const svc = new TranslateService(memoryDb(), { get: async () => undefined } as any, napiBackend, async () => settings, mock.fetchImpl);
    const first = await svc.translate(bytes, 'image/png', { generic: true });
    settings.fonts = { ...settings.fonts, scale: 0.7 };
    const second = await svc.translate(bytes, 'image/png', { generic: true });
    expect(mock.calls.length).toBe(1);
    expect(second.cached).toBe(true);
    expect(second.result.key).toBe(first.result.key);
    expect(second.result.fontScale).toBe(0.7);
    expect(second.result.rendered[0].bytes).not.toEqual(first.result.rendered[0].bytes);
  });

  it('scales the automatic size, a size set by hand stays', async () => {
    const { ctxMeasurer, layoutBlock, DEFAULT_STYLE_DEFAULTS } = await import('../src');
    const { createCanvas } = await import('@napi-rs/canvas');
    const m = ctxMeasurer(createCanvas(8, 8).getContext('2d') as any);
    const b: any = { id: 'b', textType: 'DIALOGUE', originalText: 'x', translatedText: 'Привет, как дела?', confidence: 1, language: 'en', bbox: [0, 0, 300, 200], polygon: [], orientation: 0, writingDirection: 'ltr', fontSizeEstimate: 30, bubble: null, translate: true, textBox: [0, 0, 300, 200] };
    const base = layoutBlock(m, b, DEFAULT_STYLE_DEFAULTS).fontSize;
    expect(layoutBlock(m, b, { ...DEFAULT_STYLE_DEFAULTS, fontScale: 0.7 }).fontSize).toBeLessThan(base * 0.75);
    expect(layoutBlock(m, b, { ...DEFAULT_STYLE_DEFAULTS, fontScale: 1.4 }).fontSize).toBeGreaterThan(base);
    expect(layoutBlock(m, { ...b, style: { fontSize: 22 } }, { ...DEFAULT_STYLE_DEFAULTS, fontScale: 0.7 }).fontSize).toBe(22);
  });
});

describe('an answer cut off by a full context window', () => {
  it('Ollama is not asked again when the window has no room left, and never with another window', async () => {
    const { OpenAICompatibleProvider, configFromPreset } = await import('../src');
    const sent: number[] = [];
    const f = async (_u: string, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body));
      sent.push(b.options.num_ctx);
      return jsonResponse(sent.length === 1 ? { message: { content: '{"blocks":[{"box":[1,2' }, done_reason: 'length', prompt_eval_count: 8100, eval_count: 90 } : { message: { content: '{"blocks":[]}' }, done_reason: 'stop', eval_count: 10 });
    };
    const p = new OpenAICompatibleProvider({ ...configFromPreset('ollama', 'qwen3.5:9b'), numCtx: 8192 }, f as any);
    const r = await p.complete({ system: '', messages: [{ role: 'user', content: 'x' }], json: true });
    // 8100 prompt tokens in an 8192 window: a retry with more room could never fit.
    expect(sent).toEqual([8192]);
    expect(r.truncated).toBe(true);
  });
});

describe('a line typed as a sound effect', () => {
  it('is not blown up to fill the panel; a real sound effect still is', async () => {
    const { ctxMeasurer, layoutBlock, DEFAULT_STYLE_DEFAULTS } = await import('../src');
    const { createCanvas } = await import('@napi-rs/canvas');
    const m = ctxMeasurer(createCanvas(8, 8).getContext('2d') as any);
    const b: any = { id: 'b', textType: 'SFX', originalText: 'x', translatedText: 'Ну, кулак научился говорить?', confidence: 1, language: 'en', bbox: [0, 0, 700, 900], polygon: [], orientation: 0, writingDirection: 'ltr', fontSizeEstimate: 30, bubble: null, translate: true, textBox: [0, 0, 700, 900] };
    const phrase = layoutBlock(m, b, DEFAULT_STYLE_DEFAULTS).fontSize;
    const sound = layoutBlock(m, { ...b, translatedText: 'БАМ!' }, DEFAULT_STYLE_DEFAULTS).fontSize;
    expect(phrase).toBeLessThanOrEqual(60);
    expect(sound).toBeGreaterThan(phrase * 1.5);
  });
});

describe('bubble fill («Заполнение бабла»)', () => {
  it('less fill keeps the text further from the bubble edge; more uses more of it, never past the bubble', async () => {
    const { ctxMeasurer, layoutBlock, DEFAULT_STYLE_DEFAULTS } = await import('../src');
    const { createCanvas } = await import('@napi-rs/canvas');
    const m = ctxMeasurer(createCanvas(8, 8).getContext('2d') as any);
    const b: any = { id: 'b', textType: 'DIALOGUE', originalText: 'x', translatedText: 'Привет, как у тебя дела сегодня?', confidence: 1, language: 'en', bbox: [100, 100, 300, 160], polygon: [], orientation: 0, writingDirection: 'ltr', fontSizeEstimate: 30, translate: true, bubble: { box: [60, 60, 380, 240], fill: '#ffffff', safeArea: [100, 100, 300, 160], shape: 'rect' } };
    const width = (l: any) => Math.max(...l.lines.map((x: any) => x.width));
    const normal = layoutBlock(m, b, DEFAULT_STYLE_DEFAULTS);
    const loose = layoutBlock(m, b, { ...DEFAULT_STYLE_DEFAULTS, bubbleFill: 0.7 });
    const dense = layoutBlock(m, b, { ...DEFAULT_STYLE_DEFAULTS, bubbleFill: 1.15 });
    expect(width(loose)).toBeLessThan(width(normal) * 0.85);
    expect(dense.fontSize).toBeGreaterThanOrEqual(normal.fontSize);
    const box = dense.box ?? b.bubble.safeArea;
    expect(box[0]).toBeGreaterThanOrEqual(60);
    expect(box[0] + box[2]).toBeLessThanOrEqual(440);
  });

  it('a new fill redraws the cached page without asking the model again', async () => {
    const { bytes, bubbles } = await makeMangaPage();
    const mock = mockOpenAi(() => JSON.stringify({ blocks: bubbles.map((b) => ({ box: toNorm(b.textBox, 800, 1100), text: b.text, translation: 'ПОДОЖДИ МЕНЯ', type: 'DIALOGUE', vertical: false })), entities: [], summary: '' }));
    const settings = { ...defaultSettings(), providers: [{ ...configFromPreset('lmstudio', 'vlm'), id: 'v', vision: true }], visionProviderId: 'v', twoStepTranslation: false, qaMode: 'off' } as any;
    const svc = new TranslateService(memoryDb(), { get: async () => undefined } as any, napiBackend, async () => settings, mock.fetchImpl);
    const first = await svc.translate(bytes, 'image/png', { generic: true });
    settings.fonts = { ...settings.fonts, fill: 0.7 };
    const second = await svc.translate(bytes, 'image/png', { generic: true });
    expect(mock.calls.length).toBe(1);
    expect(second.result.key).toBe(first.result.key);
    expect(second.result.rendered[0].bytes).not.toEqual(first.result.rendered[0].bytes);
  });
});
