/**
 * Pages du look Atelier : lignes de l'historique, compte rendu sans lien exécutable, et rendu de chaque gabarit
 * (fiche dans tous ses états, Transcrire, Historique, Réglages) avec des données d'exemple.
 */
const path = require('path');
const nunjucks = require('nunjucks');
const vmod = require('../../src/utils/viewModel');

const env = new nunjucks.Environment(new nunjucks.FileSystemLoader(path.join(__dirname, '../../templates')), { autoescape: true });
env.addFilter('duration', s => `${Math.round(s / 60)} min`);

const base = {
    id: 7, original_filename: 'Réunion <équipe>.m4a', created_at: '2026-12-06 09:12:00', duration: 3360, engine: 'local',
    model: 'large-v3-turbo', language: 'fr', file_size: 44 * 1024 * 1024, file_path: '/nope',
    transcription: 'Bonjour à tous. On commence. Premier point. Deuxième point. Fin.', raw_transcription: 'Bonjour à tous. On commence. On commence. Premier point. Deuxième point. Fin.',
};
const NOW = new Date(2026, 11, 6, 15, 0);

describe('historyRow / groupRows', () => {
    test('états et sous-titres', () => {
        expect(vmod.historyRow({ ...base, status: 'completed', has_corrected: 1, has_report: 1 }, NOW).sub).toBe('Corrigée · Compte rendu');
        expect(vmod.historyRow({ ...base, status: 'completed' }, NOW).sub).toBe('Texte seul');
        expect(vmod.historyRow({ ...base, status: 'interrupted' }, NOW).state).toBe('interrupted');
        expect(vmod.historyRow({ ...base, status: 'pending' }, NOW).state).toBe('wait');
        const err = vmod.historyRow({ ...base, status: 'error', error_message: 'x'.repeat(200) }, NOW);
        expect(err.state).toBe('error');
        expect(err.sub.length).toBeLessThan(110);
        expect(vmod.historyRow({ ...base, status: 'completed', engine: 'api' }, NOW)).toMatchObject({ paid: true, engine: 'OpenAI · payant' });
    });
    test('regroupe par période dans l’ordre reçu', () => {
        const g = vmod.groupRows([
            { ...base, id: 1, status: 'completed', created_at: '2026-12-06 08:00:00' },
            { ...base, id: 2, status: 'completed', created_at: '2026-12-05 08:00:00' },
            { ...base, id: 3, status: 'completed', created_at: '2026-11-02 08:00:00' },
        ], NOW);
        expect(g.map(x => x.label)).toEqual(['Aujourd’hui', 'Hier', 'Novembre 2026']);
    });
});

describe('markdownToSafeHtml', () => {
    test('neutralise le HTML et les liens exécutables', () => {
        const html = vmod.markdownToSafeHtml('## Titre\n\n<script>alert(1)</script>\n\n[x](javascript:alert(1))\n\n- [ ] Faire');
        expect(html).not.toMatch(/<script>/);
        expect(html).not.toMatch(/javascript:/);
        expect(html).toMatch(/<h2/);
        expect(html).toMatch(/type="checkbox"/);
    });
});

