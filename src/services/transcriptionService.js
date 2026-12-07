const database = require('../models/database');
const whisperProvider = require('./whisperProvider');
const OpenAIService = require('./openaiService');
const textProvider = require('./textProvider');
const transcriptionCleanupService = require('./transcriptionCleanupService');
const AudioCompressionService = require('./audioCompressionService');
const jobRegistry = require('./jobRegistry');
const { createQueue } = require('../utils/taskQueue');

/** UTC, same shape as SQLite's CURRENT_TIMESTAMP ("2026-11-12 14:12:11") so every timestamp column reads alike. */
const sqlNow = () => new Date().toISOString().slice(0, 19).replace('T', ' ');
const fs = require('fs');
const path = require('path');

const VIDEO_EXTS = new Set(['.mp4', '.mov', '.avi', '.webm', '.mkv', '.m4v']);
const LARGE_SOURCE_BYTES = parseInt(process.env.LARGE_SOURCE_MB || '200', 10) * 1024 * 1024;

class TranscriptionService {
    constructor() {
        this.activeTranscriptions = new Map();
        this.openaiService = null; // Lazy initialization for organization
        // Uploads no longer all start at once: FIFO with a limit that depends on the engine (see concurrencyLimit)
        this.enqueueChain = Promise.resolve();
        this.queue = createQueue({
            limit: () => this.concurrencyLimit(),
            worker: job => this.runJob(job),
            onError: error => console.error('Transcription queue error:', error),
        });
    }

    /**
     * Get OpenAI service for organization (lazy init)
     */
    getOpenAIService() {
        if (!this.openaiService) {
            this.openaiService = new OpenAIService();
        }
        return this.openaiService;
    }

    /**
     * Disk hygiene for big inputs: once a video (or any upload > LARGE_SOURCE_MB) is transcribed, the copy kept in
     * uploads/ is replaced by a compact mono 16 kHz MP3 (≈ 21 MB per hour) — enough for the Speakers tab and for a
     * re-transcription. Only the UPLOADED COPY is removed; the user's original file is untouched.
     * Never throws; the original is kept if anything looks wrong. KEEP_ORIGINAL_UPLOADS=true disables it.
     */
    async compactLargeSource(transcriptionId, filePath) {
        try {
            if (process.env.KEEP_ORIGINAL_UPLOADS === 'true' || !filePath || !fs.existsSync(filePath)) return null;
            const size = fs.statSync(filePath).size;
            const isVideo = VIDEO_EXTS.has(path.extname(filePath).toLowerCase());
            if (!isVideo && size <= LARGE_SOURCE_BYTES) return null;

            jobRegistry.setCompacting(transcriptionId, true);
            const compression = new AudioCompressionService();
            const { duration } = await compression.probe(filePath);
            if (!duration) return null;
            const outPath = path.join(path.dirname(filePath), `${path.basename(filePath, path.extname(filePath))}_audio.mp3`);
            await compression.encodeSlice(filePath, 0, duration, outPath, 48);
            if (!(await database.getTranscriptionById(transcriptionId))) {   // supprimée entre-temps : rien ne doit rester
                try { fs.unlinkSync(outPath); } catch (_) { /* ignore */ }
                return null;
            }
            const check = await compression.probe(outPath);
            const outSize = fs.existsSync(outPath) ? fs.statSync(outPath).size : 0;
            if (!check.duration || Math.abs(check.duration - duration) > Math.max(5, duration * 0.02) || outSize < 1024 || outSize >= size) {
                try { fs.unlinkSync(outPath); } catch (_) { /* ignore */ }
                console.warn(`Compact audio not kept for ID ${transcriptionId} (verification failed) — original upload preserved`);
                return null;
            }
            await database.updateTranscription(transcriptionId, { file_path: outPath, filename: path.basename(outPath), file_size: outSize });
            fs.unlinkSync(filePath);
            const mb = n => (n / 1048576).toFixed(0);
            console.log(`Upload compacted for ID ${transcriptionId}: ${mb(size)} MB → ${mb(outSize)} MB (${path.basename(outPath)})`);
            return outPath;
        } catch (error) {
            console.warn(`Compaction skipped for ID ${transcriptionId}: ${error.message}`);
            return null;
        } finally {
            jobRegistry.setCompacting(transcriptionId, false);
        }
    }

