/**
 * whisper.cpp engine for local transcription (Apple Silicon: Metal GPU).
 *
 * Built for LARGE inputs (multi-GB videos, multi-hour recordings):
 *   1. the audio track is extracted ONCE to a mono 16 kHz WAV with the bundled ffmpeg (a 2.5 GB video → ~115 MB/hour);
 *   2. the WAV is cut into ~10-minute chunks at natural silences (no word is cut in half);
 *   3. each chunk is transcribed by its own `whisper-cli` run (`--offset-t/--duration` on the same WAV — no slicing).
 * Per-chunk runs give real progress + ETA, per-chunk language detection (useful when a recording switches between
 * French and English), and bound the damage of a hallucination loop to one chunk instead of the rest of the file.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ffmpegPath = require('ffmpeg-static');
const AudioCompressionService = require('./audioCompressionService');

/** model id (as shown in the UI) → ggml file expected in the model directory */
const MODEL_FILES = {
    'large-v3-turbo': 'ggml-large-v3-turbo.bin',
};
const MODEL_URLS = {
    'large-v3-turbo': 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin',
};
const CHUNK_TARGET_SEC = parseInt(process.env.WHISPER_CPP_CHUNK_SECONDS || '600', 10);
const SILENCE_WINDOW_SEC = 20;      // look for a pause within ±20 s of each target cut
const MIN_CHUNK_SEC = 60;
const THREADS = process.env.WHISPER_CPP_THREADS || String(Math.max(4, Math.min(8, os.cpus().length - 2)));

function binPath() {
    if (process.env.WHISPER_CPP_BIN) return process.env.WHISPER_CPP_BIN;
    for (const p of ['/opt/homebrew/bin/whisper-cli', '/usr/local/bin/whisper-cli']) if (fs.existsSync(p)) return p;
    return 'whisper-cli';
}
function modelDir() {
    return process.env.WHISPER_CPP_MODEL_DIR || path.join(__dirname, '../../models');
}
function modelPath(model) {
    return MODEL_FILES[model] ? path.join(modelDir(), MODEL_FILES[model]) : null;
}
function handles(model) {
    return Object.prototype.hasOwnProperty.call(MODEL_FILES, model);
}

/** @returns {{available: boolean, bin: string, modelPath: string|null, error?: string}} */
function status(model) {
    const bin = binPath();
    const mp = modelPath(model);
    const binOk = bin.includes('/') ? fs.existsSync(bin) : true; // bare name: resolved through PATH at spawn time
    if (!binOk) return { available: false, bin, modelPath: mp, error: 'whisper.cpp introuvable. Installer avec : brew install whisper-cpp' };
    if (!mp || !fs.existsSync(mp)) {
        return { available: false, bin, modelPath: mp, error: `Modèle ${model} absent. Télécharger ${MODEL_URLS[model] || ''} dans ${modelDir()}` };
    }
    return { available: true, bin, modelPath: mp };
}

/**
 * Whisper was trained on subtitled video: on music or silence (typically the end of a recording) it emits subtitle
 * CREDITS that nobody said. Only whole segments that are nothing but such a credit are dropped — never real speech.
 */
