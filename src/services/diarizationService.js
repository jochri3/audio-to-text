/**
 * DiarizationService — "who said what, and when".
 *
 * Pipeline:
 *   1. probe()                 duration + recording start time (creation_time)
 *   2. compressForSingleRequest()  whole file in ONE upload so speaker labels stay consistent
 *   3. openai.diarizeAudio()   gpt-4o-transcribe-diarize -> fragments {speaker, start, end, text}
 *   4. mergeTurns()            fragments -> readable turns (same speaker, small gap)
 *   5. suggestSpeakerNames()   LLM (OpenAI or Claude, per llm_provider) proposes names from context
 *
 * Speaker *separation* is done by voice (the model). Speaker *naming* is inferred
 * from explicit cues only and must be confirmed/edited by the user.
 */

const fs = require('fs');
const path = require('path');
const AudioCompressionService = require('./audioCompressionService');
const OpenAIService = require('./openaiService');
const textProvider = require('./textProvider');

const MERGE_GAP_SECONDS = 2.0;

// gpt-4o-transcribe-diarize rejects audio longer than 1400 s per request (measured: "longer than 1400 seconds").
const MAX_SINGLE_PASS_SEC = 1380;
const CHUNK_TARGET_SEC = 600;       // ~10-min chunks, cut at silences: ~3 min of server processing each,
                                    // safely under the ~5-min idle window after which long-waiting requests get reset
const MAX_KNOWN_SPEAKERS = 4;       // API limit for known_speaker_references
const REF_CLIP_SEC = 6;             // reference clips must be 2–10 s

// A diarizer "sliver": too short and too small to be a real utterance ("ils", "de", "Je parlais de").
// Real short interjections ("Non !", "Laissez-moi finir.") are kept as turns on purpose.
const SLIVER_MAX_SECONDS = 0.4;
const SLIVER_MAX_TOKENS = 2;
const SLIVER_NEIGHBOR_GAP = 1.0;
const BRIDGE_GAP_SECONDS = 1.5;

class DiarizationService {
    constructor() {
        this.compression = new AudioCompressionService();
        this.openai = null;
    }

    getOpenAI() {
        if (!this.openai) this.openai = new OpenAIService();
        return this.openai;
    }

    /** Merge consecutive fragments from the same speaker separated by a short gap. */
    mergeTurns(segments) {
        const turns = [];
        for (const seg of segments) {
            const text = String(seg.text || '').trim();
            if (!text) continue;
            const last = turns[turns.length - 1];
            if (last && last.speaker === seg.speaker && (seg.start - last.end) <= MERGE_GAP_SECONDS) {
                last.end = seg.end;
                last.text = `${last.text} ${text}`.replace(/\s+/g, ' ');
            } else {
                turns.push({ speaker: seg.speaker, start: seg.start, end: seg.end, text });
            }
        }
        return turns.map(t => ({
            speaker: t.speaker,
            start: Math.round(t.start * 10) / 10,
            end: Math.round(t.end * 10) / 10,
            text: t.text
        }));
    }

    isSliver(t) {
        const tokens = String(t.text || '').trim().split(/\s+/).filter(Boolean);
        return (t.end - t.start) <= SLIVER_MAX_SECONDS && tokens.length <= SLIVER_MAX_TOKENS && !/[.!?…]$/.test(t.text.trim());
    }

