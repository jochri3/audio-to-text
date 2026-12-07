const OpenAI = require('openai');
const fs = require('fs');
const path = require('path');
const AudioCompressionService = require('./audioCompressionService');
const PROMPTS = require('../config/prompts');
const { CORRECTION_SYSTEM, buildCorrectionPrompt } = require('../config/correctionPrompt');
const { SPEAKER_SYSTEM, buildSpeakerPrompt, parseJsonObject } = require('../config/speakerPrompt');

const DEFAULT_TRANSCRIPTION_MODEL = 'gpt-transcribe';

// Expected languages for code-switching audio (the speaker mixes FR/EN).
// Only sent to models that support the `languages` array.
const TRANSCRIPTION_LANGUAGES = (process.env.TRANSCRIPTION_LANGUAGES || 'fr,en')
    .split(',')
    .map(code => code.trim())
    .filter(Boolean);

const TRANSCRIPTION_MODEL_CONFIG = {
    // Current generation: best handling of mixed-language (FR/EN) speech.
    // Note: only supports 'json'/'text' (no verbose_json, no SRT/VTT/timestamps).
    'gpt-transcribe': {
        responseFormat: 'json',
        supportsPrompt: false,
        supportsLogprobs: true,
        supportsDiarization: false,
        supportsLanguages: true
    },
    'whisper-1': {
        responseFormat: 'verbose_json',
        supportsPrompt: true,
        supportsLogprobs: false,
        supportsDiarization: false
    },
    'gpt-4o-mini-transcribe': {
        responseFormat: 'json',
        supportsPrompt: true,
        supportsLogprobs: true,
        supportsDiarization: false
    },
    'gpt-4o-transcribe': {
        responseFormat: 'json',
        supportsPrompt: true,
        supportsLogprobs: true,
        supportsDiarization: false
    },
    'gpt-4o-transcribe-diarize': {
        responseFormat: 'diarized_json',
        supportsPrompt: false,
        supportsLogprobs: false,
        supportsDiarization: true
    }
};

class OpenAIService {
    static getDefaultTranscriptionModel() {
        return DEFAULT_TRANSCRIPTION_MODEL;
    }

    static getSupportedTranscriptionModels() {
        return Object.keys(TRANSCRIPTION_MODEL_CONFIG);
    }

    constructor() {
        // Load environment variables
        require('dotenv').config();

        if (!process.env.OPENAI_API_KEY) {
            throw new Error('OPENAI_API_KEY is required in .env file');
        }

        // Allow configuring base URL, timeout and retries (helps with flaky networks)
        const defaultTimeout = parseInt(process.env.OPENAI_TIMEOUT_MS || '180000', 10); // 180s default
        const defaultRetries = parseInt(process.env.OPENAI_MAX_RETRIES || '5', 10);
        this.defaultTimeout = defaultTimeout;
        const clientOptions = {
            apiKey: process.env.OPENAI_API_KEY,
            timeout: defaultTimeout,
            maxRetries: defaultRetries,
        };

        // Prefer custom base URL if provided
        if (process.env.OPENAI_BASE_URL) clientOptions.baseURL = process.env.OPENAI_BASE_URL;

        // If running on Node < 18, inject undici fetch when available for better stability
        const nodeMajor = parseInt(process.versions.node.split('.')[0], 10);
        if (nodeMajor < 18) {
            try {
                const undici = require('undici');
                if (undici?.fetch) {
                    clientOptions.fetch = undici.fetch;
                    console.log('Using undici fetch for OpenAI client (Node < 18).');
                }
            } catch (e) {
                console.warn('undici not installed; consider upgrading to Node 18+ for more reliable fetch.');
            }
        }

        this.openai = new OpenAI(clientOptions);

        this.compressionService = new AudioCompressionService();
        console.log('OpenAI service initialized with audio compression');
    }

    // Note: Whisper auto-detects language. We intentionally skip a separate
    // language-detection API call to avoid a second large upload that can fail
    // on shaky networks and doubles latency/costs.

