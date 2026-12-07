const express = require('express');
const database = require('../models/database');
const transcriptionService = require('../services/transcriptionService');

const router = express.Router();

// Get transcription status
router.get('/status/:id', async (req, res) => {
    try {
        const transcription = await database.getTranscriptionById(req.params.id);

        if (!transcription) {
            return res.status(404).json({
                success: false,
                error: 'Transcription not found'
            });
        }

        res.json({
            success: true,
            transcription,
            progress: transcriptionService.getTranscriptionProgress(req.params.id)
        });

    } catch (error) {
        console.error('Transcription status error:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to get transcription status'
        });
    }
});

// Get transcription details
router.get('/:id', async (req, res) => {
    try {
        const transcription = await database.getTranscriptionById(req.params.id);

        if (!transcription) {
            return res.status(404).json({
                success: false,
                error: 'Transcription not found'
            });
        }

        res.json({
            success: true,
            transcription
        });

    } catch (error) {
        console.error('Get transcription error:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to get transcription'
        });
    }
});

// ---------------------------------------------------------------------------------------------------------------
// Refonte B (2026-12-06). Règles communes aux actions payantes (Corriger, Rédiger le compte rendu, Identifier
// les locuteurs) :
//  - le prix estimé est renvoyé ; au-delà de CONFIRM_ABOVE, il faut { confirmedCost } ≥ ce prix (fenêtre montrée) ;
//  - remplacer un contenu déjà produit (donc déjà payé) exige { replace: true } ;
//  - une même action ne tourne pas deux fois en même temps sur une transcription ;
//  - aucune action ne change l'état de la transcription : le texte reste lisible quoi qu'il arrive.
// ---------------------------------------------------------------------------------------------------------------
const pricing = require('../config/pricing');
const aiActions = require('../services/aiActions');
const { correctLong, writeReport, reportView, correctedStatus } = require('../services/textActions');
const fs = require('fs');

async function loadCompleted(req, res) {
    let t;
    try { t = await database.getTranscriptionById(req.params.id); }
    catch (error) { console.error('Lecture impossible :', error); res.status(500).json({ success: false, error: 'Lecture de la transcription impossible' }); return null; }
    if (!t) { res.status(404).json({ success: false, error: 'Transcription introuvable' }); return null; }
    if (t.status !== 'completed') { res.status(400).json({ success: false, error: 'La transcription doit être terminée.' }); return null; }
    return t;
}

/** null = on peut lancer ; sinon la réponse 409 a été envoyée. */
function guard(req, res, { cost, alreadyDone, id, kind }) {
    const body = req.body || {};
    if (aiActions.isRunning(id, kind)) { res.status(409).json({ success: false, error: 'Cette action est déjà en cours.' }); return false; }
    if (alreadyDone && !body.replace) { res.status(409).json({ success: false, needReplace: true, cost, error: 'Un contenu existe déjà : confirmez son remplacement.' }); return false; }
    // confirmedCost = le prix montré à la personne dans la fenêtre de confirmation ; il doit couvrir le prix calculé
    // maintenant (l'IA réglée a pu changer entre-temps)
    const confirmed = typeof body.confirmedCost === 'number' && cost !== null && cost <= body.confirmedCost + 0.01;
    if (cost !== null && cost > pricing.CONFIRM_ABOVE && !confirmed) { res.status(409).json({ success: false, needConfirm: true, cost, error: `Action à ${pricing.formatCost(cost)} : confirmation demandée.` }); return false; }
    return true;
}

const nowSql = () => new Date().toISOString().slice(0, 19).replace('T', ' ');

