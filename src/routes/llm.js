/**
 * LLM Provider Routes
 * Manage which provider (OpenAI / Claude) powers the post-transcription
 * text steps: AI synthesis and transcript organization.
 *
 * NOTE: this does NOT affect audio transcription itself — that is handled by
 * /api/whisper (OpenAI Whisper / local Whisper). Claude has no speech-to-text.
 */

const express = require('express');
const router = express.Router();
const textProvider = require('../services/textProvider');

/**
 * GET /api/llm/settings
 * Current text-LLM provider + available providers.
 */
router.get('/settings', async (req, res) => {
    try {
        const provider = await textProvider.getProvider();
        res.json({
            success: true,
            settings: { provider },
            availableProviders: textProvider.getAvailableProviders(),
        });
    } catch (error) {
        console.error('Error getting LLM settings:', error);
        res.status(500).json({ success: false, error: 'Failed to get LLM settings' });
    }
});

/**
 * POST /api/llm/settings  { provider: 'openai' | 'anthropic' }
 */
router.post('/settings', async (req, res) => {
    try {
        const { provider } = req.body;
        if (!provider || !['openai', 'anthropic'].includes(provider)) {
            return res.status(400).json({
                success: false,
                error: 'Invalid provider. Must be "openai" or "anthropic"',
            });
        }
        if (provider === 'anthropic' && !process.env.ANTHROPIC_API_KEY) {
            return res.status(400).json({
                success: false,
                error: 'ANTHROPIC_API_KEY is not configured',
            });
        }
        await textProvider.setProvider(provider);
        res.json({ success: true, message: 'LLM provider updated', settings: { provider } });
    } catch (error) {
        console.error('Error updating LLM settings:', error);
        res.status(500).json({ success: false, error: 'Failed to update LLM settings' });
    }
});

module.exports = router;
