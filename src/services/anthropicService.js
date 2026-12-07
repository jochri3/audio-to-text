const Anthropic = require('@anthropic-ai/sdk');
const PROMPTS = require('../config/prompts');
const { CORRECTION_SYSTEM, buildCorrectionPrompt } = require('../config/correctionPrompt');
const { SPEAKER_SYSTEM, buildSpeakerPrompt, parseJsonObject } = require('../config/speakerPrompt');

const DEFAULT_MODEL = 'claude-opus-4-8';

/**
 * AnthropicService - Claude-powered text intelligence.
 *
 * NOTE: Claude has no speech-to-text model (no Whisper equivalent), so this
 * service does NOT transcribe audio. It mirrors the LLM text steps of
 * OpenAIService (organizeText / generateSynthesis) so the two can be swapped
 * behind textProvider based on the `llm_provider` setting.
 */
class AnthropicService {
    constructor() {
        require('dotenv').config();

        if (!process.env.ANTHROPIC_API_KEY) {
            throw new Error('ANTHROPIC_API_KEY is required in .env file');
        }

        const clientOptions = {
            apiKey: process.env.ANTHROPIC_API_KEY,
            maxRetries: parseInt(process.env.ANTHROPIC_MAX_RETRIES || '4', 10),
        };
        if (process.env.ANTHROPIC_BASE_URL) clientOptions.baseURL = process.env.ANTHROPIC_BASE_URL;

        this.client = new Anthropic(clientOptions);
        this.model = process.env.ANTHROPIC_MODEL || DEFAULT_MODEL;
        console.log(`Anthropic service initialized (model: ${this.model})`);
    }

    /**
     * Detect content type from transcription text (mirrors OpenAIService).
     */
    detectContentType(text, context = '') {
        const lowerText = text.toLowerCase();
        const lowerContext = context.toLowerCase();

        if (lowerText.includes('réunion') || lowerText.includes('meeting') ||
            lowerText.includes('ordre du jour') || lowerText.includes('action items') ||
            lowerText.includes('décision') || lowerContext.includes('meeting')) {
            return 'RÉUNION';
        }
        if (lowerText.includes('api') || lowerText.includes('code') ||
            lowerText.includes('développement') || lowerText.includes('bug') ||
            lowerText.includes('feature') || lowerContext.includes('technical')) {
            return 'TECHNIQUE';
        }
        if (lowerText.includes('stratégie') || lowerText.includes('business') ||
            lowerText.includes('marché') || lowerText.includes('client') ||
            lowerText.includes('revenue') || lowerContext.includes('business')) {
            return 'BUSINESS';
        }
        if (lowerText.includes('formation') || lowerText.includes('cours') ||
            lowerText.includes('apprentissage') || lowerText.includes('tutorial') ||
            lowerContext.includes('training')) {
            return 'FORMATION';
        }
        return 'GÉNÉRAL';
    }

    getOrganizationStrategy(contentType) {
        return PROMPTS.ORGANIZATION_STRATEGIES[contentType] || PROMPTS.ORGANIZATION_STRATEGIES['GÉNÉRAL'];
    }

    /**
     * Extract the first text block from a Claude message response.
     */
    extractText(message) {
        const block = (message.content || []).find(b => b.type === 'text');
        return block ? block.text.trim() : '';
    }

