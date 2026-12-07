/**
 * Whisper Settings Routes
 * API endpoints for managing Whisper mode (API/Local) and model selection
 */

const express = require('express');
const router = express.Router();
const whisperProvider = require('../services/whisperProvider');

/**
 * GET /api/whisper/settings
 * Get current Whisper settings
 */
router.get('/settings', async (req, res) => {
    try {
        const settings = await whisperProvider.getSettings();
        const models = whisperProvider.getAvailableModels();
        const apiModels = whisperProvider.getAvailableApiModels();

        res.json({
            success: true,
            settings: {
                mode: settings.mode,
                model: settings.model,
                apiModel: settings.apiModel
            },
            availableModels: models,
            availableApiModels: apiModels
        });
    } catch (error) {
        console.error('Error getting Whisper settings:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to get Whisper settings'
        });
    }
});

/**
 * POST /api/whisper/settings
 * Update Whisper settings
 */
router.post('/settings', async (req, res) => {
    try {
        const { mode, model, apiModel } = req.body;

        // Validate mode
        if (mode && !['api', 'local'].includes(mode)) {
            return res.status(400).json({
                success: false,
                error: 'Invalid mode. Must be "api" or "local"'
            });
        }

        // Validate model
        const validModels = whisperProvider.getAvailableModels().map(item => item.id);
        if (model && !validModels.includes(model)) {
            return res.status(400).json({
                success: false,
                error: `Invalid model. Must be one of: ${validModels.join(', ')}`
            });
        }

        const validApiModels = whisperProvider.getAvailableApiModels().map(item => item.id);
        if (apiModel && !validApiModels.includes(apiModel)) {
            return res.status(400).json({
                success: false,
                error: `Invalid API model. Must be one of: ${validApiModels.join(', ')}`
            });
        }

        await whisperProvider.updateSettings({ mode, model, apiModel });

        const newSettings = await whisperProvider.getSettings();

        res.json({
            success: true,
            message: 'Settings updated',
            settings: newSettings
        });
    } catch (error) {
        console.error('Error updating Whisper settings:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to update Whisper settings'
        });
    }
});

/**
 * GET /api/whisper/local/status
 * Check if local Whisper is available
 */
router.get('/local/status', async (req, res) => {
    try {
        const status = await whisperProvider.checkLocalAvailability(typeof req.query.model === 'string' ? req.query.model : null);

        res.json({
            success: true,
            local: status
        });
    } catch (error) {
        console.error('Error checking local Whisper status:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to check local Whisper status'
        });
    }
});

/**
 * POST /api/whisper/local/install
 * Install local Whisper (pip install openai-whisper)
 */
router.post('/local/install', async (req, res) => {
    try {
        const LocalWhisperService = require('../services/localWhisperService');
        const localService = new LocalWhisperService();

        const result = await localService.installWhisper();

        if (result.success) {
            res.json({
                success: true,
                message: 'Whisper installed successfully'
            });
        } else {
            res.status(500).json({
                success: false,
                error: result.error || 'Installation failed'
            });
        }
    } catch (error) {
        console.error('Error installing Whisper:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to install Whisper'
        });
    }
});

/**
 * GET /api/whisper/progress/:id
 * Get transcription progress for a specific transcription
 */
router.get('/progress/:id', (req, res) => {
    try {
        const transcriptionId = req.params.id;
        // The job registry knows queued jobs too ("En file d'attente (position 2)") and carries the ETA
        const progress = require('../services/jobRegistry').get(transcriptionId) || whisperProvider.getProgress(transcriptionId);

        if (progress) {
            res.json({
                success: true,
                progress: progress
            });
        } else {
            res.json({
                success: true,
                progress: {
                    stage: 'unknown',
                    percent: 0,
                    message: 'Pas de progression disponible'
                }
            });
        }
    } catch (error) {
        console.error('Error getting progress:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to get progress'
        });
    }
});

module.exports = router;
