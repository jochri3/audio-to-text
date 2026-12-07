// Fiche d'une transcription (look Atelier) : Texte / Compte rendu, versions, Copier, Exporter, actions IA payantes
// avec leur prix (confirmation au-delà du seuil), locuteurs, Réessayer, Supprimer.
(function () {
    const B = JSON.parse(document.getElementById('boot').textContent);
    const $ = s => document.querySelector(s);
    const $$ = s => [...document.querySelectorAll(s)];
    const params = new URLSearchParams(location.search);
    const LABEL = { correct: 'la correction', report: 'le compte rendu', speakers: 'l’identification des locuteurs' };
    const URL_OF = { correct: 'correct', report: 'report', speakers: 'diarize' };

    // ---------- en cours / erreur : suivre le travail puis afficher le texte ----------
    if (B.state === 'run' || B.state === 'wait') {
        let seen = false, missing = 0;
        AT.onJobs(d => {
            const j = d.jobs.find(x => x.id === B.id);
            if (!j) {
                if (seen) { location.reload(); return; }   // travail fini et sorti du suivi : afficher le résultat
                // jamais vu dans le suivi : le dire, sans recharger en boucle
                if (++missing === 3) {
                    $('#liveBar').hidden = true;
                    $('#liveMsg').textContent = 'Le serveur ne suit plus ce travail. Rechargez la page dans un moment ; s’il reste bloqué, supprimez-le et déposez le fichier à nouveau.';
                }
                return;
            }
            seen = true;
            if (j.status === 'done' || j.status === 'error') { location.reload(); return; }
            const bar = $('#liveBar');
            if (j.status === 'running' && j.percent > 0) { bar.classList.remove('ind'); bar.firstElementChild.style.width = `${j.percent}%`; }
            $('#liveMsg').textContent = j.status === 'queued' ? `En attente · position ${j.position}` : `${j.percent ? `${j.percent} % · ` : ''}${j.message || 'Transcription…'}`;
            $('#liveEta').textContent = j.etaSec ? `reste ≈ ${AT.duration(j.etaSec)}` : '';
        });
    }

    // ---------- onglets et versions ----------
    let tab = params.get('tab') === 'cr' ? 'cr' : 'texte';
    let ver = B.versions.includes(params.get('v')) ? params.get('v') : B.defaultVersion;
    function paint() {
        $$('[data-tab]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
        const pt = $('#panel-texte'), pc = $('#panel-cr');
        if (pt) pt.hidden = tab !== 'texte';
        if (pc) pc.hidden = tab !== 'cr';
        const slot = $('#verSlot'); if (slot) slot.style.visibility = tab === 'texte' ? 'visible' : 'hidden';
        $$('[data-version]').forEach(el => { el.hidden = el.dataset.version !== ver; });
        $$('[data-ver]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.ver === ver)));
        const u = new URL(location.href);
        u.searchParams.set('tab', tab); u.searchParams.set('v', ver);
        history.replaceState(null, '', u);
    }
    if ($('#panel-texte')) paint();

    // ---------- copier / exporter ----------
    function currentText() {
        if (tab === 'cr') { const el = $('#crDoc [data-copy]'); return el ? el.innerText.trim() : ''; }
        if (ver === 'locuteur') {
            return $$('[data-copy-turns] .turn').map(t => `[${t.querySelector('time').textContent}] ${t.querySelector('b').textContent} : ${t.querySelector('b + div').textContent}`).join('\n\n');
        }
        const box = $(`[data-version="${ver}"] [data-copy]`);
        return box ? [...box.querySelectorAll('p')].map(p => p.textContent).join('\n\n') : '';
    }
    async function copy() {
        const text = currentText();
        if (!text) { AT.toast('Rien à copier.', { bad: true }); return; }
        try { await navigator.clipboard.writeText(text); AT.toast(tab === 'cr' ? 'Compte rendu copié' : 'Texte copié'); }
        catch (_) { AT.toast('Copie refusée par le navigateur.', { bad: true }); }
    }
    const menu = $('#exportMenu');
    function openMenu() {
        const base = `/api/export/${encodeURIComponent(B.id)}`;
        const v = encodeURIComponent(ver);
        const items = [
            [`${base}/txt?content=text&version=${v}`, 'Texte affiché · .txt', 'la version choisie, telle qu’affichée'],
            [`${base}/md?content=text&version=${v}`, 'Texte affiché · Markdown (.md)', ''],
        ];
        if (B.has.report) items.push(
            [`${base}/md?content=report`, 'Compte rendu · Markdown (.md)', ''],
            [`${base}/md?content=both&version=${v}`, 'Texte et compte rendu · .md', 'les deux dans un seul fichier'],
        );
        menu.innerHTML = items.map(([href, label, small]) => `<a href="${href}" download>${AT.esc(label)}${small ? `<small>${AT.esc(small)}</small>` : ''}</a>`).join('');
        menu.hidden = false;
        $('[data-act="export"]').setAttribute('aria-expanded', 'true');
        menu.querySelector('a').focus();
    }
    function closeMenu() { if (menu && !menu.hidden) { menu.hidden = true; $('[data-act="export"]').setAttribute('aria-expanded', 'false'); } }
    document.addEventListener('click', e => { if (menu && !e.target.closest('.menu-wrap')) closeMenu(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closeMenu(); });

    // ---------- actions IA ----------
    const running = new Set();
    const pending = new Set();   // lancées depuis cette page, réponse attendue
    function paintBusy() {
        ['correct', 'report', 'speakers'].forEach(kind => {
            const busy = running.has(kind);
            const row = $(`[data-ai="${kind}"]`);
            if (row) { row.querySelectorAll('[data-idle]').forEach(el => { el.hidden = busy; }); row.querySelectorAll('[data-busy]').forEach(el => { el.hidden = !busy; }); }
            $$(`[data-run="${kind}"]`).forEach(b => { b.disabled = busy; });
        });
        const cb = $('#crBusy');
        if (cb) { cb.hidden = !running.has('report'); [$('#crDoc'), $('#crEmpty')].forEach(el => { if (el) el.hidden = running.has('report'); }); }
    }
    let reloading = false;
    const reloadTo = (t, v) => {
        if (reloading) return; reloading = true;
        const u = new URL(location.href);
        if (t) u.searchParams.set('tab', t);
        if (v) u.searchParams.set('v', v);
        location.href = u.toString();
    };
    AT.onJobs(d => {
        const mine = new Set(d.ai.filter(a => a.id === B.id).map(a => a.kind));
        // une action lancée ailleurs (ou avant un rechargement) vient de finir : afficher le résultat
        for (const k of running) if (!mine.has(k) && !pending.has(k)) { reloadTo(k === 'report' ? 'cr' : 'texte', k === 'correct' ? 'corrigee' : k === 'speakers' ? 'locuteur' : null); return; }
        running.clear(); mine.forEach(k => running.add(k)); pending.forEach(k => running.add(k));
        paintBusy();
    });

    // Fenêtre de confirmation : prix, et remplacement d'un contenu déjà payé. Renvoie true si la personne accepte.
    function confirmRun(kind, cost, replacing) {
        const price = AT.cost(cost);
        const what = { correct: 'Corriger le texte', report: 'Rédiger le compte rendu', speakers: 'Identifier les locuteurs' }[kind];
        let text = kind === 'speakers' ? 'L’audio est envoyé à OpenAI, même si la transcription s’est faite sur ce Mac. ' : `Le texte est envoyé à ${B.providerName}. `;
        if (replacing) text += kind === 'correct' ? 'La version corrigée actuelle sera remplacée (elle a déjà été payée). ' : kind === 'report' ? 'Le compte rendu actuel sera remplacé (il a déjà été payé). ' : 'L’analyse actuelle sera remplacée ; les noms déjà donnés sont gardés. ';
        text += `Coût estimé : ${price}.`;
        return AT.modal({ title: `${what} · ${price} ?`, text, actions: [{ label: 'Annuler', value: false }, { label: `${replacing ? 'Remplacer' : 'Lancer'} · ${price}`, value: true, kind: 'primary' }] });
    }

    async function run(kind) {
        const cost = B.costs[kind];
        let replace = !!B.has[kind];
        let body = {};
        if (replace || cost === null || cost > B.confirmAbove) {
            if (!await confirmRun(kind, cost, replace)) return;
            body = { replace, confirmedCost: cost };
        }
        pending.add(kind); running.add(kind); paintBusy();
        if (kind === 'report') { tab = 'cr'; paint(); }
        const url = `/api/transcription/${URL_OF[kind]}/${encodeURIComponent(B.id)}`;
        let r;
        for (let attempt = 0; attempt < 3; attempt++) {
            if (attempt === 0) AT.toast(`${LABEL[kind].charAt(0).toUpperCase()}${LABEL[kind].slice(1)} est lancé${kind === 'report' ? '' : 'e'} : vous pouvez quitter la page, le résultat sera enregistré.`);
            try { r = await AT.post(url, body); } catch (_) { r = { ok: false, error: 'Serveur injoignable' }; }
            // le serveur a calculé un autre prix, ou voit un contenu à remplacer : demander avec SES chiffres
            if (r.status === 409 && (r.needConfirm || r.needReplace)) {
                replace = replace || !!r.needReplace;
                if (!await confirmRun(kind, r.cost ?? null, replace)) { r = { ok: false, cancelled: true }; break; }
                body = { replace, confirmedCost: r.cost ?? null };
                continue;
            }
            break;
        }
        pending.delete(kind);
        if (r.ok) { reloadTo(kind === 'report' ? 'cr' : 'texte', kind === 'correct' ? 'corrigee' : kind === 'speakers' ? 'locuteur' : null); return; }
        running.delete(kind); paintBusy();
        if (!r.cancelled) AT.toast(`Échec de ${LABEL[kind]} : ${r.error || 'erreur inconnue'}. Rien n’a été remplacé.`, { bad: true });
    }

    // ---------- locuteurs ----------
    const form = $('#nameForm');
    if (form) form.addEventListener('submit', async e => {
        e.preventDefault();
        const names = Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, String(v)]));
        const r = await AT.post(`/api/transcription/diarize/${encodeURIComponent(B.id)}/names`, { names });
        if (r.ok) reloadTo('texte', 'locuteur'); else AT.toast(`Noms non enregistrés : ${r.error || 'erreur'}`, { bad: true });
    });

    // ---------- réessayer / supprimer ----------
    async function retry(engine) {
        const paid = engine === 'api';
        const price = AT.cost(B.costs.retryApi);
        const loses = B.has.correct || B.has.report;
        const choice = await AT.modal({
            title: `Réessayer « ${B.name} » ?`,
            text: `La transcription repart de zéro, ${paid ? `chez OpenAI (payant, ${price})` : 'sur ce Mac (gratuit)'}.${loses ? ' La version corrigée et le compte rendu existants seront effacés ; les locuteurs sont gardés.' : ''}`,
            actions: [{ label: 'Annuler', value: false }, { label: paid ? `Réessayer · ${price}` : 'Réessayer · gratuit', value: true, kind: 'primary' }],
        });
        if (!choice) return;
        const r = await AT.post(`/api/transcription/retry/${encodeURIComponent(B.id)}`, { engine });
        if (r.ok) location.reload(); else AT.toast(r.error || 'Impossible de relancer', { bad: true });
    }
    async function del() {
        const ok = await AT.modal({
            title: `Supprimer « ${B.name} » ?`,
            text: `Efface la transcription, ses contenus et la copie audio gardée par l’app${B.sizeLabel ? ` (${B.sizeLabel})` : ''}. Votre fichier d’origine n’est pas touché. Cette suppression est définitive.`,
            actions: [{ label: 'Annuler', value: false }, { label: 'Supprimer', value: true, kind: 'danger' }],
        });
        if (!ok) return;
        const res = await fetch(`/api/history/${encodeURIComponent(B.id)}`, { method: 'DELETE' });
        if (res.ok) { location.href = '/history'; return; }
        let msg = 'Suppression impossible.';
        try { msg = (await res.json()).error || msg; } catch (_) { /* garde le message */ }
        AT.toast(msg, { bad: true });
    }

    // Archiver = ranger sans rien effacer ; « Annuler » dans la notification.
    async function archive(to = !B.archived) {
        const d = await AT.post('/api/history/archive', { ids: [B.id], archived: to });
        if (!d.ok) { AT.toast(d.error || 'L’archivage a échoué.', { bad: true }); return; }
        B.archived = to;
        $$('[data-arch-label]').forEach(b => { b.textContent = to ? 'Désarchiver' : 'Archiver'; });
        $('#archBanner').hidden = !to;
        AT.setTotal(d.total);
        AT.toast(to ? 'Archivée : elle n’apparaît plus dans « Toutes » ni dans Récentes' : 'Désarchivée',
            { action: { label: 'Annuler', run: () => archive(!to) } });
    }

    // ---------- clics ----------
    document.addEventListener('click', e => {
        const b = e.target.closest('button'); if (!b) return;
        if (b.dataset.tab) { tab = b.dataset.tab; paint(); return; }
        if (b.dataset.tabGo) { tab = b.dataset.tabGo; paint(); $('#tab-cr').focus(); return; }
        if (b.dataset.ver) { ver = b.dataset.ver; paint(); return; }
        if (b.dataset.show) { tab = 'texte'; ver = b.dataset.show; paint(); return; }
        if (b.dataset.run) { run(b.dataset.run); return; }
        const act = b.dataset.act;
        if (act === 'copy') copy();
        else if (act === 'export') { if (menu.hidden) openMenu(); else closeMenu(); }
        else if (act === 'rename') { form.hidden = false; form.querySelector('input').focus(); }
        else if (act === 'rename-cancel') form.hidden = true;
        else if (act === 'retry') retry(b.dataset.engine);
        else if (act === 'delete') del();
        else if (act === 'archive') archive();
    });
    // flèches gauche/droite entre les onglets
    $$('[data-tab]').forEach(b => b.addEventListener('keydown', e => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        tab = tab === 'texte' ? 'cr' : 'texte'; paint(); $(`#tab-${tab}`).focus();
    }));
})();
