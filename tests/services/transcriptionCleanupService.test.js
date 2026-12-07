const cleanupService = require('../../src/services/transcriptionCleanupService');

describe('TranscriptionCleanupService', () => {
    it('collapses repeated short fillers', () => {
        const result = cleanupService.clean('OK. OK. OK. OK. Bon, on continue.');

        expect(result.text).toBe('OK. Bon, on continue.');
        expect(result.changed).toBe(true);
    });

    it('collapses repeated sentence blocks', () => {
        const result = cleanupService.clean(
            'Bonjour. Bonjour. Bonjour. Bonjour. La réunion commence maintenant.'
        );

        expect(result.text).toBe('Bonjour. La réunion commence maintenant.');
    });

    it('collapses repeated multi-sentence loops', () => {
        const repeated = 'Juste pour m’assurer, donc c’était oumi.lindo@cdrc.cd. Oui, bien sûr, bien sûr, @cdrc.cd.';
        const result = cleanupService.clean(`${repeated} ${repeated} ${repeated} Ensuite, on parle du survey.`);

        expect(result.text).toBe(`${repeated} Ensuite, on parle du survey.`);
    });

    it('does not remove normal two-word conversational repeats', () => {
        const result = cleanupService.clean('Oui, oui, je comprends. Non, non, ce n’est pas cela.');

        expect(result.text).toBe('Oui, oui, je comprends. Non, non, ce n’est pas cela.');
        expect(result.changed).toBe(false);
    });

    it('removes a short dangling ending fragment', () => {
        const result = cleanupService.clean('La réponse est complète. Just');

        expect(result.text).toBe('La réponse est complète.');
    });
});
