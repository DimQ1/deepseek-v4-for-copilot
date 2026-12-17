import type { DeepSeekUsage } from '../types';

export function getPromptCacheUsage(usage: DeepSeekUsage) {
	const prompt = usage.prompt_tokens;
	const reportedHits =
		validCount(usage.prompt_cache_hit_tokens, prompt) ??
		validCount(usage.prompt_tokens_details?.cached_tokens, prompt);
	const reportedMisses = validCount(usage.prompt_cache_miss_tokens, prompt);
	const hit = reportedHits ?? (reportedMisses === undefined ? undefined : prompt - reportedMisses);
	return {
		hit,
		miss: hit === undefined ? undefined : prompt - hit,
	};
}

function validCount(value: number | undefined, total: number): number | undefined {
	return value !== undefined && Number.isSafeInteger(value) && value >= 0 && value <= total
		? value
		: undefined;
}
