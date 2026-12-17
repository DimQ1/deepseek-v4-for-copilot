class LanguageModelTextPart {
	constructor(value) {
		this.value = value;
	}
}

class LanguageModelThinkingPart {
	constructor(value) {
		this.value = value;
	}
}

class LanguageModelDataPart {
	constructor(data, mimeType) {
		this.data = data;
		this.mimeType = mimeType;
	}
}

class LanguageModelToolCallPart {
	constructor(callId, name, input) {
		Object.assign(this, { callId, name, input });
	}
}

class LanguageModelToolResultPart {
	constructor(callId, content) {
		Object.assign(this, { callId, content });
	}
}

const settings = new Map();
const logs = [];

module.exports = {
	LanguageModelTextPart,
	LanguageModelThinkingPart,
	LanguageModelDataPart,
	LanguageModelToolCallPart,
	LanguageModelToolResultPart,
	LanguageModelChatMessageRole: { User: 1, Assistant: 2 },
	LanguageModelChatToolMode: { Auto: 1, Required: 2 },
	settings,
	logs,
	env: { language: 'en' },
	workspace: {
		getConfiguration: () => ({
			get: (name, fallback) => settings.get(name) ?? fallback,
			inspect: () => undefined,
		}),
	},
	window: {
		createOutputChannel: () =>
			Object.fromEntries(
				['debug', 'info', 'warn', 'error'].map((level) => [
					level,
					(text) => logs.push({ level, text }),
				]),
			),
	},
};
