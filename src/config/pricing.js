/**
 * Prix des services payants, relevés à une date précise. Toute estimation affichée dans l'interface vient d'ici.
 * Mettre à jour la date et la source à chaque relevé. Un modèle absent de la table = « payant, montant non estimé ».
 *
 * Sources :
 *  - OpenAI : https://developers.openai.com/api/docs/pricing (relevé le 2026-12-06)
 *  - Anthropic : tarifs publics des modèles Claude (relevé le 2026-12-06)
 */
const PRICING_DATE = '2026-12-06';

/** Transcription d'audio, en dollars par minute d'audio. */
const TRANSCRIPTION_PER_MIN = {
    'gpt-transcribe': 0.0045,
    'gpt-4o-transcribe': 0.006,
    'gpt-4o-mini-transcribe': 0.003,
    'gpt-4o-transcribe-diarize': 0.006,
    'whisper-1': 0.006,
};

/** Modèles de texte, en dollars par million de jetons (entrée, sortie). */
const TEXT_PER_MTOK = {
    'gpt-4o': { in: 2.5, out: 10 },
    'gpt-4o-mini': { in: 0.15, out: 0.6 },
    'claude-opus-4-8': { in: 5, out: 25 },
};

/** Modèle de texte utilisé par chaque fournisseur pour Corriger et Rédiger (voir openaiService / anthropicService). */
const TEXT_MODEL_FOR = { openai: 'gpt-4o', anthropic: process.env.ANTHROPIC_MODEL || 'claude-opus-4-8' };
/** Modèle utilisé pour l'analyse des voix (toujours OpenAI). */
const DIARIZATION_MODEL = 'gpt-4o-transcribe-diarize';
/** Au-delà de ce montant, une confirmation est demandée avant de lancer (décision du 2026-12-06). */
const CONFIRM_ABOVE = 1;

// Ordres de grandeur pour passer du texte aux jetons (français ≈ 4 caractères par jeton).
const CHARS_PER_TOKEN = 4;
const REPORT_OUTPUT_TOKENS = 2500;
const NAMING_TOKENS = { in: 6000, out: 1500 };

const round = v => Math.round(v * 100) / 100;

/** @returns {number|null} dollars, ou null si le modèle n'est pas dans la table */
function transcriptionCost(minutes, model) {
    const rate = TRANSCRIPTION_PER_MIN[model];
    if (rate === undefined || !(minutes > 0)) return null;
    return round(minutes * rate);
}

function textCost(model, inTokens, outTokens) {
    const p = TEXT_PER_MTOK[model];
    if (!p) return null;
    return round((inTokens * p.in + outTokens * p.out) / 1e6);
}

/** Corriger : le texte entier repasse en entrée et en sortie. */
function correctionCost(chars, provider) {
    if (!(chars > 0)) return null;
    const t = chars / CHARS_PER_TOKEN;
    return textCost(TEXT_MODEL_FOR[provider], t * 1.05, t * 1.05);
}

/** Rédiger le compte rendu : le texte entier en entrée, un document de quelques pages en sortie. */
function reportCost(chars, provider) {
    if (!(chars > 0)) return null;
    return textCost(TEXT_MODEL_FOR[provider], chars / CHARS_PER_TOKEN + 800, REPORT_OUTPUT_TOKENS);
}

/** Identifier les locuteurs : l'audio chez OpenAI, puis une proposition de noms par l'IA de texte. */
function diarizationCost(minutes, provider) {
    const audio = transcriptionCost(minutes, DIARIZATION_MODEL);
    if (audio === null) return null;
    const naming = textCost(TEXT_MODEL_FOR[provider], NAMING_TOKENS.in, NAMING_TOKENS.out) || 0;
    return round(audio + naming);
}

/** « ≈ 0,34 $ », « moins de 0,01 $ », ou null. */
function formatCost(v) {
    if (v === null || v === undefined) return null;
    if (v < 0.01) return 'moins de 0,01 $';
    return `≈ ${v.toFixed(2).replace('.', ',')} $`;
}

/** Ce que le navigateur a besoin de connaître pour chiffrer un envoi. */
function publicTable(apiModel) {
    return {
        date: PRICING_DATE,
        transcriptionPerMin: TRANSCRIPTION_PER_MIN[apiModel] ?? null,
        apiModel,
        confirmAbove: CONFIRM_ABOVE,
    };
}

module.exports = {
    PRICING_DATE, TRANSCRIPTION_PER_MIN, TEXT_PER_MTOK, TEXT_MODEL_FOR, DIARIZATION_MODEL, CONFIRM_ABOVE,
    transcriptionCost, textCost, correctionCost, reportCost, diarizationCost, formatCost, publicTable,
};
