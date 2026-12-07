/**
 * LocalWhisperService - Service pour transcrire avec Whisper Python local
 * Gère l'installation automatique, le téléchargement des modèles et la transcription
 */

const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const EventEmitter = require('events');
const ffmpegPath = require('ffmpeg-static');
const whisperCpp = require('./whisperCppEngine');
const jobRegistry = require('./jobRegistry');

// openai-whisper shells out to `ffmpeg` from PATH. Put the bundled binary first: the Homebrew one on this machine
// is broken (missing libx265), which made every local transcription fail at "Failed to load audio".
const pythonEnv = () => ({ ...process.env, PATH: `${path.dirname(ffmpegPath)}${path.delimiter}${process.env.PATH || ''}` });

class LocalWhisperService extends EventEmitter {
    constructor() {
        super();
        this.pythonPath = process.env.PYTHON_PATH || 'python3';
        this.scriptPath = path.join(__dirname, '../scripts/whisper_local.py');
        // Store active transcriptions progress
        this.activeTranscriptions = new Map();
    }

    /**
     * Get progress for a transcription
     * @param {string} transcriptionId - ID of the transcription
     * @returns {object|null} Progress info or null
     */
    getProgress(transcriptionId) {
        return this.activeTranscriptions.get(transcriptionId) || null;
    }

    /**
     * Check if Whisper is installed and available
     * @returns {Promise<{available: boolean, models: string[], version?: string, error?: string}>}
     */
    async checkAvailability(model = null) {
        // whisper.cpp models do not need Python at all
        if (model && whisperCpp.handles(model)) {
            const st = whisperCpp.status(model);
            return st.available
                ? { available: true, engine: 'whisper.cpp', version: 'whisper.cpp', models: Object.keys(whisperCpp.MODEL_FILES) }
                : { available: false, engine: 'whisper.cpp', models: [], error: st.error };
        }
        return new Promise((resolve) => {
            try {
                // Check if whisper module is importable
                const result = execSync(
                    `${this.pythonPath} -c "import whisper; print(whisper.__version__)"`,
                    { encoding: 'utf8', timeout: 10000 }
                );

                const version = result.trim();
                console.log(`Local Whisper available, version: ${version}`);

                resolve({
                    available: true,
                    version: version,
                    models: ['tiny', 'base', 'small', 'medium', 'large-v3']
                });
            } catch (error) {
                console.warn('Local Whisper not available:', error.message);
                resolve({
                    available: false,
                    models: [],
                    error: 'Whisper not installed. Run: pip install openai-whisper'
                });
            }
        });
    }

    /**
     * Install Whisper if not present
     * @returns {Promise<{success: boolean, error?: string}>}
     */
    async installWhisper() {
        return new Promise((resolve) => {
            console.log('Installing openai-whisper...');

            const pip = spawn(this.pythonPath, ['-m', 'pip', 'install', 'openai-whisper']);

            let stdout = '';
            let stderr = '';

            pip.stdout.on('data', (data) => {
                stdout += data.toString();
                console.log(`pip: ${data}`);
            });

            pip.stderr.on('data', (data) => {
                stderr += data.toString();
            });

            pip.on('close', (code) => {
                if (code === 0) {
                    console.log('Whisper installed successfully');
                    resolve({ success: true });
                } else {
                    console.error('Whisper installation failed:', stderr);
                    resolve({
                        success: false,
                        error: `Installation failed (code ${code}): ${stderr}`
                    });
                }
            });

            pip.on('error', (error) => {
                resolve({
                    success: false,
                    error: `Failed to start pip: ${error.message}`
                });
            });
        });
    }

