import vscode from 'vscode';
import { AuthManager } from '../auth';
import {
	getApiModelId,
	getBaseUrl,
	getSendUserIdEnabled,
	getStabilizeToolListEnabled,
	getToolsLimit,
	getToolsLimitBehavior,
} from '../config';
import { isOfficialDeepSeekBaseUrl, normalizeBaseUrl } from '../endpoint';
import { t } from '../i18n';
import { logger } from '../logger';
import { MODEL_CATALOG_TTL_MS, OfficialModelCatalog } from './catalog';
import { createCacheDiagnosticsRecorder, dumpProviderInput } from './debug';
import { toChatInfo } from './models';
import { BalanceCurrencyResolver } from './pricing/currency';
import { PricingRefreshScheduler } from './pricing/schedule';
import { prepareChatRequest } from './request';
import { classifyProviderRequest } from './routing';
import { resolveConversationSegment } from './segment';
import { streamChatCompletion } from './stream';
import { estimateTokenCount } from './tokens';
import { resolveToolsLimit } from './tools/budget';
import { processToolFlow } from './tools/flow';
import { createToolBudgetNotice, ToolBudgetNoticeTracker } from './tools/notices';
import { getOrCreateAnonymousUserId } from './user-id';
import { createVisionService } from './vision';

/**
 * DeepSeek Chat Provider — implements vscode.LanguageModelChatProvider so
 * DeepSeek V4 models appear directly in the Copilot Chat model picker.
 */
export class DeepSeekChatProvider implements vscode.LanguageModelChatProvider {
	private readonly authManager: AuthManager;
	private readonly globalStorageUri: vscode.Uri;
	private readonly storageUri: vscode.Uri | undefined;
	private readonly onDidChangeLanguageModelChatInformationEmitter = new vscode.EventEmitter<void>();

	readonly onDidChangeLanguageModelChatInformation =
		this.onDidChangeLanguageModelChatInformationEmitter.event;

	private readonly cacheDiagnostics = createCacheDiagnosticsRecorder();
	private readonly modelCatalog = new OfficialModelCatalog();
	private readonly toolBudgetNotices = new ToolBudgetNoticeTracker();
	private readonly globalState: vscode.Memento;

	/** Vision proxy: internal bridge + VS Code LM fallback. */
	private readonly vision: ReturnType<typeof createVisionService>;
	private readonly balanceCurrencyResolver: BalanceCurrencyResolver;
	private readonly pricingRefreshScheduler: PricingRefreshScheduler;

	/**
	 * Adaptive chars-per-token ratio, calibrated from actual usage data.
	 * Updated via exponential moving average each time the API reports real token counts.
	 */
	private charsPerToken = 4.0;

	constructor(context: vscode.ExtensionContext) {
		this.authManager = new AuthManager(context);
		this.globalStorageUri = context.globalStorageUri;
		this.storageUri = context.storageUri;
		this.globalState = context.globalState;
		this.vision = createVisionService(context);
		this.balanceCurrencyResolver = new BalanceCurrencyResolver(context, this.authManager, () =>
			this.onDidChangeLanguageModelChatInformationEmitter.fire(),
		);
		this.pricingRefreshScheduler = new PricingRefreshScheduler(() =>
			this.onDidChangeLanguageModelChatInformationEmitter.fire(),
		);
		const catalogRefreshTimer = setInterval(() => {
			if (isOfficialDeepSeekBaseUrl(normalizeBaseUrl(getBaseUrl()))) {
				this.refreshModelPicker();
			}
		}, MODEL_CATALOG_TTL_MS);

		context.subscriptions.push(
			this.onDidChangeLanguageModelChatInformationEmitter,
			this.pricingRefreshScheduler,
			new vscode.Disposable(() => clearInterval(catalogRefreshTimer)),
			// Settings-based fallback API key + base URL changes.
			vscode.workspace.onDidChangeConfiguration((e) => {
				if (
					e.affectsConfiguration('deepseek-copilot.apiKey') ||
					e.affectsConfiguration('deepseek-copilot.baseUrl')
				) {
					this.invalidateCurrencyAndRefreshModels();
				} else if (e.affectsConfiguration('deepseek-copilot.modelIdOverrides')) {
					this.refreshModelPicker();
				}
			}),
			// Multi-window: SecretStorage changes don't fire onDidChangeConfiguration.
			// When another window sets/clears the API key, refresh this window's
			// model picker so the warning state stays in sync.
			context.secrets.onDidChange((e) => {
				if (e.key === 'deepseek-copilot.apiKey') {
					this.invalidateCurrencyAndRefreshModels();
				}
			}),
		);
	}

	// ---- Public commands ----

	async configureApiKey(): Promise<void> {
		const saved = await this.authManager.promptForApiKey();
		if (saved) {
			this.invalidateCurrencyAndRefreshModels();
		}
	}