    /**
     * Organize and structure text using Claude. Same return shape as
     * OpenAIService.organizeText: { success, organizedText?, summary?, error? }
     */
    async organizeText(rawText, filename = '', contextInstructions = '') {
        try {
            console.log('Starting Claude text organization...');

            if (!rawText || rawText.trim().length === 0) {
                throw new Error('No text provided for organization');
            }

            const contentType = this.detectContentType(rawText, contextInstructions);
            const organizationStrategy = this.getOrganizationStrategy(contentType);

            const prompt = `Tu es un assistant expert en organisation et correction de contenu audio transcrit avec une connaissance approfondie des domaines métier.

Fichier source: "${filename}"
Type de contenu détecté: ${contentType}

${contextInstructions ? `CONTEXTE MÉTIER FOURNI:
${contextInstructions}

INSTRUCTIONS DE CORRECTION CONTEXTUELLE:
- **PRIORITÉ ABSOLUE**: Utilise le contexte fourni comme référence prioritaire pour corriger les termes mal transcrits
- Si un terme/acronyme est défini dans le contexte, utilise cette définition même si elle diffère de tes connaissances générales
- Pour les termes non définis dans le contexte, applique tes connaissances expertes (ex: USAIID → USAID)
- Respecte strictement la terminologie métier du domaine identifié dans le contexte
- Enrichis avec tes connaissances expertes quand pertinent sans contredire le contexte

` : ''}TEXTE BRUT À CORRIGER ET ORGANISER:
"${rawText}"

${organizationStrategy}

FORMATAGE AVANCÉ:
- Utilise le format Markdown avec structure hiérarchique
- **Titres**: # pour thèmes principaux, ## pour sous-sections, ### pour détails
- **Listes**: • pour points clés, 1. pour étapes séquentielles
- **Emphase**: **gras** pour concepts clés, *italique* pour nuances
- **Sections spécialisées**: Utilise des blocs > pour citations importantes
- **Actions**: Crée une section "## Actions à Suivre" si des tâches sont identifiées

Réponds uniquement avec le texte corrigé et organisé en Markdown, sans commentaires additionnels.`;

            // Stream: organized output can be long; streaming avoids HTTP timeouts.
            const stream = this.client.messages.stream({
                model: this.model,
                max_tokens: 8000,
                system: PROMPTS.SYSTEM_ROLES.ORGANIZER,
                messages: [{ role: 'user', content: prompt }],
            });
            const message = await stream.finalMessage();
            const organizedText = this.extractText(message);

            if (!organizedText) {
                throw new Error('No organized text received from Claude');
            }

            // Generate a short summary
            const summaryStream = this.client.messages.stream({
                model: this.model,
                max_tokens: 400,
                system: PROMPTS.SYSTEM_ROLES.SUMMARIZER,
                messages: [{
                    role: 'user',
                    content: `Résume en 2-3 phrases les points essentiels de ce texte:\n\n${organizedText}`,
                }],
            });
            const summaryMessage = await summaryStream.finalMessage();
            const summary = this.extractText(summaryMessage) || 'Résumé non disponible';

            console.log('Claude text organization completed successfully');
            return { success: true, organizedText, summary };

        } catch (error) {
            console.error('Claude organization error:', error);
            return { success: false, error: this.normalizeError(error, 'Text organization failed') };
        }
    }

