/**
 * Actions IA sur le texte d'une transcription (payantes) et règles d'affichage des contenus.
 *  - Corriger : par parties, pour ne jamais enregistrer un texte coupé comme complet.
 *  - Rédiger le compte rendu : un seul document qui remplace Organisé et Synthèse.
 *  - reportView / versionsOf : comment afficher ce qui existe déjà en base, sans rien y réécrire.
 */
const { CORRECTION_SYSTEM, buildCorrectionPrompt } = require('../config/correctionPrompt');
const { REPORT_SYSTEM, buildReportPrompt } = require('../config/reportPrompt');

const PART_CHARS = 9000;          // ≈ 2 300 jetons : la sortie corrigée tient largement dans le plafond de sortie
const MIN_RATIO = 0.5;            // une partie corrigée plus courte que la moitié de l'original est suspecte (coupée)
const FAKE_ORGANIZED = /Organisation automatique non disponible/i;
const LONG_SUMMARY_CHARS = 500;   // les anciennes synthèses ont parfois été rangées dans « summary »

/**
 * Découpe aux fins de phrase (ou de ligne) en parties d'au plus maxChars caractères. Aucun caractère n'est perdu :
 * les parties recollées redonnent le texte (aux blancs de coupe près).
 */
function splitIntoParts(text, maxChars = PART_CHARS) {
    const src = String(text || '').trim();
    if (!src) return [];
    if (src.length <= maxChars) return [src];
    const sentences = src.match(/[^.!?…\n]*(?:[.!?…]+["»”)]*|\n+|$)\s*/g).filter(Boolean);
    const parts = []; let cur = '';
    for (const s of sentences) {
        if (cur && (cur.length + s.length) > maxChars) { parts.push(cur.trim()); cur = ''; }
        if (s.length > maxChars) { // phrase interminable : coupe au dernier espace avant la limite
            let rest = s;
            while (rest.length > maxChars) {
                let cut = rest.lastIndexOf(' ', maxChars);
                if (cut < maxChars / 2) cut = maxChars;
                parts.push(rest.slice(0, cut).trim());
                rest = rest.slice(cut);
            }
            cur = rest;
            continue;
        }
        cur += s;
    }
    if (cur.trim()) parts.push(cur.trim());
    return parts.filter(Boolean);
}

/**
 * @param {{completeText: Function}} service  openaiService ou anthropicService
 * @returns {Promise<{success: boolean, text?: string, complete?: boolean, partsDone?: number, parts?: number, error?: string}>}
 */
async function correctLong(service, text, { onProgress = () => {}, maxChars = PART_CHARS } = {}) {
    const parts = splitIntoParts(text, maxChars);
    if (!parts.length) return { success: false, error: 'Aucun texte à corriger' };
    const out = []; let lastError = null;
    for (let i = 0; i < parts.length; i++) {
        onProgress(i, parts.length);
        let ok = null;
        for (let attempt = 1; attempt <= 2 && !ok; attempt++) {
            const r = await service.completeText(CORRECTION_SYSTEM, buildCorrectionPrompt(parts[i]), { maxTokens: 8000 });
            if (r.success && !r.truncated && r.text.length >= parts[i].length * MIN_RATIO) ok = r.text;
            else lastError = r.error || (r.truncated ? 'réponse coupée' : 'partie corrigée trop courte');
        }
        if (!ok) break;
        out.push(ok);
    }
    onProgress(out.length, parts.length);
    if (!out.length) return { success: false, error: lastError || 'La correction a échoué' };
    const corrected = out.join('\n\n');
    if (out.length === parts.length) return { success: true, text: corrected, complete: true, partsDone: out.length, parts: parts.length };
    // Incomplète : la suite NON corrigée est gardée à la fin, pour ne jamais enregistrer un texte amputé.
    // correctedChars marque où elle commence (affichage, copie et export la signalent).
    return {
        success: true, text: `${corrected}\n\n${parts.slice(out.length).join(' ')}`, complete: false,
        correctedChars: corrected.length, partsDone: out.length, parts: parts.length, error: lastError,
    };
}

/** @returns {Promise<{success: boolean, markdown?: string, error?: string}>} */
async function writeReport(service, text, language) {
    if (!String(text || '').trim()) return { success: false, error: 'Aucun texte à résumer' };
    const r = await service.completeText(REPORT_SYSTEM, buildReportPrompt(text, language), { maxTokens: 12000 });
    if (!r.success) return { success: false, error: r.error };
    if (r.truncated) return { success: false, error: 'Le compte rendu a été coupé avant la fin : rien n’a été enregistré.' };
    return { success: true, markdown: r.text };
}

const parseJson = s => { try { return s ? JSON.parse(s) : null; } catch (_) { return null; } };

/**
 * Ce que la vue « Compte rendu » affiche pour une transcription, anciens contenus compris (aucune écriture en base).
 * @returns {null | {markdown: string, kind: 'report'|'organized'|'synthesis', meta: object|null, older: string|null}}
 */
function reportView(t) {
    if (!t) return null;
    const organized = t.organized_content && !FAKE_ORGANIZED.test(t.organized_content) ? t.organized_content : null;
    const oldSynthesis = t.synthesis || (t.summary && t.summary.length > LONG_SUMMARY_CHARS ? t.summary : null);
    if (t.report) return { markdown: t.report, kind: 'report', meta: parseJson(t.report_meta), older: null };
    if (organized) return { markdown: organized, kind: 'organized', meta: null, older: oldSynthesis };
    if (oldSynthesis) return { markdown: oldSynthesis, kind: 'synthesis', meta: null, older: null };
    return null;
}

const LEGACY_MIN_RATIO = 0.7;   // ancienne corrigée sans état, plus courte que 70 % du texte : coupée

/**
 * État de la version corrigée : complète ou non, et où commence la suite non corrigée.
 * Les anciennes versions (sans état enregistré) nettement plus courtes que le texte sont considérées coupées.
 * @returns {null | {complete: boolean, legacy: boolean, correctedChars: number|null, partsDone?: number, parts?: number, percent: number|null, provider?: string}}
 */
function correctedStatus(t) {
    if (!t || !t.corrected_transcription) return null;
    const meta = parseJson(t.corrected_meta);
    const original = (t.transcription || t.raw_transcription || '').length;
    if (meta) {
        const cc = meta.complete === false && meta.correctedChars > 0 && meta.correctedChars < t.corrected_transcription.length ? meta.correctedChars : null;
        return { complete: meta.complete !== false, legacy: false, correctedChars: cc, partsDone: meta.partsDone, parts: meta.parts, percent: null, provider: meta.provider };
    }
    const ratio = original ? t.corrected_transcription.length / original : 1;
    return { complete: ratio >= LEGACY_MIN_RATIO, legacy: true, correctedChars: null, percent: Math.round(ratio * 100), provider: null };
}

/** Versions du texte qui existent vraiment, dans l'ordre du sélecteur. */
function versionsOf(t) {
    const v = [];
    if (t.transcription || t.raw_transcription) v.push('transcription');
    if (t.corrected_transcription) v.push('corrigee');
    const d = parseJson(t.diarization);
    if (d && Array.isArray(d.turns) && d.turns.length) v.push('locuteur');
    return v;
}

module.exports = { splitIntoParts, correctLong, writeReport, reportView, versionsOf, correctedStatus, PART_CHARS };