// Réessayer : repart de zéro avec le moteur choisi (gratuit par défaut). Efface la version corrigée et le compte rendu
// (anciens organisé / synthèse compris), garde les locuteurs (décision du 2026-12-06).
const retrying = new Set();   // deux clics rapprochés ne lancent pas deux fois la même transcription
router.post('/retry/:id', async (req, res) => {
    const key = String(req.params.id);
    if (retrying.has(key)) return res.status(409).json({ success: false, error: 'Cette transcription est déjà relancée' });
    retrying.add(key);
    try {
        const transcription = await database.getTranscriptionById(req.params.id);
        if (!transcription) return res.status(404).json({ success: false, error: 'Transcription introuvable' });
        if (['transcribing', 'pending'].includes(transcription.status) && require('../services/jobRegistry').get(req.params.id)) {
            return res.status(409).json({ success: false, error: 'Cette transcription est déjà en cours ou en file d\'attente' });
        }
        if (!transcription.file_path || !fs.existsSync(transcription.file_path)) {
            return res.status(409).json({ success: false, error: 'La copie audio n’existe plus : déposez à nouveau le fichier d’origine.' });
        }
        const engine = req.body && req.body.engine === 'api' ? 'api' : 'local';
        await database.updateTranscription(req.params.id, {
            status: 'pending', error_message: null, transcription: null,
            corrected_transcription: null, corrected_meta: null, report: null, report_meta: null,
            organized_content: null, summary: null, key_points: null, action_items: null, synthesis: null,
        });
        await transcriptionService.enqueue(req.params.id, { engine });
        res.json({ success: true, engine, message: 'Transcription relancée' });
    } catch (error) {
        console.error('Retry transcription error:', error);
        res.status(500).json({ success: false, error: 'Impossible de relancer la transcription' });
    } finally {
        retrying.delete(key);
    }
});

// Rédiger le compte rendu (remplace Organiser et Synthèse).
router.post('/report/:id', async (req, res) => {
    const t = await loadCompleted(req, res); if (!t) return;
    const id = String(t.id);
    try {
        const textProvider = require('../services/textProvider');
        const { service, provider } = await textProvider.getService();
        const cs = correctedStatus(t);
        const useCorrected = !!(cs && cs.complete);
        const source = useCorrected ? t.corrected_transcription : (t.transcription || t.raw_transcription || '');
        const cost = pricing.reportCost(source.length, provider);
        if (!guard(req, res, { cost, alreadyDone: !!reportView(t), id, kind: 'report' })) return;
        aiActions.start(id, 'report', { provider, cost, file: t.original_filename });
        let result;
        try { result = await writeReport(service, source, t.language); } finally { aiActions.finish(id, 'report'); }
        if (!result.success) return res.status(502).json({ success: false, error: result.error });
        const reportMeta = { source: useCorrected ? 'corrigee' : 'transcription', provider, at: nowSql() };
        await database.updateTranscription(id, { report: result.markdown, report_meta: JSON.stringify(reportMeta) });
        res.json({ success: true, report: result.markdown, meta: reportMeta });
    } catch (error) {
        aiActions.finish(id, 'report');
        console.error('Report error:', error);
        res.status(500).json({ success: false, error: 'Impossible de rédiger le compte rendu' });
    }
});

// Corriger le texte : par parties, jamais un texte coupé enregistré comme complet.
router.post('/correct/:id', async (req, res) => {
    const t = await loadCompleted(req, res); if (!t) return;
    const id = String(t.id);
    try {
        const source = t.transcription || t.raw_transcription || '';
        if (!source.trim()) return res.status(400).json({ success: false, error: 'Aucun texte à corriger' });
        const textProvider = require('../services/textProvider');
        const { service, provider } = await textProvider.getService();
        const cost = pricing.correctionCost(source.length, provider);
        if (!guard(req, res, { cost, alreadyDone: !!t.corrected_transcription, id, kind: 'correct' })) return;
        aiActions.start(id, 'correct', { provider, cost, file: t.original_filename });
        let r;
        try { r = await correctLong(service, source, { onProgress: (d, n) => aiActions.progress(id, 'correct', d, n) }); }
        finally { aiActions.finish(id, 'correct'); }
        if (!r.success) return res.status(502).json({ success: false, error: r.error });
        const meta = { complete: r.complete, correctedChars: r.correctedChars || null, partsDone: r.partsDone, parts: r.parts, provider, at: nowSql() };
        await database.updateTranscription(id, { corrected_transcription: r.text, corrected_meta: JSON.stringify(meta) });
        res.json({ success: true, corrected: r.text, meta });
    } catch (error) {
        aiActions.finish(id, 'correct');
        console.error('Correction error:', error);
        res.status(500).json({ success: false, error: 'Impossible de corriger la transcription' });
    }
});

