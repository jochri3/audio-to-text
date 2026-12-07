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

module.exports = router;