    getTranscriptionModel(modelOverride = null) {
        const configuredModel = modelOverride || process.env.OPENAI_TRANSCRIPTION_MODEL || DEFAULT_TRANSCRIPTION_MODEL;

        if (!TRANSCRIPTION_MODEL_CONFIG[configuredModel]) {
            console.warn(`Unsupported transcription model "${configuredModel}", using ${DEFAULT_TRANSCRIPTION_MODEL}`);
            return DEFAULT_TRANSCRIPTION_MODEL;
        }

        return configuredModel;
    }

    buildTranscriptionParams(modelOverride = null) {
        const model = this.getTranscriptionModel(modelOverride);
        const config = TRANSCRIPTION_MODEL_CONFIG[model];
        const params = {
            model,
            response_format: config.responseFormat,
            temperature: 0
        };

        if (config.supportsLogprobs) {
            params.include = ['logprobs'];
        }

        if (config.supportsDiarization) {
            params.chunking_strategy = 'auto';
        }

        // Declare expected languages so mid-sentence FR/EN switching is handled
        // instead of the whole file being forced into a single language.
        if (config.supportsLanguages && TRANSCRIPTION_LANGUAGES.length > 0) {
            params.languages = TRANSCRIPTION_LANGUAGES;
        }

        // No transcription prompt: injecting key terms biases Whisper toward
        // hallucinating/repeating those tokens (e.g. "FCDO, CEO, CEO, ...").

        return params;
    }

    /**
     * Normalize the detected language across model families.
     * whisper-1 returns `language: "french"`, gpt-transcribe returns
     * `languages: [{ code: "fr" }]`.
     */
    extractLanguage(transcription) {
        if (Array.isArray(transcription.languages) && transcription.languages.length > 0) {
            const codes = transcription.languages
                .map(entry => (typeof entry === 'string' ? entry : entry?.code))
                .filter(Boolean);
            if (codes.length > 0) {
                return codes.join(',');
            }
        }

        return transcription.language || 'auto';
    }

    calculateTranscriptionConfidence(transcription) {
        if (Array.isArray(transcription.segments) && transcription.segments.length > 0) {
            const segmentsWithLogprob = transcription.segments.filter(seg => typeof seg.avg_logprob === 'number');
            if (segmentsWithLogprob.length > 0) {
                const avgConfidence = segmentsWithLogprob.reduce((sum, seg) =>
                    sum + seg.avg_logprob, 0) / segmentsWithLogprob.length;
                return Math.exp(avgConfidence);
            }
        }

        if (Array.isArray(transcription.logprobs) && transcription.logprobs.length > 0) {
            const tokenLogprobs = transcription.logprobs
                .map(item => item.logprob)
                .filter(logprob => typeof logprob === 'number');

            if (tokenLogprobs.length > 0) {
                const avgLogprob = tokenLogprobs.reduce((sum, logprob) => sum + logprob, 0) / tokenLogprobs.length;
                return Math.exp(avgLogprob);
            }
        }

        return null; // no evidence (no segments, no logprobs) → unknown, not "100%"
    }

