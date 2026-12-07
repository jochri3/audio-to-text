/**
 * Fallback transcription service for when OpenAI quota is exceeded
 * This is a simple text-based simulation for development/testing
 */

const path = require('path');

class FallbackTranscriptionService {
    constructor() {
        console.log('⚠️ Using fallback transcription service - OpenAI quota exceeded');
    }

    /**
     * Simulate transcription process
     */
    async processTranscription(transcriptionId) {
        const database = require('../models/database');
        
        try {
            console.log(`Starting fallback transcription process for ID: ${transcriptionId}`);
            
            // Get transcription record
            const transcription = await database.getTranscriptionById(transcriptionId);
            if (!transcription) {
                throw new Error('Transcription not found');
            }

            // Update status to transcribing
            await database.updateTranscription(transcriptionId, {
                status: 'transcribing'
            });

            // Simulate transcription delay
            await new Promise(resolve => setTimeout(resolve, 3000));

            const mockTranscription = this.generateMockTranscription(transcription.original_filename);

            // Update with final transcription only (organization disabled)
            await database.updateTranscription(transcriptionId, {
                transcription: mockTranscription.raw,
                raw_transcription: mockTranscription.raw,
                organized_content: null,
                summary: null,
                key_points: null,
                action_items: null,
                status: 'completed'
            });

            console.log(`Fallback transcription completed for ID: ${transcriptionId}`);

        } catch (error) {
            console.error(`Fallback transcription failed for ID: ${transcriptionId}`, error);
            
            await database.updateTranscription(transcriptionId, {
                status: 'error'
            }).catch(updateError => {
                console.error('Failed to update error status:', updateError);
            });
        }
    }

    /**
     * Generate mock transcription content
     */
    generateMockTranscription(filename) {
        const mockContent = {
            raw: `Ceci est une transcription de démonstration pour le fichier ${filename}. 

            Cette transcription simule le contenu d'un fichier audio qui aurait été traité par Whisper. 
            
            Dans un vrai scénario, ce texte contiendrait la transcription exacte de votre fichier audio. 
            Actuellement, votre quota OpenAI est épuisé, donc nous utilisons ce contenu de démonstration.
            
            Pour utiliser la vraie transcription OpenAI, vous devez :
            1. Vérifier votre quota sur platform.openai.com/usage
            2. Ajouter des crédits à votre compte
            3. Relancer l'application
            
            Ce système de fallback vous permet de tester l'interface utilisateur même sans crédits OpenAI.`,

            organized: `# Transcription de Démonstration

## À Propos
Cette transcription est générée pour **${filename}** en mode démonstration.

## Contenu Principal
- **Simulation** : Cette transcription simule le fonctionnement normal
- **Limitation** : Quota OpenAI épuisé, utilisation du mode fallback
- **Solution** : Ajouter des crédits OpenAI pour activer la vraie transcription

## Instructions pour Activation
1. ✅ Vérifier le quota sur [platform.openai.com/usage](https://platform.openai.com/usage)
2. 💳 Ajouter des crédits ou une carte de crédit
3. 🔄 Relancer l'application
4. 🎵 Profiter de la transcription OpenAI + GPT-4 !

## Fonctionnalités Testables
Même en mode démonstration, vous pouvez tester :
- **Interface utilisateur** complète
- **Export** vers TXT, Markdown, PDF
- **Historique** des transcriptions
- **Recherche** dans les résultats`,

            summary: `Transcription de démonstration générée pour ${filename}. Le quota OpenAI est épuisé - ajoutez des crédits pour activer la transcription OpenAI + GPT-4.`,

            keyPoints: [
                'Mode démonstration activé - quota OpenAI épuisé',
                'Interface utilisateur complètement fonctionnelle',
                'Exports disponibles en TXT, Markdown et PDF',
                'Solution : ajouter des crédits OpenAI',
                'Application prête pour la vraie transcription'
            ],

            actionItems: [
                'Vérifier le quota OpenAI sur platform.openai.com/usage',
                'Ajouter des crédits ou une carte de crédit au compte',
                'Relancer l\'application pour activer la transcription OpenAI + GPT-4',
                'Tester avec de vrais fichiers audio'
            ]
        };

        return mockContent;
    }

    // Method for backward compatibility
    getTranscriptionProgress(transcriptionId) {
        return { stage: 'fallback', progress: 50 };
    }
}

module.exports = new FallbackTranscriptionService();
