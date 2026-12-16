import * as ort from 'onnxruntime-web';
import { pipeline, env } from '@xenova/transformers';
import { loadOrFetchModel, getMetadataFromCache, saveMetadataToCache } from './offlineModelStorage';

// DistilBERT is downloaded from Hugging Face on first use, then kept in the browser cache
env.allowLocalModels = false;
env.useBrowserCache = true;

ort.env.wasm.numThreads = 1;
ort.env.wasm.simd = true;

export type Severity = 'Critical' | 'High' | 'Moderate' | 'Low' | 'Unknown';

export interface ModelPrediction {
    label: string;
    confidence: number; // softmax score, 0-1. It is not a calibrated probability.
    isClinical: boolean;
    modelSource: string;
}

export interface ScanConfig {
    selectedModel: 'ensemble' | 'envnet' | 'dermavector';
    sensitivityThreshold: number; // 0.30 - 0.95
    qualityGateEnabled: boolean;
}

export interface ScanResult {
    /** The best match at or above the threshold. Undefined means the scan is inconclusive. */
    finding?: ModelPrediction;
    consensusLabel: string;
    consensusSeverity: Severity;
    /** Top three guesses of every model that ran, whether or not they passed the threshold. */
    predictions: ModelPrediction[];
    recommendedAction: string;
    actionChecklist: string[];
}

/**
 * `accuracy` is the top-1 accuracy recorded in training_pipeline/processed/metrics/ and evaluation_reports/.
 */
const VISION_MODELS = {
    envnet: {
        source: 'GeoSick-EnvNet (65 classes)', isClinical: false, accuracy: 7.0,
        cacheKey: 'environmental_onnx', url: '/models/geosick_environmental_model.onnx',
        classesKey: 'env_classes', classesUrl: '/models/geosick_environmental_model_classes.json'
    },
    dermavector: {
        source: 'GeoSick-ClinicalNet (200 classes)', isClinical: true, accuracy: 17.3,
        cacheKey: 'clinical_onnx', url: '/models/geosick_clinical_model.onnx',
        classesKey: 'clinical_classes', classesUrl: '/models/geosick_clinical_model_classes.json'
    }
} as const;

export const MODEL_ACCURACY = { envnet: VISION_MODELS.envnet.accuracy, dermavector: VISION_MODELS.dermavector.accuracy };

type VisionModel = { session: ort.InferenceSession; classes: Record<string, string> };
const loadedModels: Partial<Record<keyof typeof VISION_MODELS, Promise<VisionModel>>> = {};