describe('gabarits', () => {
    const page = (t) => {
        const vm = vmod.transcriptionPage(t, { provider: 'anthropic', fileExists: t.file_path !== '/nope' });
        const row = vmod.historyRow(t, NOW);
        return env.render('view.njk', {
            t, vm, row, page: 'fiche', totalCount: 3, createdLabel: '6 décembre 2026', sizeLabel: '44 Mo', openaiKey: true,
            boot: { id: String(t.id), name: t.original_filename, state: row.state, versions: vm.versions, defaultVersion: vm.defaultVersion, has: {}, costs: vm.costs, fmt: vm.fmt, confirmAbove: 1, providerName: 'Claude', sizeLabel: '44 Mo' },
        });
    };

    test('fiche terminée avec corrigée incomplète, compte rendu et locuteurs', () => {
        const html = page({
            ...base, status: 'completed', file_path: __filename,
            corrected_transcription: 'Bonjour à tous, on commence. Premier point brut', corrected_meta: JSON.stringify({ complete: false, correctedChars: 28, partsDone: 1, parts: 3, provider: 'anthropic' }),
            report: '## En bref\n\nTout va bien.\n\n## Actions\n\n- [ ] Envoyer le devis',
            report_meta: JSON.stringify({ source: 'transcription', provider: 'anthropic', at: '2026-12-06 10:00:00' }),
            diarization: JSON.stringify({ speakers: ['A', 'B'], speakerNames: { A: 'Claire' }, turns: [{ speaker: 'A', start: 3, text: 'Bonjour' }, { speaker: 'B', start: 70, text: 'Salut' }] }),
        });
        expect(html).toContain('Corrigée incomplète');
        expect(html).toContain('1 parties sur 3');
        expect(html).toContain('Corrigée (incomplète)');
        expect(html).toContain('[Suite non corrigée : transcription d’origine]');
        expect(html).toContain('Premier point brut');
        expect(html).toContain('Par locuteur');
        expect(html).toContain('Claire');
        expect(html).toContain('Locuteur B');
        expect(html).toContain('En bref');
        expect(html).toContain('Répétitions retirées automatiquement');
        expect(html).toContain('Réunion &lt;équipe&gt;');          // le nom est échappé
        expect(html).not.toContain('Réunion <équipe>');
        expect(html).not.toMatch(/PDF|Tout exporter/);
    });

    test('une corrigée incomplète n’est jamais la version ouverte par défaut', () => {
        const t = { ...base, status: 'completed', corrected_transcription: 'court' };
        const vm = vmod.transcriptionPage(t, { provider: 'anthropic', fileExists: false });
        expect(vm.defaultVersion).toBe('transcription');
        expect(vm.correction).toMatchObject({ complete: false, legacy: true });
        expect(page(t)).toContain('Cette ancienne version corrigée s’arrête avant la fin');
    });

    test('fiche ancienne (organisé + synthèse), sans copie audio', () => {
        const html = page({ ...base, status: 'completed', organized_content: '# Organisé\n\nTexte', synthesis: 'Ancienne synthèse' });
        expect(html).toContain('ancienne version de l’app');
        expect(html).toContain('Voir aussi l’ancienne synthèse');
        expect(html).toContain('Indisponible : copie audio absente');
    });

    test('fiche interrompue, erreur, en cours', () => {
        const inter = page({ ...base, status: 'interrupted', file_path: __filename, error_message: 'Le serveur a redémarré.', report: 'x' });
        expect(inter).toContain('Transcription interrompue');
        expect(inter).toContain('Réessayer sur ce Mac · gratuit');
        expect(inter).toContain('Réessayer avec OpenAI');
        expect(inter).toContain('garde les locuteurs');
        const err = page({ ...base, status: 'error', error_message: 'Fichier illisible' });
        expect(err).toContain('La transcription n’a pas pu se faire');
        expect(err).toContain('La copie audio n’existe plus');
        expect(err).not.toContain('Réessayer sur ce Mac');
        expect(page({ ...base, status: 'transcribing' })).toContain('Transcription en cours');
    });

    test('Transcrire, Historique, Réglages', () => {
        const rows = [{ ...base, status: 'completed' }, { ...base, id: 8, status: 'error', error_message: 'boom', engine: 'api' }];
        const boot = { pricing: { transcriptionPerMin: 0.0045, confirmAbove: 1 }, maxBytes: 5 * 1024 ** 3, speed: {}, localReady: true, openaiKey: true };
        expect(env.render('index.njk', { page: 'transcrire', recent: rows.map(t => vmod.historyRow(t, NOW)), boot })).toContain('Glissez vos fichiers ici');
        const h = env.render('history.njk', { page: 'historique', groups: vmod.groupRows(rows, NOW), counts: { all: 2, run: 0, redo: 1, paid: 1 } });
        expect(h).toContain('À reprendre');
        expect(h).toContain('data-state="error"');
        expect(env.render('partials/history-groups.njk', { groups: [], q: 'zzz' })).toContain('Aucun résultat pour « zzz »');
        const r = env.render('reglages.njk', {
            page: 'reglages', settings: { model: 'large-v3-turbo', apiModel: 'gpt-transcribe' }, localModels: [{ id: 'large-v3-turbo', name: 'Large V3 Turbo', recommended: true }],
            localReady: false, localError: 'modèle absent', apiModels: [{ id: 'gpt-transcribe', name: 'GPT Transcribe', description: 'Recommandé', recommended: true, perHour: '≈ 0,27 $' }],
            provider: 'anthropic', keys: { openai: true, anthropic: false }, storage: { files: 2, label: '1,2 Go' }, pricingDate: '2026-12-06',
        });
        expect(r).toContain('≈ 0,27 $ l’heure');
        expect(r).toContain('clé Anthropic absente');
        expect(r).toContain('modèle absent');
    });

    test('Historique : cases à cocher, en cours non cochable, archivées rangées à part', () => {
        const rows = [
            { ...base, id: 1, status: 'completed' },
            { ...base, id: 2, status: 'transcribing' },
            { ...base, id: 3, status: 'completed', archived_at: '2026-12-06 10:00:00', created_at: '2026-11-02 08:00:00' },
        ];
        const r = vmod.historyRow(rows[2], NOW);
        expect(r).toMatchObject({ archived: true, busy: false, bytes: 0 });
        expect(vmod.historyRow(rows[1], NOW).busy).toBe(true);
        const h = env.render('history.njk', { page: 'historique', groups: vmod.groupRows(rows, NOW), counts: { all: 2, run: 1, redo: 0, paid: 0, arch: 1 } });
        expect(h).toContain('data-filter="arch"');
        expect((h.match(/class="cb"/g) || []).length).toBe(4);          // 3 lignes + « Tout sélectionner »
        expect(h).toMatch(/aria-label="Sélectionner Réunion &lt;équipe&gt;.m4a" disabled/);
        expect(h).toMatch(/class="hrow ck filtered-out" data-id="3"[^>]*data-archived="yes"/);   // cachée sans recherche
        expect(h).toMatch(/<section class="hgroup filtered-out">\s*<div class="grp">Novembre 2026/);
        expect(h).toContain('id="abar"');
        // pendant une recherche, l'archivée s'affiche, marquée
        const s = env.render('partials/history-groups.njk', { groups: vmod.groupRows([rows[2]], NOW), q: 'réunion' });
        expect(s).not.toContain('filtered-out');
        expect(s).toContain('Archivée');
        // Récentes : sans case
        const idx = env.render('index.njk', { page: 'transcrire', recent: [vmod.historyRow(rows[0], NOW)], boot: { pricing: { transcriptionPerMin: 0.0045, confirmAbove: 1 }, speed: {} } });
        expect(idx).not.toContain('class="cb"');
        expect(env.render('partials/history-rows.njk', { rows: [vmod.historyRow(rows[0], NOW)], plain: true })).not.toContain('class="cb"');
    });

    test('fiche archivée : bandeau et Désarchiver', () => {
        const html = page({ ...base, status: 'completed', archived_at: '2026-12-06 10:00:00' });
        expect(html).toMatch(/id="archBanner"[^>]*>/);
        expect(html).not.toMatch(/id="archBanner"[^>]*hidden/);
        expect(html).toContain('data-arch-label>Désarchiver');
        expect(page({ ...base, status: 'completed' })).toMatch(/id="archBanner"[^>]*hidden/);
    });
});
