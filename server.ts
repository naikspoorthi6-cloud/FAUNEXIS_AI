import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import { sanitizeAnalysisResponse } from './src/lib/schemaLimits.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MIN_IMAGE_BYTES = 100;

const RATE_WINDOW_MS = 60_000;
const RATE_MAX_REQUESTS = 30;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function withinRateLimit(clientKey: string): boolean {
  const now = Date.now();
  const entry = rateBuckets.get(clientKey);
  if (!entry || now > entry.resetAt) {
    rateBuckets.set(clientKey, { count: 1, resetAt: now + RATE_WINDOW_MS });
    if (rateBuckets.size > 500) {
      for (const [k, v] of rateBuckets.entries()) {
        if (now > v.resetAt) rateBuckets.delete(k);
      }
    }
    return true;
  }
  if (entry.count >= RATE_MAX_REQUESTS) return false;
  entry.count += 1;
  return true;
}

function createAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    const err = new Error(
      'GEMINI_API_KEY is missing. Add it in Settings > Secrets to run image analysis.',
    ) as Error & { statusCode?: number };
    err.statusCode = 503;
    throw err;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: { 'User-Agent': 'aistudio-build' },
      timeout: 35_000,
    },
  });
}

const SYSTEM_PROMPT = [
  'You inspect photographs for FAUNEXIS AI, an animal identification tool.',
  'Always verify presence of a real animal before identifying anything.',
  'Choose one overall status:',
  '- no_animal: No real animal is visible. Exclude people, toys, stuffed animals, statues, drawings, logos, vehicles, plants, furniture, food, and empty scenery. Return summaryMessage "No Animal Found in This Image." and an empty animals array.',
  '- poor_quality: Image is too blurry, dark, overexposed, or degraded to inspect reliably. Return an empty animals array.',
  '- identified: One real animal is clearly present and identifiable.',
  '- multiple_identified: Two or more distinct real animals are present (same or different species), with at least one identifiable. List up to 15 individuals separately.',
  '- uncertain: One or more real animals are visible, but distance, blur, lighting, or obstruction prevents reliable identification. Return summaryMessage "Animal Detected, but Identification Uncertain." and set identificationStatus to "uncertain" without guessing a species.',
  'Never invent a species, breed, or scientific name when unsure; leave optional taxonomy fields empty.',
  'Describe only colors, markings, and appearance visible in the photo, using #RRGGBB hex codes.',
  'Classify biologicalCategory as one of Mammals, Birds, Reptiles, Amphibians, Fish, Invertebrates, or Unknown.',
  'Provide tight boundingBox coordinates as [ymin, xmin, ymax, xmax] scaled 0 to 1000.',
  'Provide calibrated integer confidence from 0 to 100 with a short confidenceNote explaining visible evidence or uncertainty.',
  'Provide concise naturalHabitat, geographicDistribution, diet, generalCharacteristics, and 3 to 5 interestingFacts for identified animals.',
].join('\n');

const RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    status: {
      type: 'string',
      enum: ['no_animal', 'identified', 'multiple_identified', 'uncertain', 'poor_quality'],
    },
    summaryMessage: { type: 'string' },
    imageQualityNotes: { type: 'string' },
    animals: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          commonName: { type: 'string' },
          scientificName: { type: 'string' },
          species: { type: 'string' },
          breedOrSubspecies: { type: 'string' },
          identificationStatus: { type: 'string', enum: ['identified', 'uncertain'] },
          confidence: { type: 'integer' },
          confidenceNote: { type: 'string' },
          biologicalCategory: {
            type: 'string',
            enum: ['Mammals', 'Birds', 'Reptiles', 'Amphibians', 'Fish', 'Invertebrates', 'Unknown'],
          },
          boundingBox: {
            type: 'array',
            items: { type: 'number' },
          },
          physicalCharacteristics: {
            type: 'object',
            properties: {
              primaryColor: { type: 'string' },
              primaryColorHex: { type: 'string' },
              secondaryColors: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    name: { type: 'string' },
                    hex: { type: 'string' },
                  },
                  required: ['name', 'hex'],
                },
              },
              patternsAndMarkings: { type: 'string' },
              approximateAppearance: { type: 'string' },
            },
            required: [
              'primaryColor',
              'primaryColorHex',
              'secondaryColors',
              'patternsAndMarkings',
              'approximateAppearance',
            ],
          },
          additionalInfo: {
            type: 'object',
            properties: {
              naturalHabitat: { type: 'string' },
              geographicDistribution: { type: 'string' },
              diet: { type: 'string' },
              generalCharacteristics: { type: 'string' },
              interestingFacts: {
                type: 'array',
                items: { type: 'string' },
              },
            },
            required: [
              'naturalHabitat',
              'geographicDistribution',
              'diet',
              'generalCharacteristics',
              'interestingFacts',
            ],
          },
        },
        required: [
          'id',
          'commonName',
          'scientificName',
          'species',
          'breedOrSubspecies',
          'identificationStatus',
          'confidence',
          'confidenceNote',
          'biologicalCategory',
          'boundingBox',
          'physicalCharacteristics',
          'additionalInfo',
        ],
      },
    },
  },
  required: ['status', 'summaryMessage', 'imageQualityNotes', 'animals'],
};