    /**
     * Post-merge consolidation of crossfire fragmentation.
     *  1. Each sliver is absorbed into the NEAREST turn of the same speaker within
     *     SLIVER_NEIGHBOR_GAP, looking across other speakers' turns (crossfire interleaves
     *     them). A sliver with no such neighbour is kept — it is a genuine short blip.
     *  2. Once slivers are gone, same-speaker turns that became adjacent are re-merged
     *     (a sentence the diarizer chopped around someone else's sliver).
     * @returns {{turns: Array, absorbed: number, bridged: number}}
     */
    consolidateTurns(turns) {
        const list = turns.map(t => ({ ...t }));
        let absorbed = 0;

        for (let k = 0; k < list.length; k++) {
            const t = list[k];
            if (t.__drop || !this.isSliver(t)) continue;
            let prev = null, next = null;
            for (let j = k - 1; j >= 0; j--) { if (list[j].__drop) continue; if (list[j].speaker === t.speaker) { prev = list[j]; break; } if (t.start - list[j].end > SLIVER_NEIGHBOR_GAP) break; }
            for (let j = k + 1; j < list.length; j++) { if (list[j].__drop) continue; if (list[j].speaker === t.speaker) { next = list[j]; break; } if (list[j].start - t.end > SLIVER_NEIGHBOR_GAP) break; }
            const dPrev = prev ? t.start - prev.end : Infinity;
            const dNext = next ? next.start - t.end : Infinity;
            if (prev && dPrev <= SLIVER_NEIGHBOR_GAP && dPrev <= dNext) {
                prev.end = Math.max(prev.end, t.end); prev.text = `${prev.text} ${t.text}`.replace(/\s+/g, ' ').trim(); t.__drop = true; absorbed++;
            } else if (next && dNext <= SLIVER_NEIGHBOR_GAP) {
                next.start = Math.min(next.start, t.start); next.text = `${t.text} ${next.text}`.replace(/\s+/g, ' ').trim(); t.__drop = true; absorbed++;
            }
        }
        const kept = list.filter(t => !t.__drop).map(({ __drop, ...t }) => t).sort((a, b) => a.start - b.start);
        const remerged = this.mergeTurns(kept);           // same-speaker neighbours re-joined
        const bridged = kept.length - remerged.length;
        return { turns: remerged, absorbed, bridged };
    }

    /**
     * @param {string} audioFilePath
     * @param {string} [referenceText] - higher-quality transcript of the same audio (helps name inference)
     * @param {object} [opts]
     * @param {boolean} [opts.skipNames] - skip LLM name inference (caller will do it later)
     * @param {string}  [opts.tmpDir]    - where temp audio goes (default: next to the source)
     * @returns {Promise<{success: boolean, diarization?: object, error?: string}>}
     */
    async run(audioFilePath, referenceText = '', opts = {}) {
        if (!fs.existsSync(audioFilePath)) {
            return { success: false, error: 'Fichier audio introuvable' };
        }
        const { creationTime, duration } = await this.compression.probe(audioFilePath);
        const tmpDir = opts.tmpDir || path.dirname(audioFilePath);

        let segments, chunks = null;
        if (!duration || duration <= MAX_SINGLE_PASS_SEC) {
            // ---- single pass: consistent labels by construction ----
            const prep = await this.compression.compressForSingleRequest(audioFilePath, undefined, tmpDir);
            if (!prep.success) return { success: false, error: prep.error };
            try {
                const diar = await this.getOpenAI().diarizeAudio(prep.outputPath);
                if (!diar.success) return { success: false, error: diar.error };
                segments = diar.segments;
            } finally {
                await this.compression.cleanup(prep.outputPath).catch(() => {});
            }
        } else {
            // ---- long file: chunks ≤ 23 min, labels kept consistent by VOICE references ----
            const r = await this.diarizeInChunks(audioFilePath, duration, tmpDir);
            if (!r.success) return { success: false, error: r.error };
            segments = r.segments; chunks = r.meta;
        }

        const merged = this.mergeTurns(segments);
        const { turns, absorbed, bridged } = this.consolidateTurns(merged);
        const speakers = [...new Set(turns.map(t => t.speaker))];

        // Name inference via the user's selected LLM provider (best effort)
        let suggestions = {};
        let namingProvider = null;
        if (turns.length > 0 && !opts.skipNames) {
            try {
                const { service, provider } = await textProvider.getService();
                namingProvider = provider;
                const res = await service.suggestSpeakerNames(turns, referenceText);
                if (res.success) suggestions = res.suggestions || {};
            } catch (error) {
                console.warn('Speaker-name inference skipped:', error.message);
            }
        }
        const speakerNames = {};
        for (const label of speakers) {
            const sug = suggestions[label];
            speakerNames[label] = sug && typeof sug.name === 'string' && sug.name.trim() ? sug.name.trim() : null;
        }

        return {
            success: true,
            diarization: {
                model: 'gpt-4o-transcribe-diarize',
                namingProvider,
                recordedAt: creationTime,
                duration,
                split: !!chunks,
                chunks,                               // { count, boundaries, knownSpeakers } when split
                speakers,
                speakerNames,
                suggestions,
                turns,
                fragments: { rawSegments: segments.length, merged: merged.length, absorbed, bridged },
                createdAt: new Date().toISOString()
            }
        };
    }