    /**
     * Transcribe audio file using OpenAI transcription API with enhanced configuration
     * @param {string} audioFilePath - Path to the audio file
     * @param {string} modelOverride - Optional transcription model id
     * @returns {Promise<{success: boolean, text?: string, language?: string, confidence?: number, error?: string}>}
     */
    async transcribeAudio(audioFilePath, modelOverride = null) {
        let compressedFilePath = null;
        try {
            console.log('Starting OpenAI transcription for:', audioFilePath);

            // Check if file exists
            if (!fs.existsSync(audioFilePath)) {
                throw new Error(`Audio file not found: ${audioFilePath}`);
            }

            // Prepare file for OpenAI transcription API (convert/compress if needed)
            const prepResult = await this.compressionService.prepareForWhisper(audioFilePath);

            if (!prepResult.success) {
                throw new Error(prepResult.error);
            }

            const fileToUse = prepResult.filePath;
            compressedFilePath = prepResult.wasCompressed ? fileToUse : null;

            // Optional proactive chunking for large-but-under-limit files
            const statsPre = fs.statSync(fileToUse);
            const sizeMBPre = statsPre.size / (1024 * 1024);
            let chunkInfo = null;
            const chunkThresholdMB = parseFloat(process.env.WHISPER_CHUNK_THRESHOLD_MB || '12');
            const chunkMinutes = parseInt(process.env.WHISPER_CHUNK_MINUTES || '3', 10);
            if (!prepResult.wasChunked && chunkThresholdMB > 0 && sizeMBPre > chunkThresholdMB) {
                console.log(`File is ${sizeMBPre.toFixed(2)}MB, exceeding chunk threshold ${chunkThresholdMB}MB. Splitting into ~${chunkMinutes}min chunks...`);
                const split = await this.compressionService.splitAudioIntoChunks(fileToUse, chunkMinutes);
                if (split.success && Array.isArray(split.chunks) && split.chunks.length > 0) {
                    chunkInfo = { chunks: split.chunks, totalChunks: split.chunks.length };
                } else {
                    console.warn('Chunking requested but failed; proceeding with single upload.', split.error || 'unknown error');
                }
            }

            // Get file stats for logging
            const stats = fs.statSync(fileToUse);
            const fileSizeMB = (stats.size / (1024 * 1024)).toFixed(2);
            const wasChunked = !!(prepResult.wasChunked || chunkInfo);
            const chunks = wasChunked ? (prepResult.chunks || chunkInfo?.chunks) : null;
            const totalChunks = wasChunked ? (prepResult.totalChunks || chunkInfo?.totalChunks || (chunks ? chunks.length : 0)) : 0;
            const flags = [
                prepResult.wasCompressed ? 'COMPRESSED' : null,
                wasChunked ? `CHUNKED x${totalChunks}` : null,
            ].filter(Boolean).join(' ');
            console.log(`Using file: ${fileToUse} (${fileSizeMB}MB)${flags ? ' [' + flags + ']' : ''}`);


            // Call OpenAI transcription API with model-specific parameters.
            const baseParams = this.buildTranscriptionParams(modelOverride);
            console.log(`Using OpenAI transcription model: ${baseParams.model}`);

            let transcription;
            if (wasChunked && Array.isArray(chunks) && chunks.length > 0) {
                console.log(`Processing chunked transcription: ${chunks.length} chunks`);

                // Process chunks in parallel with concurrency limit
                const CONCURRENCY_LIMIT = 3;
                const results = new Array(chunks.length);
                const allSegments = [];
                const allLogprobs = [];

                // Helper to process a single chunk
                const processChunk = async (chunkPath, index) => {
                    try {
                        const params = {
                            ...baseParams,
                            file: await OpenAI.toFile(fs.createReadStream(chunkPath), path.basename(chunkPath))
                        };
                        console.log(`Uploading chunk ${index + 1}/${chunks.length} -> ${path.basename(chunkPath)}`);
                        const chunkResult = await this.callTranscriptionWithRetry(params, chunkPath);
                        results[index] = (chunkResult.text || '').trim();
                        if (Array.isArray(chunkResult.segments)) {
                            allSegments.push(...chunkResult.segments);
                        }
                        if (Array.isArray(chunkResult.logprobs)) {
                            allLogprobs.push(...chunkResult.logprobs);
                        }
                    } finally {
                        try { fs.unlinkSync(chunkPath); } catch (_) { }
                    }
                };

                // Execute with concurrency limit
                for (let i = 0; i < chunks.length; i += CONCURRENCY_LIMIT) {
                    const batch = chunks.slice(i, i + CONCURRENCY_LIMIT);
                    await Promise.all(batch.map((chunk, batchIndex) =>
                        processChunk(chunk, i + batchIndex)
                    ));
                }

                transcription = { text: results.filter(Boolean).join('\n\n'), segments: allSegments, logprobs: allLogprobs };
                console.log('OpenAI transcription completed successfully (chunked)');
            } else {
                const params = {
                    ...baseParams,
                    file: await OpenAI.toFile(fs.createReadStream(fileToUse), path.basename(fileToUse))
                };
                transcription = await this.callTranscriptionWithRetry(params, fileToUse);
                console.log('OpenAI transcription completed successfully');
            }

            // Clean up compressed file if it was created
            if (compressedFilePath) {
                await this.compressionService.cleanup(compressedFilePath);
            }

            // Extract detailed information from verbose response
            const text = transcription.text || transcription;
            const language = this.extractLanguage(transcription);

            const confidence = this.calculateTranscriptionConfidence(transcription);

            console.log(confidence === null ? 'Transcription confidence: n/a' : `Transcription confidence: ${(confidence * 100).toFixed(1)}%`);

            return {
                success: true,
                text: text.trim(),
                language: language,
                confidence: confidence
            };

        } catch (error) {
            console.error('OpenAI transcription error:', error);

            // Clean up compressed file even on error
            if (compressedFilePath) {
                await this.compressionService.cleanup(compressedFilePath);
            }

            let errorMessage = 'Transcription failed';

            if (error.code === 'ENOENT') {
                errorMessage = 'Audio file not found';
            } else if (error.status === 413) {
                errorMessage = 'File too large (max 25MB for OpenAI transcription API)';
            } else if (error.status === 400) {
                errorMessage = 'Invalid audio file format or corrupted file';
            } else if (error.status === 401) {
                errorMessage = 'Invalid OpenAI API key';
            } else if (error.status === 429) {
                errorMessage = 'Rate limit exceeded, please try again later';
            } else if (error.cause && (error.cause.code === 'ECONNRESET' || error.cause.code === 'ETIMEDOUT')) {
                errorMessage = 'Connection error. Check internet/VPN/proxy or try again.';
            } else if (error.message) {
                errorMessage = error.message;
            }

            return {
                success: false,
                error: errorMessage
            };
        }
    }