async function loadClasses(cacheKey: string, url: string): Promise<Record<string, string>> {
    const cached = await getMetadataFromCache<{ idx_to_class: Record<string, string> }>(cacheKey);
    if (cached?.idx_to_class) return cached.idx_to_class;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Could not load ${url} (HTTP ${res.status})`);
    const data = await res.json();
    await saveMetadataToCache(cacheKey, data);
    return data.idx_to_class;
}

function loadVisionModel(key: keyof typeof VISION_MODELS): Promise<VisionModel> {
    const spec = VISION_MODELS[key];
    return loadedModels[key] ??= (async () => {
        const [buffer, classes] = await Promise.all([
            loadOrFetchModel(spec.cacheKey, spec.url),
            loadClasses(spec.classesKey, spec.classesUrl)
        ]);
        const session = await ort.InferenceSession.create(buffer, { executionProviders: ['wasm'] });
        return { session, classes };
    })().catch(err => {
        delete loadedModels[key]; // allow a retry
        throw err;
    });
}

/**
 * Converts an image into an ONNX Float32 Tensor (1 x 3 x 224 x 224) with ImageNet normalization
 */
async function imageToTensor(imageSrc: string): Promise<ort.Tensor | null> {
    return new Promise((resolve) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
            const canvas = document.createElement('canvas');
            canvas.width = 224;
            canvas.height = 224;
            const ctx = canvas.getContext('2d');
            if (!ctx) {
                resolve(null);
                return;
            }

            ctx.drawImage(img, 0, 0, 224, 224);
            const imgData = ctx.getImageData(0, 0, 224, 224).data;

            const floatArr = new Float32Array(3 * 224 * 224);
            const mean = [0.485, 0.456, 0.406];
            const std = [0.229, 0.224, 0.225];

            for (let i = 0; i < 224 * 224; i++) {
                const r = imgData[i * 4] / 255.0;
                const g = imgData[i * 4 + 1] / 255.0;
                const b = imgData[i * 4 + 2] / 255.0;

                floatArr[i] = (r - mean[0]) / std[0]; // R channel (plane 0)
                floatArr[224 * 224 + i] = (g - mean[1]) / std[1]; // G channel (plane 1)
                floatArr[2 * 224 * 224 + i] = (b - mean[2]) / std[2]; // B channel (plane 2)
            }

            const tensor = new ort.Tensor('float32', floatArr, [1, 3, 224, 224]);
            resolve(tensor);
        };
        img.onerror = () => resolve(null);
        img.src = imageSrc.startsWith('data:') ? imageSrc : `data:image/jpeg;base64,${imageSrc}`;
    });
}

/**
 * Applies Softmax to raw logits
 */
function softmax(logits: Float32Array | number[]): number[] {
    const max = Math.max(...logits);
    const exps = Array.from(logits).map(l => Math.exp(l - max));
    const sum = exps.reduce((a, b) => a + b, 0);
    return exps.map(e => e / (sum || 1));
}

async function classify(key: keyof typeof VISION_MODELS, tensor: ort.Tensor): Promise<ModelPrediction[]> {
    const { session, classes } = await loadVisionModel(key);
    const results = await session.run({ [session.inputNames[0]]: tensor });
    const probs = softmax(results[session.outputNames[0]].data as Float32Array);
    return probs
        .map((confidence, idx) => ({
            label: (classes[String(idx)] || `class ${idx}`).replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()),
            confidence,
            isClinical: VISION_MODELS[key].isClinical,
            modelSource: VISION_MODELS[key].source
        }))
        .sort((a, b) => b.confidence - a.confidence)
        .slice(0, 3);
}

function describeFinding({ label, isClinical }: ModelPrediction): Pick<ScanResult, 'consensusSeverity' | 'recommendedAction' | 'actionChecklist'> {
    const name = label.toLowerCase();
    if (isClinical) {
        return {
            consensusSeverity: /carcinoma|melanoma|sarcoma|lymphoma|cellulitis/.test(name) ? 'High' : 'Moderate',
            recommendedAction: 'This is a guess, not a diagnosis. Show the skin change to a doctor. If the photo is not of skin, ignore this match.',
            actionChecklist: [
                'Book a visit with a doctor or dermatologist.',
                'Go soon if the spot is new, changing, bleeding or not healing.',
                'Do not start a treatment based on this scan.'
            ]
        };
    }
    if (/clean|sanitized|maintained/.test(name)) {
        return {
            consensusSeverity: 'Low',
            recommendedAction: 'The photo matched a clean area. The model can miss hazards, so check in person too.',
            actionChecklist: ['Check for standing water, open drains and waste yourself.']
        };
    }
    if (/water|puddle|pond|mosquito|tyre|tire|container|tank|flood/.test(name)) {
        return {
            consensusSeverity: 'High',
            recommendedAction: 'Standing water can breed mosquitoes. Empty, cover or drain it if that is safe.',
            actionChecklist: [
                'Empty or cover containers that hold water.',
                'Use mosquito repellent and nets.',
                'Report water you cannot drain yourself to your local authority.'
            ]
        };
    }
    if (/smog|smoke|exhaust|dust|gas|burning|emission/.test(name)) {
        return {
            consensusSeverity: 'High',
            recommendedAction: 'Avoid breathing this air. Move away and check official air quality figures for your area.',
            actionChecklist: ['Move indoors or upwind.', 'Wear a well-fitting N95 or FFP2 mask outside.', 'Get medical help for breathing difficulty.']
        };
    }
    return {
        consensusSeverity: /sewage|sewer|chemical|asbestos|manhole/.test(name) ? 'Critical' : 'High',
        recommendedAction: 'Keep away from the area and report it to your local authority.',
        actionChecklist: ['Do not touch the waste or water.', 'Keep children and animals away.', 'Wash your hands with soap after any contact.']
    };
}

/** Picks the result from the raw guesses. Without a guess above the threshold it stays inconclusive. */
export function summariseScan(predictions: ModelPrediction[], threshold: number): ScanResult {
    const best = [...predictions].sort((a, b) => b.confidence - a.confidence)[0];
    if (!best || best.confidence < threshold) {
        return {
            consensusLabel: 'Inconclusive: nothing identified',
            consensusSeverity: 'Unknown',
            predictions,
            recommendedAction: 'The models were not confident about this photo. This does not mean it is safe.',
            actionChecklist: [
                'Retake the photo closer, in good light, with one subject in view.',
                'Check a possible hazard in person, or ask your local authority.',
                'Show any skin change that worries you to a doctor.'
            ]
        };
    }
    return { finding: best, consensusLabel: best.label, predictions, ...describeFinding(best) };
}

/**
 * Runs the selected ONNX models on the whole photo, the way they were trained.
 * Throws when a selected model cannot be loaded.
 */
export async function runVisionScan(imageBase64: string, config: ScanConfig): Promise<ScanResult> {
    const tensor = await imageToTensor(imageBase64);
    if (!tensor) throw new Error('This photo could not be read.');
    const keys = config.selectedModel === 'ensemble' ? ['envnet', 'dermavector'] as const : [config.selectedModel];
    const predictions: ModelPrediction[] = [];
    for (const key of keys) predictions.push(...await classify(key, tensor)); // one wasm thread: run in turn
    return summariseScan(predictions, config.sensitivityThreshold);
}

interface SentimentOutput {
    label: 'POSITIVE' | 'NEGATIVE' | string;
    score: number;
}

let sentimentClassifierPipeline: any = null;
let isSentimentLoading = false;

/**
 * Loads the DistilBERT sentiment classifier from Hugging Face on first use
 */
export async function getSentimentClassifier() {
    if (sentimentClassifierPipeline) return sentimentClassifierPipeline;
    if (isSentimentLoading) {
        while (isSentimentLoading) {
            await new Promise(r => setTimeout(r, 100));
        }
        return sentimentClassifierPipeline;
    }

    try {
        isSentimentLoading = true;
        sentimentClassifierPipeline = await pipeline('sentiment-analysis', 'Xenova/distilbert-base-uncased-finetuned-sst-2-english', {
            quantized: true,
        });
        return sentimentClassifierPipeline;
    } catch (err) {
        console.warn('DistilBERT could not be loaded, using keyword rules only:', err);
        return null;
    } finally {
        isSentimentLoading = false;
    }
}

/**
 * Crops an image at different spatial scales using in-memory HTML Canvas
 */
export async function generateMultiScaleCrops(imageBase64: string): Promise<{
    macro: string;
    roi: string;
    micro: string;
}> {
    return new Promise((resolve) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
            const canvas = document.createElement('canvas');
            const ctx = canvas.getContext('2d');
            if (!ctx) {
                resolve({ macro: imageBase64, roi: imageBase64, micro: imageBase64 });
                return;
            }

            const w = img.naturalWidth || img.width;
            const h = img.naturalHeight || img.height;

            // 1. Macro: Full view scaled standard
            canvas.width = 448;
            canvas.height = 448;
            ctx.drawImage(img, 0, 0, 448, 448);
            const macro = canvas.toDataURL('image/jpeg', 0.88);

            // 2. ROI: Center 60% zoom (1.67x)
            ctx.clearRect(0, 0, 448, 448);
            const roiX = w * 0.2;
            const roiY = h * 0.2;
            const roiW = w * 0.6;
            const roiH = h * 0.6;
            ctx.drawImage(img, roiX, roiY, roiW, roiH, 0, 0, 448, 448);
            const roi = canvas.toDataURL('image/jpeg', 0.88);

            // 3. Micro: Center 30% deep-focus zoom (3.33x)
            ctx.clearRect(0, 0, 448, 448);
            const micX = w * 0.35;
            const micY = h * 0.35;
            const micW = w * 0.3;
            const micH = h * 0.3;
            ctx.drawImage(img, micX, micY, micW, micH, 0, 0, 448, 448);
            const micro = canvas.toDataURL('image/jpeg', 0.88);

            resolve({ macro, roi, micro });
        };
        img.onerror = () => resolve({ macro: imageBase64, roi: imageBase64, micro: imageBase64 });
        img.src = imageBase64.startsWith('data:') ? imageBase64 : `data:image/jpeg;base64,${imageBase64}`;
    });
}

/**
 * Runs forward-pass tensor inference for text sentiment & emotional state via WebAssembly
 */
export async function runSentimentTensorInference(text: string): Promise<SentimentOutput | null> {
    try {
        const classifier = await getSentimentClassifier();
        if (!classifier) return null;
        const results = await classifier(text.slice(0, 512));
        if (Array.isArray(results) && results.length > 0) {
            return results[0] as SentimentOutput;
        }
        return null;
    } catch (error) {
        console.warn('Sentiment model failed, using keyword rules only:', error);
        return null;
    }
}