	async clearApiKey(): Promise<void> {
		const clearAction = t('auth.clearAction');
		const selected = await vscode.window.showWarningMessage(
			t('auth.clearConfirm'),
			{ modal: true, detail: t('auth.clearDetail') },
			clearAction,
		);
		if (selected !== clearAction) {
			return;
		}

		await this.authManager.deleteApiKey();
		this.invalidateCurrencyAndRefreshModels();
		vscode.window.showInformationMessage(t('auth.removed'));
	}

	async hasApiKey(): Promise<boolean> {
		return this.authManager.hasApiKey();
	}

	/** Force Copilot Chat to re-query model information (including configurationSchema). */
	refreshModelPicker(): void {
		this.onDidChangeLanguageModelChatInformationEmitter.fire();
	}

	private invalidateCurrencyAndRefreshModels(): void {
		this.modelCatalog.invalidate();
		void this.balanceCurrencyResolver
			.invalidate()
			.catch((error) => logger.warn('Failed to invalidate DeepSeek balance currency', error))
			.finally(() => this.onDidChangeLanguageModelChatInformationEmitter.fire());
	}

	async setVisionModel(): Promise<void> {
		await this.vision.openConfiguration();
	}

	// ---- LanguageModelChatProvider ----

	async provideLanguageModelChatInformation(
		_options: vscode.PrepareLanguageModelChatModelOptions,
		token: vscode.CancellationToken,
	): Promise<vscode.LanguageModelChatInformation[]> {
		const baseUrl = normalizeBaseUrl(getBaseUrl());
		const apiKey = await this.authManager.getApiKey();
		if (token.isCancellationRequested) {
			return [];
		}
		const pricingCurrency = this.balanceCurrencyResolver.getDisplayCurrency();
		const isOfficialEndpoint = isOfficialDeepSeekBaseUrl(baseUrl);
		const now = new Date();
		if (apiKey) {
			this.balanceCurrencyResolver.refreshInBackground();
		}
		const models = await this.modelCatalog.getModels(baseUrl, apiKey, getApiModelId);
		if (token.isCancellationRequested) {
			return [];
		}
		return models.map((model) =>
			toChatInfo(
				model,
				Boolean(apiKey),
				pricingCurrency,
				now,
				isOfficialEndpoint && getApiModelId(model.id) === model.id,
			),
		);
	}

	async provideLanguageModelChatResponse(
		modelInfo: vscode.LanguageModelChatInformation,
		messages: readonly vscode.LanguageModelChatRequestMessage[],
		options: vscode.ProvideLanguageModelChatResponseOptions,
		progress: vscode.Progress<vscode.LanguageModelResponsePart>,
		token: vscode.CancellationToken,
	): Promise<void> {
		const segment = resolveConversationSegment(messages);
		const requestKind = classifyProviderRequest({
			messages,
			tools: options.tools,
		});

		dumpProviderInput({
			globalStorageUri: this.globalStorageUri,
			segment,
			modelInfo,
			messages,
			requestOptions: options,
			requestKind,
		});

		const toolFlow = processToolFlow({
			stabilizeToolList: getStabilizeToolListEnabled(),
			toolsLimit: resolveToolsLimit(getToolsLimit()),
			toolsLimitBehavior: getToolsLimitBehavior(),
			messages,
			tools: options.tools,
			progress,
			requestKind,
		});
		if (toolFlow.preflightHandled) {
			return;
		}

		const prepared = await prepareChatRequest({
			authManager: this.authManager,
			modelCatalog: this.modelCatalog,
			globalStorageUri: this.globalStorageUri,
			storageUri: this.storageUri,
			modelInfo,
			segment,
			messages: toolFlow.messages,
			options,
			token,
			cacheDiagnostics: this.cacheDiagnostics,
			getVisionDescriber: () => this.vision.get(),
			userId: getSendUserIdEnabled() ? getOrCreateAnonymousUserId(this.globalState) : undefined,
		});

		// Always consult the tracker so a segment that stops trimming resets its state.
		const reportToolBudget = this.toolBudgetNotices.shouldReport(
			segment.segmentId,
			prepared.toolBudget,
		);
		const toolBudgetNotice =
			reportToolBudget && prepared.toolBudget
				? createToolBudgetNotice(prepared.toolBudget)
				: undefined;

		return streamChatCompletion({
			prepared,
			progress,
			token,
			initialResponseNotice: joinInitialResponseNotices(
				toolBudgetNotice,
				toolFlow.initialResponseNotice,
				prepared.initialResponseNotice,
			),
			getCharsPerToken: () => this.charsPerToken,
			setCharsPerToken: (charsPerToken) => {
				this.charsPerToken = charsPerToken;
			},
		});
	}

	async provideTokenCount(
		_modelInfo: vscode.LanguageModelChatInformation,
		text: string | vscode.LanguageModelChatRequestMessage,
		_token: vscode.CancellationToken,
	): Promise<number> {
		return estimateTokenCount(text, this.charsPerToken);
	}
}

function joinInitialResponseNotices(...notices: (string | undefined)[]): string | undefined {
	const joined = notices.filter((notice) => notice && notice.trim().length > 0).join('\n');
	return joined || undefined;
}
