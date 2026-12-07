/**
 * WhisperProvider - Service central pour la transcription audio
 * Pattern Strategy: route vers l'API OpenAI ou Whisper local selon le choix utilisateur
 */

const database = require('../models/database');
const OpenAIService = require('./openaiService');
const LocalWhisperService = require('./localWhisperService');

class WhisperProvider {
    constructor() {
        this.openaiService = null;
        this.localService = null;
        this.defaultMode = 'api';
        this.defaultModel = 'small';
        this.supportedApiModels = OpenAIService.getSupportedTranscriptionModels();
        this.defaultApiModel = this.normalizeApiModel(process.env.OPENAI_TRANSCRIPTION_MODEL);
    }

    normalizeApiModel(model) {
        if (model && this.supportedApiModels.includes(model)) {
            return model;
        }

        return OpenAIService.getDefaultTranscriptionModel();
    }

    /**
     * Lazy initialization of OpenAI service
     */
    getOpenAIService() {
        if (!this.openaiService) {
            this.openaiService = new OpenAIService();
        }
        return this.openaiService;
    }

    /**
     * Lazy initialization of Local Whisper service
     */
    getLocalService() {
        if (!this.localService) {
            this.localService = new LocalWhisperService();
        }
        return this.localService;
    }

    /**
     * Get the current Whisper mode from settings
     * @returns {Promise<{mode: string, model: string, apiModel: string}>}
     */
    async getSettings() {
        try {
            const modeSetting = await database.getSetting('whisper_mode');
            const modelSetting = await database.getSetting('whisper_model');
            const apiModelSetting = await database.getSetting('openai_transcription_model');

            return {
                mode: modeSetting || this.defaultMode,
                model: modelSetting || this.defaultModel,
                apiModel: this.normalizeApiModel(apiModelSetting || this.defaultApiModel)
            };
        } catch (error) {
            console.warn('Failed to get Whisper settings, using defaults:', error.message);
            return {
                mode: this.defaultMode,
                model: this.defaultModel,
                apiModel: this.defaultApiModel
            };
        }
    }

    /**
     * Update Whisper settings
     * @param {object} settings - {mode?: 'api'|'local', model?: string, apiModel?: string}
     */
    async updateSettings(settings) {
        if (settings.mode) {
            await database.setSetting('whisper_mode', settings.mode);
        }
        if (settings.model) {
            await database.setSetting('whisper_model', settings.model);
        }
        if (settings.apiModel) {
            await database.setSetting('openai_transcription_model', settings.apiModel);
        }
    }

    /**
     * Check if local Whisper is available
     * @returns {Promise<{available: boolean, models: string[], error?: string}>}
     */
    async checkLocalAvailability(model = null) {
        const localService = this.getLocalService();
        const selected = model || (await this.getSettings()).model;
        return localService.checkAvailability(selected);
    }

    /**
     * Transcribe audio using the configured provider
     * @param {string} audioFilePath - Path to the audio file
     * @param {object} options - Transcription options
     * @param {string} options.mode - Override mode ('api' or 'local')
     * @param {string} options.model - Model to use (for local mode)
     * @param {string} options.transcriptionId - ID for progress tracking
     * @returns {Promise<{success: boolean, text?: string, language?: string, confidence?: number, error?: string, provider?: string}>}
     */
    async transcribe(audioFilePath, options = {}) {
        // Get settings, allowing override per-transcription
        const settings = await this.getSettings();
        const mode = options.mode || settings.mode;
        const model = options.model || settings.model;
        const apiModel = this.normalizeApiModel(options.apiModel || settings.apiModel);
        const transcriptionId = options.transcriptionId;


        try {
            if (mode === 'local') {
                const localService = this.getLocalService();
                const result = await localService.transcribe(audioFilePath, {
                    model: model,
                    language: options.language, // null = auto-detect
                    transcriptionId: transcriptionId
                });
                return {
                    ...result,
                    provider: 'local'
                };
            } else {
                // Default to API
                const openaiService = this.getOpenAIService();
                const result = await openaiService.transcribeAudio(
                    audioFilePath,
                    apiModel
                );
                return {
                    ...result,
                    provider: 'api'
                };
            }
        } catch (error) {
            console.error(`WhisperProvider transcription failed:`, error);
            return {
                success: false,
                error: error.message || 'Transcription failed',
                provider: mode
            };
        }
    }

    /**
     * Get progress for a local transcription
     * @param {string} transcriptionId - ID of the transcription
     * @returns {object|null} Progress info
     */
    getProgress(transcriptionId) {
        if (this.localService) {
            return this.localService.getProgress(transcriptionId);
        }
        return null;
    }

    /**
     * Get available local models
     * @returns {Array<{id: string, name: string, size: string, recommended: boolean}>}
     */
    getAvailableModels() {
        return [
            { id: 'large-v3-turbo', name: 'Large V3 Turbo (whisper.cpp)', size: '1.6GB', speed: 'Rapide (GPU)', quality: 5, recommended: true },
            { id: 'tiny', name: 'Tiny', size: '75MB', speed: 'Très rapide', quality: 2, recommended: false },
            { id: 'base', name: 'Base', size: '150MB', speed: 'Rapide', quality: 2.5, recommended: false },
            { id: 'small', name: 'Small', size: '500MB', speed: 'Équilibré', quality: 3, recommended: false },
            { id: 'medium', name: 'Medium', size: '1.5GB', speed: 'Modéré', quality: 4, recommended: false },
            { id: 'large-v3', name: 'Large V3', size: '3GB', speed: 'Lent', quality: 5, recommended: false }
        ];
    }

    getAvailableApiModels() {
        return [
            {
                id: 'gpt-transcribe',
                name: 'GPT Transcribe',
                description: 'Recommandé — gère le mélange FR/EN',
                recommended: true
            },
            {
                id: 'gpt-4o-mini-transcribe',
                name: 'GPT-4o mini Transcribe',
                description: 'Rapide et économique',
                recommended: false
            },
            {
                id: 'gpt-4o-transcribe',
                name: 'GPT-4o Transcribe',
                description: 'Précis, mais peut omettre des passages',
                recommended: false
            },
            // gpt-4o-transcribe-diarize reste pris en charge (supportedApiModels) mais n'est plus proposé :
            // l'analyse des voix passe par l'action « Locuteurs » de la fiche.
            {
                id: 'whisper-1',
                name: 'Whisper 1',
                description: 'Compatibilité timestamps/SRT/VTT',
                recommended: false
            }
        ];
    }
}

module.exports = new WhisperProvider();
