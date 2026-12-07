/**
 * textProvider - Strategy router for the LLM-powered TEXT steps
 * (transcript organization + AI synthesis).
 *
 * This is the post-transcription layer only. Audio -> text always goes through
 * whisperProvider (OpenAI Whisper / local Whisper); Claude has no speech-to-text
 * model, so it never participates in transcription itself.
 *
 * Routes to OpenAIService or AnthropicService based on the `llm_provider`
 * setting (mirrors whisperProvider's mode switching).
 */

const database = require('../models/database');
const OpenAIService = require('./openaiService');
const AnthropicService = require('./anthropicService');

const VALID_PROVIDERS = ['openai', 'anthropic'];
const DEFAULT_PROVIDER = 'openai';

class TextProvider {
    constructor() {
        this.openaiService = null;
        this.anthropicService = null;
    }

    getOpenAIService() {
        if (!this.openaiService) this.openaiService = new OpenAIService();
        return this.openaiService;
    }

    getAnthropicService() {
        if (!this.anthropicService) this.anthropicService = new AnthropicService();
        return this.anthropicService;
    }

    /**
     * @returns {Promise<'openai'|'anthropic'>}
     */
    async getProvider() {
        try {
            const setting = await database.getSetting('llm_provider');
            return VALID_PROVIDERS.includes(setting) ? setting : DEFAULT_PROVIDER;
        } catch (error) {
            console.warn('Failed to read llm_provider setting, defaulting to openai:', error.message);
            return DEFAULT_PROVIDER;
        }
    }

    async setProvider(provider) {
        if (!VALID_PROVIDERS.includes(provider)) {
            throw new Error(`Invalid provider. Must be one of: ${VALID_PROVIDERS.join(', ')}`);
        }
        await database.setSetting('llm_provider', provider);
    }

    /**
     * Resolve the concrete service for the configured provider.
     * Falls back to OpenAI if Anthropic is selected but its key is missing.
     * @param {object} [opts]
     * @param {'openai'|'anthropic'} [opts.override] - force a provider for this call
     * @returns {Promise<{ service: object, provider: string }>}
     */
    async getService(opts = {}) {
        const provider = opts.override && VALID_PROVIDERS.includes(opts.override)
            ? opts.override
            : await this.getProvider();

        if (provider === 'anthropic') {
            if (!process.env.ANTHROPIC_API_KEY) {
                console.warn('llm_provider=anthropic but ANTHROPIC_API_KEY is missing; falling back to openai');
                return { service: this.getOpenAIService(), provider: 'openai' };
            }
            return { service: this.getAnthropicService(), provider: 'anthropic' };
        }
        return { service: this.getOpenAIService(), provider: 'openai' };
    }

    getAvailableProviders() {
        return [
            {
                id: 'openai',
                name: 'OpenAI (GPT-4o)',
                description: 'Organisation et synthèse via GPT-4o',
                available: !!process.env.OPENAI_API_KEY,
            },
            {
                id: 'anthropic',
                name: 'Claude (Opus 4.8)',
                description: 'Organisation et synthèse via Claude Opus',
                available: !!process.env.ANTHROPIC_API_KEY,
            },
        ];
    }
}

module.exports = new TextProvider();