const CREDIT_RE = /^[\s\W]*(sous-?titr(age|es)\b.{0,60}(radio-canada|amara\.org|st'? ?501|soci[ée]t[ée])|sous-?titres? (r[ée]alis[ée]s?|faits?) par .{0,60}|subtitles? (by|provided by) .{0,60}|(transcribed|captioned|captions?) by .{0,60}|amara\.org)[\s\W]*$/i;
const isCreditHallucination = text => CREDIT_RE.test(String(text || '').trim());

const hms = t => { const m = String(t).match(/(\d+):(\d+):(\d+(?:\.\d+)?)/); return m ? (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]) : null; };

/** Extract the audio track as mono 16 kHz PCM WAV. onProgress(fraction 0..1) when the duration is known. */
function extractWav(inputPath, outWav, durationSec, onProgress) {
    return new Promise((resolve, reject) => {
        const ff = spawn(ffmpegPath, ['-y', '-v', 'error', '-stats', '-i', inputPath, '-vn', '-sn', '-dn', '-map', '0:a:0', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', outWav]);
        let err = '';
        ff.stderr.on('data', d => {
            const s = d.toString(); err = (err + s).slice(-2000);
            const t = hms((s.match(/time=(\S+)/) || [])[1] || '');
            if (t !== null && durationSec && onProgress) onProgress(Math.min(1, t / durationSec));
        });
        ff.on('error', reject);
        ff.on('close', code => {
            if (code === 0 && fs.existsSync(outWav)) return resolve(outWav);
            const detail = err.split('\n').filter(l => l.trim() && !/time=/.test(l)).slice(-2).join(' ')
                .split(inputPath).join(path.basename(inputPath)).replace(/\[[a-z0-9_]+ @ 0x[0-9a-f]+\]\s*/gi, '').trim();
            reject(new Error(`Fichier audio illisible : la piste audio n'a pas pu être extraite${detail ? ` (${detail})` : ''}`));
        });
    });
}

/** Chunk boundaries (seconds) cut at silences near every CHUNK_TARGET_SEC. */
async function planChunks(wavPath, durationSec, compression) {
    const bounds = [0];
    if (durationSec > CHUNK_TARGET_SEC + MIN_CHUNK_SEC) {
        for (let target = CHUNK_TARGET_SEC; target < durationSec - MIN_CHUNK_SEC; target += CHUNK_TARGET_SEC) {
            let cut = target;
            try { cut = await compression.findSilenceNear(wavPath, target, SILENCE_WINDOW_SEC); } catch (_) { /* keep target */ }
            const last = bounds[bounds.length - 1];
            if (cut - last >= MIN_CHUNK_SEC && durationSec - cut >= MIN_CHUNK_SEC) bounds.push(+cut.toFixed(2));
        }
    }
    bounds.push(durationSec);
    return bounds;
}

/** One whisper-cli run on [startSec, startSec+durSec) of the WAV. */
function runChunk({ bin, model, wavPath, startSec, durSec, language, outBase, extraArgs = [] }) {
    return new Promise((resolve, reject) => {
        const args = ['-m', model, '-f', wavPath, '-ot', String(Math.round(startSec * 1000)), '-d', String(Math.round(durSec * 1000)),
            '-l', language || 'auto', '-t', THREADS, '-oj', '-of', outBase, '-np', '-sns', ...extraArgs];
        const p = spawn(bin, args);
        let err = '';
        p.stderr.on('data', d => { err = (err + d.toString()).slice(-1500); });
        p.stdout.on('data', () => { /* text also goes to stdout; the JSON file is the source of truth */ });
        const killer = setTimeout(() => { p.kill('SIGKILL'); }, Math.max(10 * 60 * 1000, durSec * 4 * 1000));
        p.on('error', e => { clearTimeout(killer); reject(new Error(`whisper.cpp: ${e.message}`)); });
        p.on('close', code => {
            clearTimeout(killer);
            const jsonPath = `${outBase}.json`;
            if (code !== 0 || !fs.existsSync(jsonPath)) return reject(new Error(`whisper.cpp a échoué (code ${code}) : ${err.trim().split('\n').slice(-2).join(' ')}`));
            try {
                const j = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
                fs.unlinkSync(jsonPath);
                const base = startSec * 1000;
                const segments = (j.transcription || []).map(s => {
                    // offsets are relative to the processed window on some builds, absolute on others: normalise to absolute
                    const from = s.offsets ? s.offsets.from : 0, to = s.offsets ? s.offsets.to : 0;
                    const abs = from >= base - 1500 ? 0 : base;
                    return { start: +((from + abs) / 1000).toFixed(2), end: +((to + abs) / 1000).toFixed(2), text: String(s.text || '').trim() };
                }).filter(s => s.text && !isCreditHallucination(s.text));
                resolve({ language: (j.result && j.result.language) || language || 'auto', segments });
            } catch (e) { reject(new Error(`Sortie whisper.cpp illisible : ${e.message}`)); }
        });
    });
}

/**
 * Transcribe a file of any size.
 * @param {string} inputPath audio or video file
 * @param {object} o
 * @param {string} o.model           UI model id (see MODEL_FILES)
 * @param {string} [o.language]      ISO code to force; default: detected per chunk
 * @param {(stage: string, percent: number, message: string) => void} [o.onProgress]
 * @returns {Promise<{success: boolean, text?: string, language?: string, segments?: Array, duration?: number, chunks?: number, error?: string}>}
 */
async function transcribe(inputPath, { model = 'large-v3-turbo', language = null, onProgress = () => {} } = {}) {
    const st = status(model);
    if (!st.available) return { success: false, error: st.error };
    const compression = new AudioCompressionService();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'whispercpp-'));
    const wavPath = path.join(tmpDir, 'audio.wav');
    try {
        onProgress('analyzing', 3, 'Analyse du fichier…');
        const probed = await compression.probe(inputPath);
        const fmtMin = s => s >= 3600 ? `${Math.floor(s / 3600)} h ${String(Math.round((s % 3600) / 60)).padStart(2, '0')}` : `${Math.max(1, Math.round(s / 60))} min`;

        await extractWav(inputPath, wavPath, probed.duration, f => onProgress('analyzing', 3 + Math.round(f * 7), `Extraction de la piste audio… ${Math.round(f * 100)} %`));
        const duration = (fs.statSync(wavPath).size - 44) / 32000; // 16 kHz mono 16-bit → exact, even when the container lies
        if (!(duration > 0.2)) return { success: false, error: 'Aucune piste audio exploitable dans ce fichier.' };

        onProgress('analyzing', 11, 'Découpage aux silences…', { audioSec: duration });
        const bounds = await planChunks(wavPath, duration, compression);
        const total = bounds.length - 1;

        const segments = []; const langTime = {}; const t0 = Date.now();
        for (let i = 0; i < total; i++) {
            const startSec = bounds[i], durSec = bounds[i + 1] - bounds[i];
            const done = bounds[i] / duration;
            const elapsed = (Date.now() - t0) / 1000;
            const eta = i > 0 ? ` — reste environ ${fmtMin(elapsed / done * (1 - done))}` : '';
            onProgress('transcribing', 12 + Math.round(done * 86), `Transcription ${fmtMin(bounds[i])} / ${fmtMin(duration)} (morceau ${i + 1}/${total})${eta}`,
                { audioSec: duration, doneSec: bounds[i], chunk: i + 1, chunks: total });
            const job = { bin: st.bin, model: st.modelPath, wavPath, startSec, durSec, language, outBase: path.join(tmpDir, `c${i}`) };
            let r;
            try { r = await runChunk(job); }
            catch (e) {
                // one retry without previous-text conditioning nor temperature fallback (the usual cure for a decoding loop)
                console.warn(`whisper.cpp: morceau ${i + 1}/${total} en échec (${e.message}) — nouvelle tentative`);
                r = await runChunk({ ...job, extraArgs: ['-mc', '0', '-nf'] });
            }
            segments.push(...r.segments);
            langTime[r.language] = (langTime[r.language] || 0) + durSec;
        }

        const ranked = Object.entries(langTime).sort((a, b) => b[1] - a[1]);
        const languages = ranked.filter(([, t], k) => k === 0 || t / duration >= 0.15).map(([l]) => l);
        const text = segments.map(s => s.text).join(' ').replace(/\s+/g, ' ').trim();
        const speed = duration / Math.max(1, (Date.now() - t0) / 1000);
        return { success: true, text, language: languages.join(',') || 'auto', segments, duration, chunks: total, realtimeFactor: +speed.toFixed(1) };
    } catch (error) {
        return { success: false, error: error.message };
    } finally {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
    }
}

module.exports = { transcribe, status, handles, modelPath, modelDir, binPath, planChunks, isCreditHallucination, MODEL_FILES, MODEL_URLS };
