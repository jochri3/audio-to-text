const ffmpeg = require('fluent-ffmpeg');
const ffmpegPath = require('ffmpeg-static');
const ffprobePath = require('ffprobe-static').path;
const fs = require('fs-extra');
const path = require('path');
const os = require('os');

// Use the bundled ffmpeg + ffprobe binaries so we don't depend on a system
// install (a broken Homebrew ffprobe was crashing metadata reads + chunking).
ffmpeg.setFfmpegPath(ffmpegPath);
ffmpeg.setFfprobePath(ffprobePath);

class AudioCompressionService {
    constructor() {
        this.maxFileSizeBytes = 24 * 1024 * 1024; // 24MB (slightly under OpenAI's 25MB limit)
        this.maxSingleUploadDurationSeconds = parseInt(
            process.env.OPENAI_TRANSCRIPTION_MAX_CHUNK_SECONDS ||
            process.env.WHISPER_MAX_CHUNK_SECONDS ||
            '1200',
            10
        ); // 20 minutes keeps long recordings away from model duration limits
    }

    /**
     * Get compression settings based on file size
     * @param {number} fileSizeBytes - File size in bytes
     * @returns {object} - Compression settings
     */
    getCompressionSettings(fileSizeBytes) {
        const fileSizeMB = fileSizeBytes / (1024 * 1024);
        
        if (fileSizeMB > 100) {
            // Ultra aggressive for very large files (>100MB)
            return {
                level: 'ultra-aggressive',
                bitrate: '24k',
                frequency: 8000,  // Very low for speech-only content
                passes: 2
            };
        } else if (fileSizeMB > 50) {
            // Very aggressive for large files (50-100MB)
            return {
                level: 'very-aggressive',
                bitrate: '32k',
                frequency: 12000,
                passes: 2
            };
        } else if (fileSizeMB > 30) {
            // Aggressive for medium-large files (30-50MB)
            return {
                level: 'aggressive',
                bitrate: '48k',
                frequency: 16000,
                passes: 1
            };
        } else {
            // Standard compression for smaller files
            return {
                level: 'standard',
                bitrate: '64k',
                frequency: 16000,
                passes: 1
            };
        }
    }

    /**
     * Perform ultra-aggressive compression as last resort
     * @param {string} inputPath - Path to input file
     * @param {string} outputPath - Path for compressed output
     * @param {object} settings - Compression settings
     * @returns {Promise<{success: boolean, outputPath?: string, originalSize?: number, compressedSize?: number, error?: string}>}
     */
    async performUltraCompression(inputPath, outputPath, settings) {
        return new Promise((resolve) => {
            console.log(`Performing ultra compression with ${settings.bitrate} bitrate, ${settings.frequency}Hz`);
            
            ffmpeg(inputPath)
                .audioCodec('libmp3lame')
                .audioBitrate(settings.bitrate)
                .audioChannels(1) // Mono
                .audioFrequency(settings.frequency)
                .format('mp3')
                .audioFilters([
                    'volume=0.8',  // Slightly reduce volume to help compression
                    'highpass=f=80',  // Remove very low frequencies
                    'lowpass=f=3400'  // Remove high frequencies (speech range is ~80-3400Hz)
                ])
                .outputOptions('-threads 0') // Use all available CPU cores
                .on('start', (commandLine) => {
                    console.log('Ultra compression started:', commandLine);
                })
                .on('progress', (progress) => {
                    if (progress.percent) {
                        console.log(`Ultra compression progress: ${Math.round(progress.percent)}%`);
                    }
                })
                .on('end', () => {
                    try {
                        const inputStats = fs.statSync(inputPath);
                        const outputStats = fs.statSync(outputPath);
                        const outputSizeMB = (outputStats.size / (1024 * 1024)).toFixed(2);
                        
                        console.log(`Ultra compression completed: ${outputSizeMB}MB`);
                        
                        if (outputStats.size > this.maxFileSizeBytes) {
                            resolve({
                                success: false,
                                error: `File still too large after ultra compression: ${outputSizeMB}MB > 24MB`
                            });
                        } else {
                            resolve({
                                success: true,
                                outputPath,
                                originalSize: inputStats.size,
                                compressedSize: outputStats.size
                            });
                        }
                    } catch (error) {
                        console.error('Error reading ultra compressed file stats:', error);
                        resolve({
                            success: false,
                            error: 'Failed to verify ultra compressed file'
                        });
                    }
                })
                .on('error', (error) => {
                    console.error('Ultra compression error:', error);
                    resolve({
                        success: false,
                        error: `Ultra compression failed: ${error.message}`
                    });
                })
                .save(outputPath);
        });
    }