    /**
     * Transcribe audio file using local Whisper
     * @param {string} audioFilePath - Path to the audio file
     * @param {object} options - Transcription options
     * @param {string} options.model - Model to use (default: 'small')
     * @param {string} options.language - Language code (null for auto-detect)
     * @param {string} options.transcriptionId - ID for progress tracking
     * @returns {Promise<{success: boolean, text?: string, language?: string, segments?: Array, error?: string}>}
     */
    async transcribe(audioFilePath, options = {}) {
        const model = options.model || 'small';
        const language = options.language || null;
        const transcriptionId = options.transcriptionId || `local-${Date.now()}`;

        // Initialize progress tracking
        this.activeTranscriptions.set(transcriptionId, {
            stage: 'starting',
            percent: 0,
            message: 'Démarrage...',
            startTime: Date.now()
        });

        // Check if file exists
        if (!fs.existsSync(audioFilePath)) {
            this.activeTranscriptions.delete(transcriptionId);
            return {
                success: false,
                error: `Audio file not found: ${audioFilePath}`
            };
        }

        // whisper.cpp engine (large files, Metal GPU): extraction + chunking + progress handled by the engine
        if (whisperCpp.handles(model)) {
            const result = await whisperCpp.transcribe(audioFilePath, {
                model, language,
                onProgress: (stage, percent, message, extra) => this.updateProgress(transcriptionId, stage, percent, message, extra)
            });
            if (result.success) {
                this.updateProgress(transcriptionId, 'complete', 100, 'Terminé!');
                setTimeout(() => this.activeTranscriptions.delete(transcriptionId), 5000);
                return { ...result, confidence: null };
            }
            this.activeTranscriptions.delete(transcriptionId);
            return result;
        }

        // Check if Whisper is available
        const availability = await this.checkAvailability();
        if (!availability.available) {
            // Try to install
            console.log('Whisper not found, attempting to install...');
            this.updateProgress(transcriptionId, 'installing', 5, 'Installation de Whisper...');
            const installResult = await this.installWhisper();
            if (!installResult.success) {
                this.activeTranscriptions.delete(transcriptionId);
                return {
                    success: false,
                    error: `Whisper not available and installation failed: ${installResult.error}`
                };
            }
        }

        return new Promise((resolve) => {
            console.log(`Local Whisper transcription starting: model=${model}, file=${audioFilePath}`);

            const args = [
                this.scriptPath,
                '--audio', audioFilePath,
                '--model', model,
                '--format', 'json'
            ];

            if (language) {
                args.push('--language', language);
            }

            const whisperProcess = spawn(this.pythonPath, args, { env: pythonEnv() });

            let stdout = '';
            let stderr = '';

            whisperProcess.stdout.on('data', (data) => {
                stdout += data.toString();
            });

            whisperProcess.stderr.on('data', (data) => {
                const output = data.toString();
                stderr += output;

                // Parse progress messages
                const lines = output.split('\n');
                for (const line of lines) {
                    if (line.startsWith('PROGRESS:')) {
                        try {
                            const progressData = JSON.parse(line.substring(9));
                            this.updateProgress(
                                transcriptionId,
                                progressData.stage,
                                progressData.percent,
                                progressData.message
                            );
                        } catch (e) {
                            // Not a progress message, ignore
                        }
                    } else if (line.trim() && !line.includes('UserWarning')) {
                        console.log(`Whisper: ${line.trim()}`);
                    }
                }
            });

            whisperProcess.on('close', (code) => {
                if (code === 0) {
                    try {
                        const result = JSON.parse(stdout);
                        console.log(`Local transcription completed. Length: ${result.text?.length || 0} characters`);

                        this.updateProgress(transcriptionId, 'complete', 100, 'Terminé!');

                        // Cleanup after a delay
                        setTimeout(() => {
                            this.activeTranscriptions.delete(transcriptionId);
                        }, 5000);

                        resolve({
                            success: true,
                            text: result.text,
                            language: result.language || 'auto',
                            segments: result.segments,
                            duration: result.duration,
                            confidence: 1.0 // Local Whisper doesn't provide confidence scores
                        });
                    } catch (parseError) {
                        console.error('Failed to parse Whisper output:', parseError);
                        this.activeTranscriptions.delete(transcriptionId);
                        resolve({
                            success: false,
                            error: `Failed to parse transcription result: ${parseError.message}`
                        });
                    }
                } else {
                    console.error(`Whisper process exited with code ${code}:`, stderr);
                    this.activeTranscriptions.delete(transcriptionId);
                    resolve({
                        success: false,
                        error: stderr || `Whisper exited with code ${code}`
                    });
                }
            });

            whisperProcess.on('error', (error) => {
                console.error('Failed to start Whisper process:', error);
                this.activeTranscriptions.delete(transcriptionId);
                resolve({
                    success: false,
                    error: `Failed to start Whisper: ${error.message}`
                });
            });
        });
    }

    /**
     * Update progress for a transcription
     * @param {string} transcriptionId - ID of the transcription
     * @param {string} stage - Current stage
     * @param {number} percent - Progress percentage
     * @param {string} message - Progress message
     */
    updateProgress(transcriptionId, stage, percent, message, extra = {}) {
        const progress = {
            stage,
            percent,
            message,
            updatedAt: Date.now()
        };

        const existing = this.activeTranscriptions.get(transcriptionId);
        if (existing) {
            progress.startTime = existing.startTime;
            progress.elapsed = Date.now() - existing.startTime;
        }

        this.activeTranscriptions.set(transcriptionId, progress);

        // Emit event for real-time updates
        this.emit('progress', transcriptionId, progress);

        // The job registry feeds the console table, /api/jobs and the history page (replaces the per-update log line)
        jobRegistry.progress(transcriptionId, { stage, percent, message, ...extra });
    }
}

module.exports = LocalWhisperService;

