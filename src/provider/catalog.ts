import { MODELS } from '../consts';
import { isOfficialDeepSeekBaseUrl } from '../endpoint';
import { logger } from '../logger';
import type { ModelDefinition, ReasoningEffort, ThinkingCapability } from '../types';

export const MODEL_CATALOG_TTL_MS = 15 * 60_000;
const MODEL_CATALOG_ERROR_TTL_MS = 60_000;
const MODEL_CATALOG_TIMEOUT_MS = 5_000;
const OFFICIAL_MODELS_URL = 'https://api.deepseek.com/models';

interface CatalogCache {
	apiKey: string;
	expiresAt: number;
	models?: ReadonlyMap<string, ModelDefinition>;
	inFlight?: Promise<ReadonlyMap<string, ModelDefinition> | undefined>;
}

export class OfficialModelCatalog {
	private cache?: CatalogCache;

	invalidate(): void {
		this.cache = undefined;
	}

	async getModels(
		baseUrl: string,
		apiKey: string | undefined,
		resolveApiModelId: (id: string) => string,
	): Promise<readonly ModelDefinition[]> {
		if (!apiKey || !isOfficialDeepSeekBaseUrl(baseUrl)) {
			return MODELS;
		}

		if (this.cache?.apiKey !== apiKey) {
			this.cache = { apiKey, expiresAt: 0 };
		}
		const cache = this.cache;
		if (!cache.inFlight && Date.now() >= cache.expiresAt) {
			cache.inFlight = refreshModels(cache);
		}
		const discovered = cache.inFlight ? await cache.inFlight : cache.models;
		if (!discovered) {
			return MODELS;
		}

		// Keep bundled entries and legacy aliases usable for existing chats and overrides.
		const models = new Map(MODELS.map((model) => [model.id, model]));
		for (const [id, model] of discovered) {
			if (resolveApiModelId(id) === id) {
				models.set(id, model);
			}
		}
		return [...models.values()];
	}
}

async function refreshModels(cache: CatalogCache) {
	try {
		const response = await fetch(OFFICIAL_MODELS_URL, {
			headers: { Authorization: `Bearer ${cache.apiKey}` },
			redirect: 'error',
			signal: AbortSignal.timeout(MODEL_CATALOG_TIMEOUT_MS),
		});
		if (!response.ok) {
			await response.body?.cancel();
			throw new Error(`HTTP ${response.status}`);
		}
		cache.models = parseModels(await response.json());
		cache.expiresAt = Date.now() + MODEL_CATALOG_TTL_MS;
	} catch (error) {
		cache.expiresAt = Date.now() + MODEL_CATALOG_ERROR_TTL_MS;
		logger.warn('Failed to refresh the DeepSeek model catalog; using available model data', error);
	} finally {
		cache.inFlight = undefined;
	}
	return cache.models;
}

function parseModels(payload: unknown): ReadonlyMap<string, ModelDefinition> {
	if (!isRecord(payload) || !Array.isArray(payload.data)) {
		throw new Error('Invalid response from the DeepSeek model catalog');
	}

	const models = new Map<string, ModelDefinition>();
	for (const entry of payload.data) {
		if (!isRecord(entry) || typeof entry.id !== 'string' || !entry.id.trim()) {
			continue;
		}
		const fallback = MODELS.find((model) => model.id === entry.id);
		const model = toModelDefinition(entry.id, entry, fallback);
		if (model) {
			models.set(model.id, model);
		}
	}
	if (models.size === 0) {
		throw new Error('The DeepSeek model catalog returned no usable chat models');
	}
	return models;
}

function toModelDefinition(
	id: string,
	entry: Record<string, unknown>,
	fallback: ModelDefinition | undefined,
): ModelDefinition | undefined {
	if (
		!fallback &&
		(!supportsText(entry.input_modalities) || !supportsText(entry.output_modalities))
	) {
		return undefined;
	}
	const context =
		positiveInteger(entry.context_window) ??
		(fallback && fallback.maxInputTokens + fallback.maxOutputTokens);
	const output = positiveInteger(entry.max_output_tokens) ?? fallback?.maxOutputTokens;
	if (context === undefined || output === undefined || output >= context) {
		return fallback;
	}
	const nativeImageInput = Array.isArray(entry.input_modalities)
		? entry.input_modalities.includes('image')
		: (fallback?.capabilities.nativeImageInput ?? false);
	return {
		id,
		name: (typeof entry.name === 'string' && entry.name.trim()) || fallback?.name || id,
		family: fallback?.family ?? 'deepseek',
		version: fallback?.version ?? '',
		detail: fallback?.detail ?? '',
		maxInputTokens: context - output,
		maxOutputTokens: output,
		capabilities: {
			toolCalling: true,
			imageInput: nativeImageInput || (fallback?.capabilities.imageInput ?? false),
			nativeImageInput,
			thinking: parseEffort(entry.effort) ?? fallback?.capabilities.thinking ?? false,
		},
		requiresThinkingParam: true,
		pricing: fallback?.pricing,
		priceCategory: fallback?.priceCategory,
	};
}

function parseEffort(value: unknown): ThinkingCapability | undefined {
	if (!isRecord(value) || !Array.isArray(value.supported_levels)) {
		return undefined;
	}
	const supportedEfforts = [...new Set(value.supported_levels.filter(isReasoningEffort))];
	const defaultEffort =
		supportedEfforts.find((level) => level === value.default_level) ?? supportedEfforts[0];
	return defaultEffort ? { supportedEfforts, defaultEffort, canDisable: true } : undefined;
}

function supportsText(modalities: unknown): boolean {
	return modalities === undefined || (Array.isArray(modalities) && modalities.includes('text'));
}

function isReasoningEffort(value: unknown): value is ReasoningEffort {
	return value === 'low' || value === 'high' || value === 'max';
}

function positiveInteger(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