    /**
     * Check if file needs compression
     * @param {string} filePath - Path to audio file
     * @returns {boolean} - True if file needs compression
     */
    needsCompression(filePath) {
        try {
            const stats = fs.statSync(filePath);
            return stats.size > this.maxFileSizeBytes;
        } catch (error) {
            console.error('Error checking file size:', error);
            return false;
        }
    }

    async getAudioMetadata(inputPath) {
        return new Promise((resolve) => {
            ffmpeg.ffprobe(inputPath, (err, metadata) => {
                if (err) {
                    return resolve({
                        success: false,
                        error: err.message
                    });
                }

                resolve({
                    success: true,
                    metadata,
                    duration: Number(metadata?.format?.duration) || 0
                });
            });
        });
    }

    getChunkDurationMinutes() {
        return parseInt(
            process.env.OPENAI_TRANSCRIPTION_CHUNK_MINUTES ||
            process.env.WHISPER_CHUNK_MINUTES ||
            '5',
            10
        );
    }

    /**
     * Compress audio file to fit within OpenAI limits
     * @param {string} inputPath - Path to input file
     * @param {string} outputPath - Path for compressed output (optional)
     * @returns {Promise<{success: boolean, outputPath?: string, originalSize?: number, compressedSize?: number, error?: string}>}
     */
    async compressAudio(inputPath, outputPath = null) {
        return new Promise(async (resolve) => {
            try {
                if (!fs.existsSync(inputPath)) {
                    return resolve({
                        success: false,
                        error: 'Input file does not exist'
                    });
                }

                const originalStats = fs.statSync(inputPath);
                const originalSizeMB = (originalStats.size / (1024 * 1024)).toFixed(2);
                
                console.log(`Compressing audio: ${originalSizeMB}MB -> target: <24MB`);

                // Generate output path if not provided
                if (!outputPath) {
                    const dir = path.dirname(inputPath);
                    const basename = path.basename(inputPath, path.extname(inputPath));
                    outputPath = path.join(dir, `${basename}_compressed.mp3`);
                }

                // Determine compression strategy based on file size
                let compressionSettings = this.getCompressionSettings(originalStats.size);
                
                console.log(`Using ${compressionSettings.level} compression: ${compressionSettings.bitrate} bitrate, ${compressionSettings.frequency}Hz`);

                // Start compression with ffmpeg
                ffmpeg(inputPath)
                    .audioCodec('libmp3lame') // LAME MP3 encoder
                    .audioBitrate(compressionSettings.bitrate)
                    .audioChannels(1) // Mono for speech (reduces size by ~50%)
                    .audioFrequency(compressionSettings.frequency)
                    .format('mp3') // MP3 format
                    .outputOptions('-threads 0') // Use all available CPU cores
                    .on('start', (commandLine) => {
                        console.log('FFmpeg compression started:', commandLine);
                    })
                    .on('progress', (progress) => {
                        if (progress.percent) {
                            console.log(`Compression progress: ${Math.round(progress.percent)}%`);
                        }
                    })
                    .on('end', async () => {
                        try {
                            const compressedStats = fs.statSync(outputPath);
                            const compressedSizeMB = (compressedStats.size / (1024 * 1024)).toFixed(2);
                            
                            console.log(`Compression completed: ${originalSizeMB}MB -> ${compressedSizeMB}MB`);
                            
                            if (compressedStats.size > this.maxFileSizeBytes) {
                                console.warn('File still too large after compression; chunking is required.');
                                try { fs.unlinkSync(outputPath); } catch (_) { }
                                resolve({
                                    success: false,
                                    error: `File still too large after compression: ${compressedSizeMB}MB > 24MB`
                                });
                            } else {
                                resolve({
                                    success: true,
                                    outputPath,
                                    originalSize: originalStats.size,
                                    compressedSize: compressedStats.size
                                });
                            }
                        } catch (error) {
                            console.error('Error reading compressed file stats:', error);
                            resolve({
                                success: false,
                                error: 'Failed to verify compressed file'
                            });
                        }
                    })
                    .on('error', (err) => {
                        console.error('FFmpeg compression error:', err);
                        resolve({
                            success: false,
                            error: `Compression failed: ${err.message}`
                        });
                    })
                    .save(outputPath);

            } catch (error) {
                console.error('Compression setup error:', error);
                resolve({
                    success: false,
                    error: error.message
                });
            }
        });
    }