async function withRetry<T>(task: () => Promise<T>, retries = 1): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await task();
    } catch (err: unknown) {
      const code =
        (err as { status?: number; statusCode?: number })?.status ??
        (err as { statusCode?: number })?.statusCode ??
        0;
      if (attempt >= retries || ![429, 502, 503, 504].includes(code)) {
        throw err;
      }
      attempt += 1;
      await new Promise((resolve) => setTimeout(resolve, 900 * attempt));
    }
  }
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '15mb' }));

  app.get('/api/health', (_req, res) => {
    const configured =
      Boolean(process.env.GEMINI_API_KEY) && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY';
    res.json({ ok: true, geminiConfigured: configured });
  });

  app.post('/api/analyze-image', async (req, res) => {
    try {
      if (!withinRateLimit(req.ip || 'unknown')) {
        res.status(429).json({ error: 'Too many requests. Please wait a minute and try again.' });
        return;
      }

      const payload = req.body as Record<string, unknown> | null;
      if (!payload || typeof payload !== 'object') {
        res.status(400).json({ error: 'Invalid request body.' });
        return;
      }

      const mimeType =
        typeof payload.mimeType === 'string' ? payload.mimeType.trim().toLowerCase() : '';
      const rawImage = typeof payload.imageBase64 === 'string' ? payload.imageBase64.trim() : '';

      if (!ALLOWED_MIME_TYPES.has(mimeType)) {
        res.status(400).json({ error: 'Please upload a JPEG, PNG, or WebP photograph.' });
        return;
      }

      const cleanBase64 = rawImage.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '');
      if (!cleanBase64 || !/^[A-Za-z0-9+/=\r\n]+$/.test(cleanBase64)) {
        res.status(400).json({ error: 'Invalid base64 image payload.' });
        return;
      }

      const byteLength = Math.floor((cleanBase64.length * 3) / 4);
      if (byteLength < MIN_IMAGE_BYTES || byteLength > MAX_IMAGE_BYTES) {
        res.status(400).json({ error: 'Image size must be between 100 bytes and 10 MB.' });
        return;
      }

      let hintLine = '';
      if (Array.isArray(payload.liveHints) && payload.liveHints.length > 0) {
        const items = payload.liveHints.slice(0, 15).map((entry) => {
          const item = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
          const label = typeof item.label === 'string' ? item.label.slice(0, 40) : 'animal';
          const pct = typeof item.confidence === 'number' ? Math.round(item.confidence * 100) : 0;
          return `${label} (${pct}%)`;
        });
        hintLine = ` Unverified on-device camera hints: ${items.join(', ')}. Verify independently and reject any false positives.`;
      }

      const ai = createAiClient();
      const callVision = (model: 'gemini-4-hydrogen' | 'gemini-3.5-flash-lite', thinking: 'medium' | 'low') =>
        ai.interactions.create({
          model,
          system_instruction: SYSTEM_PROMPT,
          store: false,
          generation_config: { thinking_level: thinking },
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: RESPONSE_SCHEMA,
          },
          input: [
            {
              type: 'image',
              mime_type: mimeType,
              data: cleanBase64,
            },
            {
              type: 'text',
              text: `Check whether any real animal appears in this photograph. If present, locate and describe each distinct animal.${hintLine}`,
            },
          ],
        });

      let interaction;
      try {
        interaction = await callVision('gemini-4-hydrogen', 'medium');
      } catch (primaryErr: unknown) {
        const errObj = primaryErr as { status?: number; statusCode?: number; name?: string; message?: string };
        const primaryCode = errObj?.status ?? errObj?.statusCode ?? 0;
        const isTimeout =
          errObj?.name === 'AbortError' ||
          errObj?.name === 'TimeoutError' ||
          (typeof errObj?.message === 'string' && errObj.message.toLowerCase().includes('timeout'));
        if (primaryCode === 503 || primaryCode === 504 || isTimeout) {
          console.warn('[/api/analyze-image] Primary model busy/timed out; retrying with gemini-3.5-flash-lite.');
          interaction = await withRetry(() => callVision('gemini-3.5-flash-lite', 'low'), 1);
        } else {
          throw primaryErr;
        }
      }

      const text = interaction.output_text?.trim();
      if (!text) {
        res.status(502).json({ error: 'Empty response from vision service. Please try again.' });
        return;
      }

      const cleaned = text
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();

      let parsed: unknown;
      try {
        parsed = JSON.parse(cleaned);
      } catch {
        res.status(502).json({ error: 'Unexpected analysis format. Please try again.' });
        return;
      }

      res.json(sanitizeAnalysisResponse(parsed));
    } catch (err: unknown) {
      const e = err as { status?: number; statusCode?: number; message?: string };
      const code = e?.status ?? e?.statusCode ?? 500;
      console.error('[/api/analyze-image]', code, e?.message || err);

      if (code === 400 || code === 403) {
        res.status(code).json({
          error:
            'Analysis failed due to an API key or permission error. Check GEMINI_API_KEY in Settings > Secrets.',
        });
        return;
      }
      if (code === 429) {
        res.status(429).json({
          error:
            'Quota exceeded. Wait briefly or attach a billing-enabled Gemini API key in Settings > Secrets.',
        });
        return;
      }
      if (code === 503) {
        const isMissingKey = e?.message?.includes('GEMINI_API_KEY');
        res.status(503).json({
          error: isMissingKey
            ? e?.message
            : 'The Gemini vision service is temporarily experiencing high demand. Please retry in a moment.',
        });
        return;
      }
      res.status(code >= 400 && code < 600 ? code : 500).json({
        error: 'Unable to analyze this image right now. Check your connection and try again.',
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get(/^(?!\/api\/).*/, (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`FAUNEXIS AI listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Server startup failed:', err);
  process.exit(1);
});