    /**
     * Generate a structured synthesis from raw transcription. Same return shape
     * as OpenAIService.generateSynthesis: { success, synthesis?, keyPoints?, error? }
     */
    async generateSynthesis(rawText, language = 'fr') {
        try {
            console.log('Starting Claude synthesis generation...');

            if (!rawText || rawText.trim().length === 0) {
                throw new Error('No text provided for synthesis');
            }

            const isFrench = language === 'fr' || language.startsWith('fr');

            const prompt = isFrench ?
                `Tu es un expert en synthèse et analyse de contenu. À partir de cette transcription audio, génère une synthèse structurée et professionnelle.

TRANSCRIPTION:
"${rawText}"

Génère une synthèse complète au format suivant:

## 📋 Résumé Exécutif
[Un paragraphe concis résumant l'essentiel du contenu]

## 🎯 Points Clés
- [Liste des points principaux à retenir]

## 💡 Idées et Insights
- [Les idées importantes ou observations notables]

## ✅ Actions Identifiées
- [Si des actions ou décisions sont mentionnées, liste-les ici]

## 📝 Notes Additionnelles
[Tout contexte supplémentaire utile]

Réponds uniquement avec la synthèse en Markdown, sans commentaires additionnels.`
                :
                `You are an expert in content synthesis and analysis. From this audio transcription, generate a structured and professional summary.

TRANSCRIPTION:
"${rawText}"

Generate a complete synthesis in the following format:

## 📋 Executive Summary
[A concise paragraph summarizing the key content]

## 🎯 Key Points
- [List of main takeaways]

## 💡 Ideas and Insights
- [Important ideas or notable observations]

## ✅ Identified Actions
- [If any actions or decisions are mentioned, list them here]

## 📝 Additional Notes
[Any useful additional context]

Respond only with the synthesis in Markdown, without additional comments.`;

            const stream = this.client.messages.stream({
                model: this.model,
                max_tokens: 4000,
                system: isFrench
                    ? "Tu es un assistant expert en synthèse de réunions, interviews et contenus audio. Tu produis des synthèses claires, structurées et actionnables."
                    : "You are an expert assistant in summarizing meetings, interviews and audio content. You produce clear, structured and actionable summaries.",
                messages: [{ role: 'user', content: prompt }],
            });
            const message = await stream.finalMessage();
            const synthesis = this.extractText(message);

            if (!synthesis) {
                throw new Error('No synthesis received from Claude');
            }

            // Extract key points (same regex as OpenAIService)
            const keyPointsMatch = synthesis.match(/## 🎯 (?:Points Clés|Key Points)\n([\s\S]*?)(?=\n## |$)/i);
            let keyPoints = [];
            if (keyPointsMatch) {
                keyPoints = keyPointsMatch[1]
                    .split('\n')
                    .filter(line => line.trim().startsWith('-'))
                    .map(line => line.replace(/^-\s*/, '').trim());
            }

            console.log('Claude synthesis generation completed successfully');
            return { success: true, synthesis, keyPoints };

        } catch (error) {
            console.error('Claude synthesis error:', error);
            return { success: false, error: this.normalizeError(error, 'Synthesis generation failed') };
        }
    }

    /**
     * Produce a faithful, cleaned version of a raw transcript (no summary,
     * no restructuring). Preserves English/French code-switching.
     * @returns {Promise<{success: boolean, corrected?: string, error?: string}>}
     */
    async correctTranscription(rawText) {
        try {
            console.log('Starting Claude transcription correction...');
            if (!rawText || rawText.trim().length === 0) {
                throw new Error('No text provided for correction');
            }

            const stream = this.client.messages.stream({
                model: this.model,
                max_tokens: 16000,
                system: CORRECTION_SYSTEM,
                messages: [{ role: 'user', content: buildCorrectionPrompt(rawText) }],
            });
            const message = await stream.finalMessage();
            const corrected = this.extractText(message);

            if (!corrected) {
                throw new Error('No corrected text received from Claude');
            }

            console.log('Claude transcription correction completed successfully');
            return { success: true, corrected };

        } catch (error) {
            console.error('Claude correction error:', error);
            return { success: false, error: this.normalizeError(error, 'Transcription correction failed') };
        }
    }

    /**
     * Infer speaker names/roles from context. Returns { A: {name, role, reason}, ... }.
     */
    async suggestSpeakerNames(turns, referenceText = '', hints = null) {
        try {
            const message = await this.client.messages.create({
                model: this.model,
                max_tokens: 2500,
                system: SPEAKER_SYSTEM,
                messages: [{ role: 'user', content: buildSpeakerPrompt(turns, referenceText, hints) }],
            });
            const parsed = parseJsonObject(this.extractText(message));
            return { success: !!parsed, suggestions: parsed || {} };
        } catch (error) {
            console.error('Claude speaker-name inference error:', error);
            return { success: false, suggestions: {}, error: this.normalizeError(error, 'Speaker inference failed') };
        }
    }

    /**
     * Generic structured-JSON completion (provider-agnostic contract shared with OpenAIService).
     * @returns {Promise<{success: boolean, data?: object, raw?: string, usage?: object, error?: string}>}
     */
    async completeJson(system, user, { maxTokens = 4000 } = {}) {
        try {
            const stream = this.client.messages.stream({
                model: this.model,
                max_tokens: maxTokens,
                system: `${system}\nRespond with a single JSON object and nothing else.`,
                messages: [{ role: 'user', content: user }],
            });
            const message = await stream.finalMessage();
            const raw = this.extractText(message);
            const truncated = message.stop_reason === 'max_tokens';
            const data = parseJsonObject(raw);
            return data ? { success: true, data, raw, truncated, usage: message.usage }
                : { success: false, raw, truncated, error: truncated ? `Invalid JSON from model (output truncated at ${maxTokens} tokens)` : 'Invalid JSON from model' };
        } catch (error) {
            console.error('Claude completeJson error:', error.message);
            return { success: false, error: this.normalizeError(error, 'JSON completion failed') };
        }
    }

    /**
     * Plain-text completion (provider-agnostic contract shared with OpenAIService).
     * @returns {Promise<{success: boolean, text?: string, truncated?: boolean, error?: string}>}
     */
    async completeText(system, user, { maxTokens = 8000 } = {}) {
        try {
            const stream = this.client.messages.stream({
                model: this.model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }],
            });
            const message = await stream.finalMessage();
            const text = this.extractText(message);
            if (!text) return { success: false, error: 'Réponse vide de Claude' };
            return { success: true, text, truncated: message.stop_reason === 'max_tokens', model: this.model };
        } catch (error) {
            console.error('Claude completeText error:', error.message);
            return { success: false, error: this.normalizeError(error, 'Text completion failed') };
        }
    }

    normalizeError(error, fallback) {
        if (error.status === 401) return 'Invalid Anthropic API key';
        if (error.status === 429) return 'Rate limit exceeded, please try again later';
        if (error.status === 400) return 'Invalid request to Claude';
        return error.message || fallback;
    }
}

module.exports = AnthropicService;