    /**
     * Process audio file for OpenAI transcription API
     * Converts/compresses if needed, returns path to file ready for API
     * @param {string} inputPath - Path to original audio file
     * @returns {Promise<{success: boolean, filePath?: string, wasCompressed?: boolean, error?: string}>}
     */
    async prepareForWhisper(inputPath) {
        try {
            const ext = path.extname(inputPath).toLowerCase();
            const openAITranscriptionSupportedExts = ['.mp3', '.mp4', '.mpeg', '.mpga', '.m4a', '.wav', '.webm'];
            const needsFormatConversion = !openAITranscriptionSupportedExts.includes(ext);
            const metadataResult = await this.getAudioMetadata(inputPath);
            const durationSeconds = metadataResult.success ? metadataResult.duration : 0;
            const isLongAudio = durationSeconds > this.maxSingleUploadDurationSeconds;

            if (!metadataResult.success) {
                console.warn(`Could not read audio metadata before transcription prep: ${metadataResult.error}`);
            }

            if (isLongAudio) {
                const chunkMinutes = this.getChunkDurationMinutes();
                console.log(`Audio is ${Math.round(durationSeconds)}s, exceeding single upload duration ${this.maxSingleUploadDurationSeconds}s. Splitting into ~${chunkMinutes}min chunks...`);
                const chunkResult = await this.splitAudioIntoChunks(inputPath, chunkMinutes);

                if (chunkResult.success) {
                    return {
                        success: true,
                        filePath: chunkResult.chunks[0],
                        wasCompressed: false,
                        wasChunked: true,
                        chunks: chunkResult.chunks,
                        totalChunks: chunkResult.chunks.length
                    };
                }

                return {
                    success: false,
                    error: chunkResult.error
                };
            }

            if (!needsFormatConversion && !this.needsCompression(inputPath)) {
                console.log('File size OK, no compression needed');
                return {
                    success: true,
                    filePath: inputPath,
                    wasCompressed: false
                };
            }

            if (needsFormatConversion) {
                console.log(`Format ${ext} not supported by OpenAI transcription API, converting to mp3...`);
            } else {
                console.log('File too large, compressing...');
            }
            const compressionResult = await this.compressAudio(inputPath);

            if (!compressionResult.success) {
                // If compression failed due to size, try chunking as last resort
                if (compressionResult.error.includes('still too large')) {
                    console.log('Compression failed, attempting to split file into chunks...');
                    const chunkResult = await this.splitAudioIntoChunks(inputPath, this.getChunkDurationMinutes());
                    
                    if (chunkResult.success) {
                        return {
                            success: true,
                            filePath: chunkResult.chunks[0], // Return first chunk for now
                            wasCompressed: false,
                            wasChunked: true,
                            chunks: chunkResult.chunks,
                            totalChunks: chunkResult.chunks.length
                        };
                    }
                }
                
                return {
                    success: false,
                    error: compressionResult.error
                };
            }

            return {
                success: true,
                filePath: compressionResult.outputPath,
                wasCompressed: true,
                originalSize: compressionResult.originalSize,
                compressedSize: compressionResult.compressedSize
            };

        } catch (error) {
            console.error('Error preparing audio for Whisper:', error);
            return {
                success: false,
                error: error.message
            };
        }
    }

    /**
     * Clean up temporary compressed files
     * @param {string} filePath - Path to compressed file to clean up
     */
    /**
     * Read duration + recording start time (creation_time tag) with the bundled ffprobe.
     * @returns {Promise<{duration: number|null, creationTime: string|null}>}
     */
    probe(inputPath) {
        return new Promise((resolve) => {
            ffmpeg.ffprobe(inputPath, (err, metadata) => {
                if (err || !metadata || !metadata.format) {
                    return resolve({ duration: null, creationTime: null });
                }
                const tags = metadata.format.tags || {};
                const raw = tags.creation_time || tags.CREATION_TIME || null;
                const creationTime = raw && !Number.isNaN(Date.parse(raw)) ? new Date(raw).toISOString() : null;
                resolve({ duration: metadata.format.duration || null, creationTime });
            });
        });
    }