    /**
     * Diarize a long recording in sequential chunks (each ≤ MAX_SINGLE_PASS_SEC, cut at silences).
     * After each chunk, a short clip of every new voice is extracted and passed to the next chunks as
     * `known_speaker_references`, so the SAME label follows the SAME voice across the whole file.
     */
    async diarizeInChunks(audioFilePath, duration, tmpDir) {
        const n = Math.ceil(duration / CHUNK_TARGET_SEC);
        const bounds = [0];
        for (let k = 1; k < n; k++) bounds.push(await this.compression.findSilenceNear(audioFilePath, (duration * k) / n, 90));
        bounds.push(duration);
        for (let k = 0; k < n; k++) if (bounds[k + 1] - bounds[k] > MAX_SINGLE_PASS_SEC) { // silence shift too far → plain equal cut
            for (let j = 1; j < n; j++) bounds[j] = (duration * j) / n;
            break;
        }
        const base = path.basename(audioFilePath, path.extname(audioFilePath));
        const used = new Set();
        const known = [];           // [{ name: 'spk_A', label: 'A', dataUrl }]
        const all = [];
        const freeLabel = preferred => {
            if (/^[A-Z]$/.test(preferred) && !used.has(preferred)) return preferred;
            for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') if (!used.has(c)) return c;
            return `X${used.size}`;
        };
        console.log(`Diarization in ${n} chunks (${Math.round(duration)} s): ${bounds.map(b => Math.round(b)).join(' | ')}`);
        for (let k = 0; k < n; k++) {
            const start = bounds[k], len = bounds[k + 1] - start;
            const chunkPath = path.join(tmpDir, `${base}_diarize_c${k + 1}.mp3`);
            try {
                await this.compression.encodeSlice(audioFilePath, start, len, chunkPath, 48); // 48k mono 16 kHz: lighter upload, diarization quality unchanged
                const diar = await this.getOpenAI().diarizeAudio(chunkPath, { knownSpeakers: known });
                if (!diar.success) return { success: false, error: `chunk ${k + 1}/${n}: ${diar.error}` };
                const fresh = {};
                const segs = diar.segments.map(s => {
                    const raw = String(s.speaker);
                    let label;
                    if (raw.startsWith('spk_')) label = raw.slice(4);                       // matched a known voice
                    else { if (!fresh[raw]) fresh[raw] = freeLabel(raw); label = fresh[raw]; }   // new voice in this chunk
                    used.add(label);
                    return { speaker: label, start: s.start + start, end: s.end + start, text: s.text };
                });
                all.push(...segs);
                // enrol new voices (most talk time first) while reference slots remain
                const talk = {};
                for (const s of segs) talk[s.speaker] = (talk[s.speaker] || 0) + (s.end - s.start);
                for (const label of Object.keys(talk).sort((a, b) => talk[b] - talk[a])) {
                    if (known.length >= MAX_KNOWN_SPEAKERS || known.some(x => x.label === label)) continue;
                    const best = segs.filter(s => s.speaker === label && (s.end - s.start) >= 3).sort((a, b) => (b.end - b.start) - (a.end - a.start))[0];
                    if (!best) continue;
                    const clipLen = Math.min(REF_CLIP_SEC, (best.end - best.start) - 0.4);
                    const clipStart = best.start + ((best.end - best.start) - clipLen) / 2;
                    try {
                        const dataUrl = await this.compression.wavDataUrl(chunkPath, clipStart - start, clipLen);
                        known.push({ name: `spk_${label}`, label, dataUrl });
                    } catch (e) { console.warn(`  reference clip for ${label} failed: ${e.message}`); }
                }
                console.log(`  chunk ${k + 1}/${n} done: ${segs.length} segments, labels ${[...new Set(segs.map(s => s.speaker))].join(',')}, references ${known.map(x => x.label).join(',') || '—'}`);
            } finally {
                await this.compression.cleanup(chunkPath).catch(() => {});
            }
        }
        return { success: true, segments: all, meta: { count: n, boundaries: bounds.map(b => +b.toFixed(1)), knownSpeakers: known.map(x => x.label) } };
    }


}

module.exports = new DiarizationService();
