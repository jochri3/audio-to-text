// Réglages : chaque choix est enregistré dès qu'il change.
(function () {
    async function save(url, body, label) {
        const r = await AT.post(url, body);
        if (r.ok) AT.toast(`${label} enregistré`);
        else AT.toast(`Non enregistré : ${r.error || 'erreur'}`, { bad: true });
        return r.ok;
    }
    document.getElementById('localModel').addEventListener('change', async e => { if (await save('/api/whisper/settings', { model: e.target.value }, 'Modèle local')) setTimeout(() => location.reload(), 800); });
    document.querySelectorAll('input[name="apiModel"]').forEach(i => i.addEventListener('change', () => save('/api/whisper/settings', { apiModel: i.value }, 'Modèle OpenAI')));
    document.querySelectorAll('input[name="provider"]').forEach(i => i.addEventListener('change', () => save('/api/llm/settings', { provider: i.value }, 'Choix de l’IA')));
})();