    /**
     * Compress the whole file so it fits in ONE upload (<= maxBytes), choosing the
     * mono/16kHz MP3 bitrate from the duration. Used for diarization: splitting the
     * audio would break speaker-label consistency across chunks (A in chunk 1 is
     * not guaranteed to be A in chunk 2), so the file must go up in a single request.
     * @returns {Promise<{success: boolean, outputPath?: string, bitrateKbps?: number, duration?: number, error?: string}>}
     */
    async compressForSingleRequest(inputPath, maxBytes = this.maxFileSizeBytes, outDir = null) {
        const MIN_KBPS = 32; // below this, speech quality degrades too much for reliable diarization
        const MAX_KBPS = 64;
        const SAFETY = 0.93;  // leave headroom for container overhead

        const { duration } = await this.probe(inputPath);
        if (!duration) {
            return { success: false, error: 'Impossible de lire la durée du fichier audio' };
        }

        const kbps = Math.floor((maxBytes * SAFETY * 8) / duration / 1000);
        if (kbps < MIN_KBPS) {
            const maxMinutes = Math.floor((maxBytes * SAFETY * 8) / (MIN_KBPS * 1000) / 60);
            return {
                success: false,
                error: `Fichier trop long pour une diarisation en un seul passage (${Math.round(duration / 60)} min, maximum ~${maxMinutes} min). Les étiquettes de locuteurs ne resteraient pas cohérentes en découpant.`
            };
        }
        const bitrateKbps = Math.min(MAX_KBPS, kbps);

        const dir = outDir || path.dirname(inputPath);
        const basename = path.basename(inputPath, path.extname(inputPath));
        const outputPath = path.join(dir, `${basename}_diarize_${bitrateKbps}k.mp3`);

        return new Promise((resolve) => {
            ffmpeg(inputPath)
                .audioCodec('libmp3lame')
                .audioBitrate(`${bitrateKbps}k`)
                .audioChannels(1)
                .audioFrequency(16000)
                .format('mp3')
                .outputOptions('-threads 0')
                .on('end', () => {
                    try {
                        const size = fs.statSync(outputPath).size;
                        if (size > maxBytes) {
                            fs.removeSync(outputPath);
                            return resolve({ success: false, error: `Fichier encore trop volumineux après compression (${(size / 1024 / 1024).toFixed(1)} Mo)` });
                        }
                    } catch (_) { /* ignore */ }
                    resolve({ success: true, outputPath, bitrateKbps, duration });
                })
                .on('error', (error) => resolve({ success: false, error: `Compression échouée: ${error.message}` }))
                .save(outputPath);
        });
    }

    /**
     * Longest silence within ±windowSec of `aroundSec`; returns the middle of that silence,
     * or `aroundSec` when none is found. Used to cut long files at natural pauses.
     */
    findSilenceNear(inputPath, aroundSec, windowSec = 90) {
        return new Promise((resolve) => {
            const from = Math.max(0, aroundSec - windowSec);
            const silences = [];
            let cur = null;
            ffmpeg(inputPath).seekInput(from).duration(windowSec * 2)
                .audioFilters('silencedetect=noise=-30dB:d=0.5').format('null')
                .on('stderr', line => {
                    let m;
                    if ((m = line.match(/silence_start:\s*([\d.]+)/))) cur = from + parseFloat(m[1]);
                    if ((m = line.match(/silence_end:\s*([\d.]+)/)) && cur !== null) { silences.push({ start: cur, end: from + parseFloat(m[1]) }); cur = null; }
                })
                .on('end', () => {
                    if (!silences.length) return resolve(aroundSec);
                    const best = silences.sort((a, b) => (b.end - b.start) - (a.end - a.start))[0];
                    resolve((best.start + best.end) / 2);
                })
                .on('error', () => resolve(aroundSec))
                .save('/dev/null');
        });
    }

    /** Encode [startSec, startSec+durationSec) as mono 16 kHz MP3 at `bitrateKbps` into outPath. */
    encodeSlice(inputPath, startSec, durationSec, outPath, bitrateKbps = 64) {
        return new Promise((resolve, reject) => {
            ffmpeg(inputPath).seekInput(startSec).duration(durationSec)
                .audioCodec('libmp3lame').audioBitrate(`${bitrateKbps}k`).audioChannels(1).audioFrequency(16000).format('mp3')
                .outputOptions('-threads 0')
                .on('end', () => resolve(outPath)).on('error', reject).save(outPath);
        });
    }

