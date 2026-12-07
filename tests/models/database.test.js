const database = require('../../src/models/database');

describe('Database', () => {
    beforeAll(async () => {
        await new Promise(resolve => setTimeout(resolve, 250));
    });

    it('should have all required methods', () => {
        expect(typeof database.insertTranscription).toBe('function');
        expect(typeof database.getAllTranscriptions).toBe('function');
        expect(typeof database.getTranscriptionById).toBe('function');
        expect(typeof database.updateTranscription).toBe('function');
    });
    
    // NOTE: Real integration tests would require dependency injection for the DB path
    // which is out of scope for this quick refactor.
});
