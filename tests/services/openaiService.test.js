const OpenAIService = require('../../src/services/openaiService');
const PROMPTS = require('../../src/config/prompts');

// Mock OpenAI
jest.mock('openai', () => {
    return class MockOpenAI {
        constructor() {
            this.audio = {
                transcriptions: {
                    create: jest.fn()
                }
            };
            this.chat = {
                completions: {
                    create: jest.fn()
                }
            };
        }
        static toFile() { return 'mock-file'; }
    };
});

// Mock fs and path
jest.mock('fs', () => ({
    existsSync: jest.fn(() => true),
    createReadStream: jest.fn(),
    statSync: jest.fn(() => ({ size: 1024 }))
}));

jest.mock('../../src/services/audioCompressionService', () => {
    return class MockAudioCompressionService {
        prepareForWhisper() {
            return Promise.resolve({ success: true, filePath: 'mock-path', wasCompressed: false });
        }
        cleanup() {
            return Promise.resolve();
        }
    };
});

describe('OpenAIService', () => {
    let service;

    beforeEach(() => {
        // Reset environment variables
        process.env.OPENAI_API_KEY = 'mock-key';
        delete process.env.OPENAI_TRANSCRIPTION_MODEL;
        service = new OpenAIService();
    });

    describe('transcription model configuration', () => {
        it('defaults to gpt-transcribe for hosted transcription', () => {
            expect(service.getTranscriptionModel()).toBe('gpt-transcribe');
        });

        it('builds gpt-transcribe params with the expected languages for FR/EN code-switching', () => {
            const params = service.buildTranscriptionParams('gpt-transcribe');

            expect(params).toMatchObject({
                model: 'gpt-transcribe',
                response_format: 'json',
                temperature: 0,
                include: ['logprobs'],
                languages: ['fr', 'en']
            });
        });

        it('never sends a transcription prompt (key-term hints cause repetition loops)', () => {
            for (const model of service.constructor.getSupportedTranscriptionModels()) {
                const params = service.buildTranscriptionParams(model);
                expect(params.prompt).toBeUndefined();
            }
        });

        it('builds GPT-4o transcription params with json response and logprobs', () => {
            const params = service.buildTranscriptionParams('gpt-4o-transcribe');

            expect(params).toMatchObject({
                model: 'gpt-4o-transcribe',
                response_format: 'json',
                temperature: 0,
                include: ['logprobs']
            });
            // Older models don't accept the `languages` array
            expect(params.languages).toBeUndefined();
        });

        it('builds Whisper params with verbose_json compatibility', () => {
            const params = service.buildTranscriptionParams('whisper-1');

            expect(params).toMatchObject({
                model: 'whisper-1',
                response_format: 'verbose_json',
                temperature: 0
            });
            expect(params.include).toBeUndefined();
            expect(params.languages).toBeUndefined();
        });

        it('builds diarization params without unsupported prompt or logprobs', () => {
            const params = service.buildTranscriptionParams('gpt-4o-transcribe-diarize');

            expect(params).toEqual({
                model: 'gpt-4o-transcribe-diarize',
                response_format: 'diarized_json',
                temperature: 0,
                chunking_strategy: 'auto'
            });
        });

        it('normalizes the detected language across model families', () => {
            // gpt-transcribe shape
            expect(service.extractLanguage({ languages: [{ code: 'fr' }, { code: 'en' }] })).toBe('fr,en');
            // whisper-1 shape
            expect(service.extractLanguage({ language: 'french' })).toBe('french');
            // nothing reported
            expect(service.extractLanguage({})).toBe('auto');
        });

        it('uses token logprobs to estimate GPT transcription confidence', () => {
            const confidence = service.calculateTranscriptionConfidence({
                logprobs: [
                    { token: 'hello', logprob: Math.log(0.8) },
                    { token: 'world', logprob: Math.log(0.6) }
                ]
            });

            expect(confidence).toBeCloseTo(Math.sqrt(0.48));
        });

        it('sends the selected hosted model to the transcription API', async () => {
            service.openai.audio.transcriptions.create.mockResolvedValue({
                text: 'Bonjour le monde',
                logprobs: [{ token: 'Bonjour', logprob: Math.log(0.9) }]
            });

            const result = await service.transcribeAudio('mock-path', 'gpt-4o-transcribe');

            expect(result).toMatchObject({
                success: true,
                text: 'Bonjour le monde'
            });
            expect(service.openai.audio.transcriptions.create).toHaveBeenCalledWith(expect.objectContaining({
                model: 'gpt-4o-transcribe',
                response_format: 'json',
                include: ['logprobs'],
                file: 'mock-file'
            }), expect.objectContaining({ maxRetries: 0 }));
        });

        it('reports the detected languages from a gpt-transcribe response', async () => {
            service.openai.audio.transcriptions.create.mockResolvedValue({
                text: 'Bonjour, so the tenant is the problem',
                languages: [{ code: 'fr' }, { code: 'en' }]
            });

            const result = await service.transcribeAudio('mock-path', 'gpt-transcribe');

            expect(result).toMatchObject({ success: true, language: 'fr,en' });
            expect(service.openai.audio.transcriptions.create).toHaveBeenCalledWith(expect.objectContaining({
                model: 'gpt-transcribe',
                languages: ['fr', 'en']
            }), expect.objectContaining({ maxRetries: 0 }));
        });
    });

    describe('getOrganizationStrategy', () => {
        it('should return correct strategy for known content types', () => {
            const strategy = service.getOrganizationStrategy('RÉUNION');
            expect(strategy).toBe(PROMPTS.ORGANIZATION_STRATEGIES['RÉUNION']);
        });

        it('should return GENERAL strategy for unknown content types', () => {
            const strategy = service.getOrganizationStrategy('UNKNOWN');
            expect(strategy).toBe(PROMPTS.ORGANIZATION_STRATEGIES['GÉNÉRAL']);
        });
    });

    describe('detectContentType', () => {
        it('should detect MEETING content', () => {
            const type = service.detectContentType('Ceci est une réunion avec un ordre du jour');
            expect(type).toBe('RÉUNION');
        });

        it('should detect TECHNICAL content', () => {
            const type = service.detectContentType('Nous devons corriger ce bug dans l\'API');
            expect(type).toBe('TECHNIQUE');
        });

        it('should default to GENERAL', () => {
            const type = service.detectContentType('Bonjour tout le monde');
            expect(type).toBe('GÉNÉRAL');
        });
    });
});