    /** Simultaneous transcriptions: local engines share one GPU/CPU; the API mostly waits on the network. */
    async concurrencyLimit() {
        // The engine is per file now (chosen at upload); one limit for the queue. Local runs share the Mac's GPU.
        return parseInt(process.env.LOCAL_TRANSCRIPTION_CONCURRENCY || '2', 10);
    }

    /**
     * Put a transcription in the queue (returns as soon as it is queued, not when it is done).
     * @param {number|string} transcriptionId
     * @param {object} options - Optional overrides {mode: 'api'|'local', model: string}
     */
    enqueue(transcriptionId, options = {}) {
        // Strict arrival order: each enqueue waits for the previous one, so a quick file can never overtake a
        // slower one that was uploaded first (the awaits below take a different time for each file).
        const step = this.enqueueChain.then(async () => {
            const record = await database.getTranscriptionById(transcriptionId);
            if (!record) throw new Error('Transcription not found');
            // The engine is chosen per upload (free local by default) and frozen HERE, at queue time: changing a setting
            // later never changes files already waiting (decision 2026-12-06).
            const engine = options.engine === 'api' || options.mode === 'api' ? 'api' : options.engine === 'local' || options.mode === 'local' ? 'local' : (record.engine === 'api' ? 'api' : 'local');
            jobRegistry.add(transcriptionId, { file: record.original_filename, sizeBytes: record.file_size, audioSec: record.duration, engine });
            await database.updateTranscription(transcriptionId, { status: 'pending', error_message: null, engine });
            this.queue.push({ id: transcriptionId, options: { ...options, engine } });
            if (!record.duration) this.probeDuration(transcriptionId, record.file_path); // not awaited: display only
        });
        this.enqueueChain = step.catch(() => {});
        return step;
    }

    /** Audio length for the table/history as soon as possible (ffprobe reads headers; can take seconds on odd files). */
    async probeDuration(transcriptionId, filePath) {
        try {
            const { duration } = await new AudioCompressionService().probe(filePath);
            if (!duration) return;
            jobRegistry.setInfo(transcriptionId, { audioSec: duration });
            await database.updateTranscription(transcriptionId, { duration });
        } catch (_) { /* unknown until transcribed */ }
    }

    /** Kept for existing callers: same as enqueue(). */
    async processTranscription(transcriptionId, options = {}) {
        try { await this.enqueue(transcriptionId, options); }
        catch (error) { console.error(`Could not queue transcription ${transcriptionId}:`, error.message); }
    }

    /**
     * Do the work for one queued transcription (called by the queue, one slot per call).
     * Never throws: the outcome is written to the database and to the job registry.
     */
    async runJob({ id: transcriptionId, options = {} }) {
        const t0 = Date.now();
        try {
            const transcription = await database.getTranscriptionById(transcriptionId);
            if (!transcription) { jobRegistry.remove(transcriptionId); return; } // deleted while it was waiting

            // Engine frozen at queue time (enqueue); models come from Réglages
            const settings = await whisperProvider.getSettings();
            const engine = options.engine === 'api' ? 'api' : 'local';
            const mode = engine;
            const model = engine === 'local' ? (options.model || settings.model) : settings.apiModel;

            jobRegistry.start(transcriptionId, { engine, model });
            await database.updateTranscription(transcriptionId, {
                status: 'transcribing', engine, model, started_at: sqlNow(), completed_at: null, processing_seconds: null, error_message: null
            });
            if (engine === 'api') jobRegistry.progress(transcriptionId, { stage: 'transcribing', percent: 0, message: `Transcription par OpenAI (${model})…` });

            // Transcribe using WhisperProvider (handles local/API routing)
            const result = await whisperProvider.transcribe(
                transcription.file_path,
                { mode, model: engine === 'local' ? model : undefined, apiModel: engine === 'api' ? model : undefined, transcriptionId: transcriptionId.toString() }
            );

            if (!result.success) {
                throw new Error(result.error || 'Transcription processing failed');
            }

            const rawTranscription = result.text || '';
            const cleanupResult = transcriptionCleanupService.clean(rawTranscription);
            const finalTranscription = cleanupResult.text || rawTranscription;

            // Audio length: reported by the local engine, probed otherwise (the API does not return it)
            let audioSec = result.duration || transcription.duration || null;
            if (!audioSec) { try { audioSec = (await new AudioCompressionService().probe(transcription.file_path)).duration || null; } catch (_) { /* unknown */ } }
            const seconds = +((Date.now() - t0) / 1000).toFixed(1);

            // Update with final transcription result only (no organization/summary)
            await database.updateTranscription(transcriptionId, {
                transcription: finalTranscription,
                raw_transcription: rawTranscription,
                language: result.language || null,
                duration: audioSec || undefined,
                organized_content: null,
                summary: null,
                key_points: null,
                action_items: null,
                status: 'completed',
                completed_at: sqlNow(),
                processing_seconds: seconds,
                error_message: null
            });
            jobRegistry.finish(transcriptionId, { audioSec, chars: finalTranscription.length, language: result.language || null });

            // After success only: shrink what we keep on disk for big sources (never blocks or fails the transcription)
            await this.compactLargeSource(transcriptionId, transcription.file_path);

        } catch (error) {
            const message = String(error && error.message || error || 'Erreur inconnue').replace(/\s+/g, ' ').trim().slice(0, 600);
            jobRegistry.fail(transcriptionId, message);
            await database.updateTranscription(transcriptionId, {
                status: 'error', error_message: message, completed_at: sqlNow(), processing_seconds: +((Date.now() - t0) / 1000).toFixed(1)
            }).catch(updateError => {
                console.error('Failed to update error status:', updateError);
            });
        }
    }