// Identifier les locuteurs : l'audio part chez OpenAI (payant même si la transcription s'est faite sur ce Mac).
router.post('/diarize/:id', async (req, res) => {
    const t = await loadCompleted(req, res); if (!t) return;
    const id = String(t.id);
    try {
        if (!t.file_path || !fs.existsSync(t.file_path)) {
            return res.status(409).json({ success: false, unavailable: true, error: 'La copie audio n’existe plus : les locuteurs ne peuvent pas être identifiés.' });
        }
        const textProvider = require('../services/textProvider');
        const { provider } = await textProvider.getService();
        const cost = t.duration ? pricing.diarizationCost(t.duration / 60, provider) : null;
        if (!guard(req, res, { cost, alreadyDone: !!t.diarization, id, kind: 'speakers' })) return;
        aiActions.start(id, 'speakers', { provider, cost, file: t.original_filename });
        const diarizationService = require('../services/diarizationService');
        const cs = correctedStatus(t);   // une corrigée incomplète ne sert pas de référence
        const referenceText = (cs && cs.complete ? t.corrected_transcription : null) || t.transcription || '';
        let result;
        try { result = await diarizationService.run(t.file_path, referenceText); } finally { aiActions.finish(id, 'speakers'); }
        if (!result.success) return res.status(502).json({ success: false, error: result.error });

        // Keep user-edited names if the user re-runs diarization
        try {
            const previous = t.diarization ? JSON.parse(t.diarization) : null;
            if (previous && previous.speakerNames) {
                for (const [label, name] of Object.entries(previous.speakerNames)) {
                    if (name && result.diarization.speakers.includes(label)) result.diarization.speakerNames[label] = name;
                }
            }
        } catch (_) { /* ignore malformed previous data */ }

        await database.updateTranscription(id, { diarization: JSON.stringify(result.diarization) });
        res.json({ success: true, diarization: result.diarization });
    } catch (error) {
        aiActions.finish(id, 'speakers');
        console.error('Diarization error:', error);
        res.status(500).json({ success: false, error: 'Impossible d’identifier les locuteurs' });
    }
});

// Rename speakers: { names: { A: "Christian", B: "Denise" } }
router.post('/diarize/:id/names', async (req, res) => {
    try {
        const transcription = await database.getTranscriptionById(req.params.id);
        if (!transcription || !transcription.diarization) {
            return res.status(404).json({ success: false, error: 'No diarization found for this transcription' });
        }

        const names = (req.body && req.body.names) || {};
        if (typeof names !== 'object' || Array.isArray(names)) {
            return res.status(400).json({ success: false, error: 'names must be an object' });
        }

        const diarization = JSON.parse(transcription.diarization);
        diarization.speakerNames = diarization.speakerNames || {};
        for (const label of diarization.speakers || []) {
            if (Object.prototype.hasOwnProperty.call(names, label)) {
                const value = names[label];
                diarization.speakerNames[label] = typeof value === 'string' && value.trim() ? value.trim().slice(0, 80) : null;
            }
        }

        await database.updateTranscription(req.params.id, { diarization: JSON.stringify(diarization) });
        res.json({ success: true, speakerNames: diarization.speakerNames });
    } catch (error) {
        console.error('Speaker rename error:', error);
        res.status(500).json({ success: false, error: 'Failed to save speaker names' });
    }
});

module.exports = router;
