// Historique (look Atelier) : filtres, recherche dans les noms et le texte, lignes vivantes pendant une transcription,
// sélection multiple (cases, Maj+clic, Tout sélectionner) avec Archiver / Désarchiver et Supprimer… (taper « delete »).
(function () {
    const list = document.getElementById('list');
    const q = document.getElementById('q');
    const filterEmpty = document.getElementById('filterEmpty');
    const archNote = document.getElementById('archNote');
    const selAll = document.getElementById('selAll');
    const bar = document.getElementById('abar');
    const barText = document.getElementById('abarText');
    const barArch = document.getElementById('abarArch');
    const barDel = document.getElementById('abarDel');
    let filter = 'all';

    const searching = () => !!q.value.trim();
    const isArch = r => r.dataset.archived === 'yes';
    // Une archivée n'apparaît plus dans les onglets ordinaires, sauf pendant une recherche (marquée « Archivée »).
    const live = r => !isArch(r) || searching();
    const TEST = {
        all: r => live(r),
        run: r => live(r) && (r.dataset.state === 'run' || r.dataset.state === 'wait'),
        redo: r => live(r) && (r.dataset.state === 'error' || r.dataset.state === 'interrupted'),
        paid: r => live(r) && r.dataset.paid === 'yes',
        arch: r => isArch(r),
    };
    const COUNT = {
        all: r => !isArch(r),
        run: r => !isArch(r) && TEST.run(r),
        redo: r => !isArch(r) && TEST.redo(r),
        paid: r => !isArch(r) && TEST.paid(r),
        arch: isArch,
    };
    const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;

    // ---------- sélection ----------
    const sel = new Set();          // ids (texte) cochés
    let anchor = null;              // dernière case cliquée, point de départ du Maj+clic
    const rows = () => [...list.querySelectorAll('.hrow')];
    const rowOf = id => list.querySelector(`.hrow[data-id="${CSS.escape(id)}"]`);
    const selectable = r => !r.classList.contains('filtered-out') && !r.closest('.hgroup.filtered-out') && r.querySelector('.cb:not([disabled])');
    const visibleSelectable = () => rows().filter(selectable);
    const selectedRows = () => [...sel].map(rowOf).filter(Boolean);

    function paintSel() {
        // ne garder que ce qui est affiché et cochable : on n'efface jamais ce qu'on ne voit pas
        for (const id of [...sel]) { const r = rowOf(id); if (!r || !selectable(r)) sel.delete(id); }
        rows().forEach(r => {
            const on = sel.has(r.dataset.id);
            r.classList.toggle('sel', on);
            const cb = r.querySelector('.cb'); if (cb) cb.setAttribute('aria-checked', String(on));
        });
        const vis = visibleSelectable();
        const all = vis.length > 0 && vis.every(r => sel.has(r.dataset.id));
        selAll.hidden = vis.length === 0;
        selAll.querySelector('.cb').classList.toggle('on', all);
        document.getElementById('selAllText').textContent = all ? 'Tout désélectionner' : `Tout sélectionner (${vis.length})`;
        const chosen = selectedRows();
        bar.hidden = chosen.length === 0;
        document.body.classList.toggle('has-abar', chosen.length > 0);
        if (chosen.length) {
            const bytes = chosen.reduce((a, r) => a + (+r.dataset.bytes || 0), 0);
            barText.textContent = `${plural(chosen.length, 'sélectionnée')} · ${AT.size(bytes)} de copies audio`;
            barArch.textContent = chosen.every(isArch) ? 'Désarchiver' : 'Archiver';
        }
    }
    function clearSel() { sel.clear(); anchor = null; paintSel(); }

    list.addEventListener('mousedown', e => { if (e.shiftKey && e.target.closest('.cb')) e.preventDefault(); }); // pas de texte surligné
    list.addEventListener('click', e => {
        if (e.target.closest('[data-clear-search]')) { q.value = ''; refresh(); q.focus(); return; }
        const cb = e.target.closest('.cb'); if (!cb || cb.disabled) return;
        const r = cb.closest('.hrow'), id = r.dataset.id;
        if (e.shiftKey && anchor && rowOf(anchor)) {
            const vis = visibleSelectable().map(x => x.dataset.id), i = vis.indexOf(anchor), j = vis.indexOf(id);
            if (i >= 0 && j >= 0) vis.slice(Math.min(i, j), Math.max(i, j) + 1).forEach(x => sel.add(x));
            else sel.add(id);
        } else {
            if (sel.has(id)) sel.delete(id); else sel.add(id);
            anchor = id;
        }
        paintSel();
    });
    selAll.addEventListener('click', () => {
        const vis = visibleSelectable();
        if (vis.every(r => sel.has(r.dataset.id))) vis.forEach(r => sel.delete(r.dataset.id));
        else vis.forEach(r => sel.add(r.dataset.id));
        paintSel();
    });
    document.getElementById('abarNone').addEventListener('click', clearSel);
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && sel.size && !document.querySelector('.veil')) clearSel(); });

    // ---------- filtres, compteurs, recherche ----------
    function applyFilter() {
        let shown = 0;
        list.querySelectorAll('.hgroup').forEach(g => {
            let n = 0;
            g.querySelectorAll('.hrow').forEach(r => { const ok = TEST[filter](r); r.classList.toggle('filtered-out', !ok); if (ok) n++; });
            g.classList.toggle('filtered-out', n === 0);
            shown += n;
        });
        filterEmpty.hidden = !(shown === 0 && list.querySelector('.hgroup'));
        filterEmpty.textContent = filter === 'arch' ? 'Aucune transcription archivée.' : 'Rien dans cette catégorie.';
        archNote.hidden = !(filter === 'arch' && shown > 0);
        paintSel();
    }
    function recount() {
        if (searching()) return; // les compteurs restent ceux de l'historique complet pendant une recherche
        const all = rows();
        Object.keys(COUNT).forEach(k => { const b = document.querySelector(`[data-count="${k}"]`); if (b) b.textContent = all.filter(COUNT[k]).length; });
    }
    // Après une action : pendant une recherche, la liste n'est pas complète, on décale donc les compteurs de la différence.
    const snap = rs => rs.map(r => ({ dataset: { ...r.dataset } }));
    function shiftCounts(before, after) {
        if (!searching()) return recount();
        Object.keys(COUNT).forEach(k => {
            const b = document.querySelector(`[data-count="${k}"]`);
            if (b) b.textContent = Math.max(0, (+b.textContent || 0) + after.filter(COUNT[k]).length - before.filter(COUNT[k]).length);
        });
    }

    document.querySelectorAll('[data-filter]').forEach(tab => tab.addEventListener('click', () => {
        filter = tab.dataset.filter;
        document.querySelectorAll('[data-filter]').forEach(t => t.setAttribute('aria-selected', String(t === tab)));
        sel.clear(); anchor = null;
        applyFilter();
    }));

    let timer, seq = 0;
    // Redessine la liste depuis le serveur (recherche en cours ou historique complet), sélection gardée si encore affichée.
    async function refresh() {
        const mine = ++seq;
        const html = await (await fetch(`/history/rows?q=${encodeURIComponent(q.value.trim())}`)).text();
        if (mine !== seq) return;
        list.innerHTML = html;
        applyFilter(); recount();
    }
    q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(refresh, 250); });

    // Redessine quelques lignes depuis le serveur (même gabarit que la page).
    async function redrawRows(ids) {
        const html = await (await fetch(`/history/rows?ids=${ids.map(encodeURIComponent).join(',')}`)).text();
        const tmp = document.createElement('div'); tmp.innerHTML = html;
        return [...tmp.querySelectorAll('.hrow')];
    }

    // ---------- archiver ----------
    async function setArchived(ids, archived) {
        const d = await AT.post('/api/history/archive', { ids, archived });
        if (!d.ok) throw new Error(d.error || 'L’archivage a échoué.');
        const before = snap(ids.map(rowOf).filter(Boolean));
        AT.setTotal(d.total);
        await refresh();                       // toute la liste, quel que soit le nombre de lignes changées
        shiftCounts(before, snap(ids.map(rowOf).filter(Boolean)));
        return d;
    }
    barArch.addEventListener('click', async () => {
        const chosen = selectedRows(); if (!chosen.length) return;
        const ids = chosen.map(r => r.dataset.id), to = !chosen.every(isArch);
        barArch.disabled = true;
        try {
            const d = await setArchived(ids, to);
            clearSel();                         // en cas d'échec, la sélection est gardée
            const busy = (d.busy || []).length;
            AT.toast(`${d.changed ? plural(d.changed, to ? 'archivée' : 'désarchivée') : 'Déjà à jour'}${busy ? ` · ${busy} en cours laissée${busy > 1 ? 's' : ''} de côté` : ''}`, {
                action: { label: 'Annuler', run: async () => {
                    try { await setArchived(ids, !to); AT.toast(to ? 'Archivage annulé' : 'Désarchivage annulé'); }
                    catch (e) { AT.toast(e.message, { bad: true }); }
                } },
            });
        } catch (e) { AT.toast(e.message, { bad: true }); }
        finally { barArch.disabled = false; }
    });

    // ---------- supprimer (taper « delete ») ----------
    function deleteDialog(chosen) {
        return new Promise(resolve => {
            const n = chosen.length, bytes = chosen.reduce((a, r) => a + (+r.dataset.bytes || 0), 0);
            const name = r => r.querySelector('.t').textContent;
            const veil = document.createElement('div'); veil.className = 'veil';
            veil.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="delTitle" style="width:min(520px,100%)">
                <h3 id="delTitle">Supprimer définitivement ${n > 1 ? `${n} transcriptions` : 'cette transcription'} ?</h3>
                <ul class="dl">${chosen.slice(0, 5).map(r => `<li><span class="ell">${AT.esc(name(r))}</span><span>${AT.size(+r.dataset.bytes)}</span></li>`).join('')}${n > 5 ? `<li><span>et ${plural(n - 5, 'autre')}</span><span></span></li>` : ''}</ul>
                <p>Pour ${n > 1 ? 'chacune' : 'elle'} : le texte, la version corrigée, le compte rendu, les locuteurs <b>et la copie audio gardée par l’app</b> (${AT.size(bytes)}${n > 1 ? ' en tout' : ''}). Vos fichiers d’origine ne sont pas touchés. Impossible d’annuler.</p>
                <label class="lab" for="delTyped">Tapez <code>delete</code> pour confirmer</label>
                <input class="f inp" id="delTyped" autocomplete="off" autocapitalize="off" spellcheck="false">
                <div class="mact"><button type="button" class="btn2" data-v="no">Annuler</button><button type="button" class="btn-danger" data-v="yes" disabled>Supprimer${n > 1 ? ` les ${n}` : ''}</button></div>
                <p class="hint" style="margin:8px 0 0">Pour seulement ranger sans effacer : Annuler, puis Archiver.</p></div>`;
            const input = veil.querySelector('#delTyped'), go = veil.querySelector('[data-v="yes"]');
            const ok = () => input.value.trim().toLowerCase() === 'delete';
            const close = v => { document.removeEventListener('keydown', onKey); veil.remove(); barDel.focus(); resolve(v); };
            const onKey = e => {
                if (e.key === 'Escape') return close(false);
                if (e.key !== 'Tab') return;
                // le clavier reste dans la fenêtre
                const f = [...veil.querySelectorAll('input, button:not([disabled])')], first = f[0], last = f[f.length - 1];
                if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
                else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
                else if (!veil.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
            };
            input.addEventListener('input', () => { go.disabled = !ok(); });
            input.addEventListener('keydown', e => { if (e.key === 'Enter' && ok()) close(true); });
            veil.addEventListener('click', e => {
                if (e.target === veil) return close(false);
                const b = e.target.closest('[data-v]'); if (!b || b.disabled) return;
                close(b.dataset.v === 'yes');
            });
            document.addEventListener('keydown', onKey);
            document.body.appendChild(veil);
            input.focus();
        });
    }
    barDel.addEventListener('click', async () => {
        const chosen = selectedRows(); if (!chosen.length) return;
        if (!(await deleteDialog(chosen))) return;
        const ids = chosen.map(r => r.dataset.id), before = snap(chosen);
        barDel.disabled = true;
        try {
            const d = await AT.post('/api/history/delete', { ids, confirm: 'delete' });
            if (!Array.isArray(d.deleted)) throw new Error(d.error || 'La suppression a échoué.');
            const failed = d.failed || [];
            sel.clear(); failed.forEach(f => sel.add(String(f.id)));   // un échec reste sélectionné
            anchor = null;
            AT.setTotal(d.total);
            await refresh();
            shiftCounts(before, snap(failed.map(f => rowOf(String(f.id))).filter(Boolean)));
            const done = `${plural(d.deleted.length, 'transcription')} ${d.deleted.length > 1 ? 'supprimées' : 'supprimée'} · ${AT.size(d.freedBytes)} libérés`;
            if (!failed.length) AT.toast(done);
            else if (failed.length === 1) AT.toast(`${d.deleted.length ? `${done}. ` : ''}« ${failed[0].name} » n’a pas pu l’être : ${failed[0].error} Elle reste sélectionnée.`, { bad: true });
            else AT.toast(`${d.deleted.length ? `${done}. ` : ''}${failed.length} n’ont pas pu l’être : ${failed[0].error} Elles restent sélectionnées.`, { bad: true });
        } catch (e) {
            AT.toast(e.message || 'La suppression a échoué.', { bad: true });
            refresh().catch(() => {});        // une partie a pu être effacée : la liste montre ce qui reste vraiment
        }
        finally { barDel.disabled = false; }
    });

    // ---------- lignes vivantes ----------
    // Sous-titre « 42 % · … » pendant le travail, ligne redessinée par le serveur quand l'état change.
    const known = new Map();
    AT.onJobs(async d => {
        const changed = [];
        for (const j of d.jobs) {
            const row = rowOf(j.id);
            if (!row) { if (!known.has(j.id) && !searching()) changed.push(j.id); known.set(j.id, j.status); continue; }
            if (j.status === 'running') {
                const sub = row.querySelector('.sub');
                sub.textContent = `${j.percent ? `${j.percent} % · ` : ''}${j.message || 'Transcription…'}${j.etaSec ? ` · reste ≈ ${AT.duration(j.etaSec)}` : ''}`;
            }
            if (known.has(j.id) && known.get(j.id) !== j.status) changed.push(j.id);
            if (row.dataset.state === 'wait' && j.status === 'running') changed.push(j.id);
            known.set(j.id, j.status);
        }
        if (!changed.length) return;
        (await redrawRows([...new Set(changed)])).forEach(fresh => {
            const old = rowOf(fresh.dataset.id);
            if (old) old.replaceWith(fresh);
            else {
                // nouvelle transcription (envoyée depuis un autre onglet) : en tête d'« Aujourd'hui »
                let first = list.querySelector('.hgroup');
                if (!first || first.querySelector('.grp').textContent !== 'Aujourd’hui') {
                    if (!first) list.innerHTML = '';
                    list.insertAdjacentHTML('afterbegin', '<section class="hgroup"><div class="grp">Aujourd’hui</div><div class="list"></div></section>');
                    first = list.querySelector('.hgroup');
                }
                first.querySelector('.list').prepend(fresh);
            }
        });
        applyFilter(); recount();
    });

    applyFilter();
})();