    /**
     * Extract structured data from organized text
     * @param {string} organizedText - The organized markdown text
     * @param {string} summary - The summary
     * @returns {object} - Structured data with key points and action items
     */
    extractStructuredData(organizedText, summary) {
        // Extract key points from markdown headers and bullet points
        const keyPoints = [];
        const actionItems = [];

        // Extract headers as key points
        const headerMatches = organizedText.match(/^#+\s+(.+)$/gm);
        if (headerMatches) {
            headerMatches.forEach(header => {
                const cleanHeader = header.replace(/^#+\s+/, '').trim();
                if (cleanHeader && cleanHeader.length > 5) {
                    keyPoints.push(cleanHeader);
                }
            });
        }

        // Extract bullet points as potential key points
        const bulletMatches = organizedText.match(/^[-*+]\s+(.+)$/gm);
        if (bulletMatches) {
            bulletMatches.slice(0, 5).forEach(bullet => {
                const cleanBullet = bullet.replace(/^[-*+]\s+/, '').replace(/\*\*/g, '').trim();
                if (cleanBullet && cleanBullet.length > 10) {
                    keyPoints.push(cleanBullet);
                }
            });
        }

        // Look for action-oriented content
        const actionPatterns = [
            /\b(?:action|todo|à faire|tâche|objectif|but|plan|prévoir|organiser|programmer)\b/i,
            /\b(?:should|must|need to|will|va|doit|faut|nécessaire)\b/i,
            /\b(?:next|prochain|suivant|étape|step)\b/i
        ];

        const sentences = organizedText.split(/[.!?]+/).filter(s => s.trim().length > 0);
        sentences.forEach(sentence => {
            if (actionPatterns.some(pattern => pattern.test(sentence))) {
                const cleanSentence = sentence.replace(/[#*-]/g, '').trim();
                if (cleanSentence.length > 15 && actionItems.length < 5) {
                    actionItems.push(cleanSentence);
                }
            }
        });

        return {
            keyPoints: keyPoints.length > 0 ? keyPoints.slice(0, 8) : ['Points clés extraits du résumé'],
            actionItems: actionItems.length > 0 ? actionItems : ['Aucune action spécifique identifiée']
        };
    }

    getTranscriptionProgress(transcriptionId) {
        const job = jobRegistry.get(transcriptionId);
        if (job) return job;
        // First check whisperProvider for local Whisper progress
        const whisperProgress = whisperProvider.getProgress(transcriptionId.toString());
        if (whisperProgress) {
            return whisperProgress;
        }
        // Fall back to internal tracking
        return this.activeTranscriptions.get(transcriptionId) || { stage: 'unknown', percent: 0, message: '' };
    }
}

module.exports = new TranscriptionService();