    /**
     * Call OpenAI transcription API with retry logic for network errors
     * @param {object} requestParams - Parameters for transcription API
     * @param {string} filePath - Path to audio file for recreating stream
     * @param {number} maxRetries - Maximum number of retries
     * @returns {Promise<string>} - Transcribed text
     */
    /**
     * Run an SDK request under a HARD deadline. The SDK's `timeout` only covers the wait for response headers
     * (fetchWithTimeout); if the server then stalls while sending the body, the request hangs forever (observed:
     * a diarization request idle for 30+ min with an ESTABLISHED socket). We pass our own AbortSignal — aborting it
     * also tears down the body stream — and reject ourselves on abort so the caller never waits past the deadline.
     * @param {(opts: object) => Promise<any>} makeRequest receives the request options to spread (signal included)
     */
    async withHardDeadline(makeRequest, requestOptions = {}) {
        const ms = (requestOptions.timeout || this.defaultTimeout || 180000) + 30000; // +30 s grace over the SDK timeout
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), ms);
        try {
            return await Promise.race([
                makeRequest({ ...requestOptions, signal: ac.signal }),
                new Promise((_, reject) => ac.signal.addEventListener('abort', () => reject(Object.assign(
                    new Error(`Hard timeout: no complete response within ${Math.round(ms / 1000)} s`),
                    { code: 'ERR_HARD_TIMEOUT', name: 'APIConnectionError' })))),
            ]);
        } finally { clearTimeout(timer); }
    }

    async callTranscriptionWithRetry(requestParams, filePath, maxRetries = parseInt(process.env.OPENAI_MAX_RETRIES || '6', 10), requestOptions = {}) {
        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            try {
                // Recreate file stream for each attempt
                if (attempt > 1) {
                    console.log(`Retry attempt ${attempt}/${maxRetries} for OpenAI transcription API`);
                    // Rebuild as File each attempt to ensure clean upload body
                    requestParams.file = await OpenAI.toFile(
                        fs.createReadStream(filePath),
                        path.basename(filePath)
                    );
                }

                // Disable the SDK's own retries here: on a retry it would re-send the already-consumed file stream
                // (→ truncated body → server resets the connection = the ECONNRESET we observed). Our loop recreates the stream.
                const transcription = await this.withHardDeadline(opts => this.openai.audio.transcriptions.create(requestParams, { maxRetries: 0, ...opts }), requestOptions);
                return transcription;

            } catch (error) {
                const code = error?.cause?.code || error?.code || 'UNKNOWN';
                console.error(`Transcription attempt ${attempt} failed:`, error.message, `(code=${code})`);

                // Don't retry for client errors (400, 401, etc.)
                if (typeof error.status === 'number' && error.status >= 400 && error.status < 500) {
                    throw error;
                }

                // Don't retry on last attempt
                if (attempt === maxRetries) {
                    throw error;
                }

                // Exponential backoff; network resets (ECONNRESET/ETIMEDOUT) get longer waits —
                // a multi-hour batch must survive a brief connectivity blip: ~5s, 10s, 20s, 40s, 60s
                const isNetwork = /ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|EPIPE|EPROTO|UND_ERR|ERR_HARD_TIMEOUT/.test(code) || /Connection error|socket hang up|timed out/i.test(error?.message || "") || error?.name === 'APIConnectionError';
                const waitTime = isNetwork ? Math.min(60000, 5000 * Math.pow(2, attempt - 1)) : Math.pow(2, attempt) * 1000;
                console.log(`Waiting ${waitTime}ms before retry...`);
                await new Promise(resolve => setTimeout(resolve, waitTime));
            }
        }
    }

    /**
     * Call GPT API with retry logic for network errors
     * @param {object} requestParams - Parameters for GPT API
     * @param {number} maxRetries - Maximum number of retries
     * @returns {Promise<object>} - GPT response
     */
    async callGPTWithRetry(requestParams, maxRetries = 3, requestOptions = {}) {
        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            try {
                if (attempt > 1) {
                    console.log(`Retry attempt ${attempt}/${maxRetries} for GPT API`);
                }

                const completion = await this.withHardDeadline(opts => this.openai.chat.completions.create(requestParams, opts), requestOptions);
                return completion;

            } catch (error) {
                console.error(`GPT attempt ${attempt} failed:`, error.message);

                // Don't retry for client errors (400, 401, etc.)
                if (error.status >= 400 && error.status < 500) {
                    throw error;
                }

                // Don't retry on last attempt
                if (attempt === maxRetries) {
                    throw error;
                }

                // Wait before retry (exponential backoff)
                const waitTime = Math.pow(2, attempt) * 1000; // 2s, 4s, 8s
                console.log(`Waiting ${waitTime}ms before retry...`);
                await new Promise(resolve => setTimeout(resolve, waitTime));
            }
        }
    }

    /**
     * Detect content type from transcription text
     * @param {string} text - Raw transcription text
     * @param {string} context - Context information
     * @returns {string} - Content type classification
     */
    detectContentType(text, context = '') {
        const lowerText = text.toLowerCase();
        const lowerContext = context.toLowerCase();

        // Meeting indicators
        if (lowerText.includes('réunion') || lowerText.includes('meeting') ||
            lowerText.includes('ordre du jour') || lowerText.includes('action items') ||
            lowerText.includes('décision') || lowerContext.includes('meeting')) {
            return 'RÉUNION';
        }

        // Technical/development content
        if (lowerText.includes('api') || lowerText.includes('code') ||
            lowerText.includes('développement') || lowerText.includes('bug') ||
            lowerText.includes('feature') || lowerContext.includes('technical')) {
            return 'TECHNIQUE';
        }

        // Business/strategy content
        if (lowerText.includes('stratégie') || lowerText.includes('business') ||
            lowerText.includes('marché') || lowerText.includes('client') ||
            lowerText.includes('revenue') || lowerContext.includes('business')) {
            return 'BUSINESS';
        }

        // Educational/training content
        if (lowerText.includes('formation') || lowerText.includes('cours') ||
            lowerText.includes('apprentissage') || lowerText.includes('tutorial') ||
            lowerContext.includes('training')) {
            return 'FORMATION';
        }

        return 'GÉNÉRAL';
    }

    /**
     * Get organization strategy based on content type
     * @param {string} contentType - Detected content type
     * @returns {string} - Organization instructions
     */
    getOrganizationStrategy(contentType) {
        return PROMPTS.ORGANIZATION_STRATEGIES[contentType] || PROMPTS.ORGANIZATION_STRATEGIES['GÉNÉRAL'];
    }

    /**
     * Organize and structure text using GPT-4
     * @param {string} rawText - Raw transcription text
     * @param {string} filename - Original filename for context
     * @param {string} contextInstructions - Combined context instructions
     * @returns {Promise<{success: boolean, organizedText?: string, summary?: string, error?: string}>}
     */
    async organizeText(rawText, filename = '', contextInstructions = '') {
        try {
            console.log('Starting GPT-4 text organization...');

            if (!rawText || rawText.trim().length === 0) {
                throw new Error('No text provided for organization');
            }

            // Detect content type and adapt organization strategy
            const contentType = this.detectContentType(rawText, contextInstructions);
            const organizationStrategy = this.getOrganizationStrategy(contentType);

            let prompt = `Tu es un assistant expert en organisation et correction de contenu audio transcrit avec une connaissance approfondie des domaines métier.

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

            const completion = await this.callGPTWithRetry({
                model: "gpt-4o", // Full GPT-4 for superior organization
                messages: [
                    {
                        role: "system",
                        content: PROMPTS.SYSTEM_ROLES.ORGANIZER
                    },
                    {
                        role: "user",
                        content: prompt
                    }
                ],
                max_tokens: 8000, // Doubled for comprehensive organization
                temperature: 0.1, // Very focused for accuracy, will increase for creative sections
            });

            const organizedText = completion.choices[0]?.message?.content?.trim();

            if (!organizedText) {
                throw new Error('No organized text received from GPT-4');
            }

            // Generate a summary
            const summaryPrompt = `Résume en 2-3 phrases les points essentiels de ce texte:

${organizedText}`;

            const summaryCompletion = await this.callGPTWithRetry({
                model: "gpt-4o-mini",
                messages: [
                    {
                        role: "system",
                        content: PROMPTS.SYSTEM_ROLES.SUMMARIZER
                    },
                    {
                        role: "user",
                        content: summaryPrompt
                    }
                ],
                max_tokens: 200,
                temperature: 0.3,
            });

            const summary = summaryCompletion.choices[0]?.message?.content?.trim() || 'Résumé non disponible';

            console.log('GPT-4 text organization completed successfully');

            return {
                success: true,
                organizedText,
                summary
            };

        } catch (error) {
            console.error('GPT-4 organization error:', error);

            let errorMessage = 'Text organization failed';

            if (error.status === 401) {
                errorMessage = 'Invalid OpenAI API key';
            } else if (error.status === 429) {
                errorMessage = 'Rate limit exceeded, please try again later';
            } else if (error.status === 400) {
                errorMessage = 'Invalid request to GPT-4';
            } else if (error.message) {
                errorMessage = error.message;
            }

            return {
                success: false,
                error: errorMessage
            };
        }
    }

    /**
     * Generate a detailed synthesis/summary from raw transcription
     * @param {string} rawText - Raw transcription text
     * @param {string} language - Language of the content (fr/en)
     * @returns {Promise<{success: boolean, synthesis?: string, keyPoints?: string[], error?: string}>}
     */
    async generateSynthesis(rawText, language = 'fr') {
        try {
            console.log('Starting synthesis generation...');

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

            const completion = await this.callGPTWithRetry({
                model: "gpt-4o-mini",
                messages: [
                    {
                        role: "system",
                        content: isFrench
                            ? "Tu es un assistant expert en synthèse de réunions, interviews et contenus audio. Tu produis des synthèses claires, structurées et actionnables."
                            : "You are an expert assistant in summarizing meetings, interviews and audio content. You produce clear, structured and actionable summaries."
                    },
                    {
                        role: "user",
                        content: prompt
                    }
                ],
                max_tokens: 2000,
                temperature: 0.3,
            });

            const synthesis = completion.choices[0]?.message?.content?.trim();

            if (!synthesis) {
                throw new Error('No synthesis received from GPT');
            }

            // Extract key points from the synthesis
            const keyPointsMatch = synthesis.match(/## 🎯 (?:Points Clés|Key Points)\n([\s\S]*?)(?=\n## |$)/i);
            let keyPoints = [];
            if (keyPointsMatch) {
                keyPoints = keyPointsMatch[1]
                    .split('\n')
                    .filter(line => line.trim().startsWith('-'))
                    .map(line => line.replace(/^-\s*/, '').trim());
            }

            console.log('Synthesis generation completed successfully');

            return {
                success: true,
                synthesis,
                keyPoints
            };

        } catch (error) {
            console.error('Synthesis generation error:', error);

            let errorMessage = 'Synthesis generation failed';

            if (error.status === 401) {
                errorMessage = 'Invalid OpenAI API key';
            } else if (error.status === 429) {
                errorMessage = 'Rate limit exceeded, please try again later';
            } else if (error.message) {
                errorMessage = error.message;
            }

            return {
                success: false,
                error: errorMessage
            };
        }
    }

    /**
     * Speaker diarization on a single (<=24MB) audio file.
     * Returns raw segments { speaker: 'A'|'B'|..., start, end, text }.
     */
    async diarizeAudio(filePath, opts = {}) {
        try {
            console.log('Starting OpenAI diarization for:', filePath, opts.knownSpeakers?.length ? `(with ${opts.knownSpeakers.length} known speaker reference(s))` : '');
            const params = {
                model: 'gpt-4o-transcribe-diarize',
                response_format: 'diarized_json',
                chunking_strategy: 'auto',
                file: await OpenAI.toFile(fs.createReadStream(filePath), path.basename(filePath))
            };
            // Voice references keep speaker labels consistent across chunks of a long recording.
            // API: up to 4 known speakers, each reference 2–10 s, data URL (audio/wav;base64).
            if (Array.isArray(opts.knownSpeakers) && opts.knownSpeakers.length) {
                const known = opts.knownSpeakers.slice(0, 4);
                params.known_speaker_names = known.map(k => k.name);
                params.known_speaker_references = known.map(k => k.dataUrl);
            }
            // Diarization of a 10-min chunk takes ~3 min server-side: give it a 15-min request timeout (default client timeout is 3 min)
            const result = await this.callTranscriptionWithRetry(params, filePath, undefined, { timeout: 15 * 60 * 1000 });
            const segments = Array.isArray(result.segments) ? result.segments : [];
            console.log(`Diarization completed: ${segments.length} segments, ${new Set(segments.map(s => s.speaker)).size} speaker(s)`);
            return { success: true, segments, duration: result.duration || null, text: result.text || '' };
        } catch (error) {
            console.error('OpenAI diarization error:', error);
            let message = 'Diarization failed';
            if (error.status === 413) message = 'Fichier trop volumineux pour la diarisation (max 25MB)';
            else if (error.status === 400 && /longer than \d+ seconds/.test(error.message || '')) message = `Audio trop long pour un passage de diarisation: ${error.message}`;
            else if (error.status === 401) message = 'Invalid OpenAI API key';
            else if (error.status === 429) message = 'Rate limit exceeded, please try again later';
            else if (error.message) message = error.message;
            return { success: false, error: message };
        }
    }

    /**
     * Infer speaker names/roles from context. Returns { A: {name, role, reason}, ... }.
     */
    async suggestSpeakerNames(turns, referenceText = '', hints = null) {
        try {
            const completion = await this.callGPTWithRetry({
                model: 'gpt-4o',
                messages: [
                    { role: 'system', content: SPEAKER_SYSTEM },
                    { role: 'user', content: buildSpeakerPrompt(turns, referenceText, hints) }
                ],
                response_format: { type: 'json_object' },
                max_tokens: 2500,
                temperature: 0,
            });
            const parsed = parseJsonObject(completion.choices[0]?.message?.content);
            return { success: !!parsed, suggestions: parsed || {} };
        } catch (error) {
            console.error('GPT speaker-name inference error:', error);
            return { success: false, suggestions: {}, error: error.message };
        }
    }

    /**
     * Generic structured-JSON completion (provider-agnostic contract shared with AnthropicService).
     * @returns {Promise<{success: boolean, data?: object, raw?: string, usage?: object, error?: string}>}
     */
    async completeJson(system, user, { maxTokens = 4000, model = 'gpt-4o' } = {}) {
        try {
            // Long structured answers (up to 8000 tokens) can exceed the 3-min default at ~50 tok/s: allow 10 min per request
            const completion = await this.callGPTWithRetry({
                model,
                messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
                response_format: { type: 'json_object' },
                max_tokens: maxTokens,
                temperature: 0,
            }, 3, { timeout: 10 * 60 * 1000 });
            const raw = completion.choices[0]?.message?.content || '';
            const truncated = completion.choices[0]?.finish_reason === 'length';
            const data = parseJsonObject(raw);
            return data ? { success: true, data, raw, truncated, usage: completion.usage }
                : { success: false, raw, truncated, error: truncated ? `Invalid JSON from model (output truncated at ${maxTokens} tokens)` : 'Invalid JSON from model' };
        } catch (error) {
            console.error('GPT completeJson error:', error.message);
            return { success: false, error: error.message };
        }
    }

    /**
     * Plain-text completion (provider-agnostic contract shared with AnthropicService).
     * @returns {Promise<{success: boolean, text?: string, truncated?: boolean, error?: string}>}
     */
    async completeText(system, user, { maxTokens = 8000, model = 'gpt-4o' } = {}) {
        try {
            const completion = await this.callGPTWithRetry({
                model,
                messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
                max_tokens: maxTokens,
                temperature: 0.1,
            }, 3, { timeout: 10 * 60 * 1000 });
            const text = (completion.choices[0]?.message?.content || '').trim();
            if (!text) return { success: false, error: 'Réponse vide de GPT' };
            return { success: true, text, truncated: completion.choices[0]?.finish_reason === 'length', model };
        } catch (error) {
            console.error('GPT completeText error:', error.message);
            return { success: false, error: error.message };
        }
    }

    /**
     * Produce a faithful, cleaned version of a raw transcript (no summary,
     * no restructuring). Preserves English/French code-switching.
     * @returns {Promise<{success: boolean, corrected?: string, error?: string}>}
     */
    async correctTranscription(rawText) {
        try {
            console.log('Starting GPT transcription correction...');
            if (!rawText || rawText.trim().length === 0) {
                throw new Error('No text provided for correction');
            }

            const completion = await this.callGPTWithRetry({
                model: 'gpt-4o',
                messages: [
                    { role: 'system', content: CORRECTION_SYSTEM },
                    { role: 'user', content: buildCorrectionPrompt(rawText) }
                ],
                max_tokens: 16000,
                temperature: 0.1,
            });

            const corrected = completion.choices[0]?.message?.content?.trim();
            if (!corrected) {
                throw new Error('No corrected text received from GPT');
            }

            console.log('GPT transcription correction completed successfully');
            return { success: true, corrected };

        } catch (error) {
            console.error('GPT correction error:', error);

            let errorMessage = 'Transcription correction failed';
            if (error.status === 401) errorMessage = 'Invalid OpenAI API key';
            else if (error.status === 429) errorMessage = 'Rate limit exceeded, please try again later';
            else if (error.message) errorMessage = error.message;

            return { success: false, error: errorMessage };
        }
    }
}

module.exports = OpenAIService;