    /**
     * Short WAV clip (mono 16 kHz, PCM 16-bit) as a `data:audio/wav;base64,…` URL —
     * the format expected by `known_speaker_references[]` for voice-consistent diarization.
     */
    async wavDataUrl(inputPath, startSec, durationSec) {
        const out = path.join(os.tmpdir(), `ref_${process.pid}_${Math.round(startSec * 10)}_${Math.random().toString(36).slice(2, 8)}.wav`);
        await new Promise((resolve, reject) => {
            ffmpeg(inputPath).seekInput(startSec).duration(durationSec)
                .audioCodec('pcm_s16le').audioChannels(1).audioFrequency(16000).format('wav')
                .on('end', resolve).on('error', reject).save(out);
        });
        try { return `data:audio/wav;base64,${fs.readFileSync(out).toString('base64')}`; }
        finally { try { fs.unlinkSync(out); } catch (_) { /* ignore */ } }
    }

    async cleanup(filePath) {
        try {
            // Only ever delete temp files this service generated (never arbitrary paths)
            const isOurTempFile = filePath && /_(compressed|ultra_compressed|diarize_(\d+k|c\d+)|chunk_\d+)\b/.test(filePath);
            if (isOurTempFile && fs.existsSync(filePath)) {
                await fs.unlink(filePath);
                console.log('Cleaned up temp file:', filePath);
            }
        } catch (error) {
            console.error('Error cleaning up compressed file:', error);
        }
    }

    /**
     * Split large audio file into chunks for processing
     * @param {string} inputPath - Path to input file
     * @param {number} chunkDurationMinutes - Duration of each chunk in minutes (default: 10)
     * @returns {Promise<{success: boolean, chunks?: string[], error?: string}>}
     */
    async splitAudioIntoChunks(inputPath, chunkDurationMinutes = 10) {
        return new Promise((resolve) => {
            try {
                console.log(`Splitting audio file into ${chunkDurationMinutes}-minute chunks...`);
                
                const dir = path.dirname(inputPath);
                const basename = path.basename(inputPath, path.extname(inputPath));
                const chunks = [];
                let chunkIndex = 0;
                
                // Get audio duration first
                ffmpeg.ffprobe(inputPath, (err, metadata) => {
                    if (err) {
                        console.error('Error getting audio metadata:', err);
                        return resolve({
                            success: false,
                            error: `Failed to analyze audio file: ${err.message}`
                        });
                    }
                    
                    const duration = metadata.format.duration;
                    const chunkDuration = chunkDurationMinutes * 60; // Convert to seconds
                    const numChunks = Math.ceil(duration / chunkDuration);
                    
                    console.log(`Audio duration: ${Math.round(duration)}s, creating ${numChunks} chunks`);
                    
                    const processChunk = (startTime) => {
                        const outputPath = path.join(dir, `${basename}_chunk_${chunkIndex + 1}.mp3`);
                        
                        ffmpeg(inputPath)
                            .seekInput(startTime)
                            .duration(chunkDuration)
                            .audioCodec('libmp3lame')
                            .audioBitrate('64k')
                            .audioChannels(1)
                            .audioFrequency(16000)
                            .format('mp3')
                            .outputOptions('-threads 0') // Use all available CPU cores
                            .on('end', () => {
                                chunks.push(outputPath);
                                chunkIndex++;
                                
                                const nextStartTime = startTime + chunkDuration;
                                
                                if (nextStartTime < duration && chunkIndex < numChunks) {
                                    // Process next chunk
                                    processChunk(nextStartTime);
                                } else {
                                    // All chunks processed
                                    console.log(`Successfully created ${chunks.length} audio chunks`);
                                    resolve({
                                        success: true,
                                        chunks: chunks
                                    });
                                }
                            })
                            .on('error', (error) => {
                                console.error(`Error creating chunk ${chunkIndex + 1}:`, error);
                                resolve({
                                    success: false,
                                    error: `Failed to create chunk ${chunkIndex + 1}: ${error.message}`
                                });
                            })
                            .save(outputPath);
                    };
                    
                    // Start processing from the beginning
                    processChunk(0);
                });
                
            } catch (error) {
                console.error('Error in splitAudioIntoChunks:', error);
                resolve({
                    success: false,
                    error: `Audio splitting failed: ${error.message}`
                });
            }
        });
    }

    /**
     * Cleanup temporary files
     * @param {string[]} filePaths - Array of file paths to delete
     */
    async cleanupTempFiles(filePaths) {
        for (const filePath of filePaths) {
            try {
                if (fs.existsSync(filePath)) {
                    fs.unlinkSync(filePath);
                    console.log(`Cleaned up temporary file: ${filePath}`);
                }
            } catch (error) {
                console.warn(`Failed to cleanup file ${filePath}:`, error.message);
            }
        }
    }
}

module.exports = AudioCompressionService;
