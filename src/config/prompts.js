const PROMPTS = {
    ORGANIZATION_STRATEGIES: {
        'RÉUNION': `STRATÉGIE D'ORGANISATION POUR RÉUNION:
1. **CORRECTION ET STRUCTURE:**
   - Identifie les participants mentionnés
   - Structure chronologiquement les sujets abordés
   - Distingue discussions vs décisions prises
   
2. **SECTIONS OBLIGATOIRES:**
   - ## Participants
   - ## Sujets Abordés
   - ## Décisions Prises
   - ## Actions à Suivre (avec responsables si mentionnés)
   - ## Prochaines Étapes
   
3. **EXTRACTION D'ACTIONS:**
   - Identifie toute tâche assignée
   - Note les échéances mentionnées
   - Signale les points en suspens`,

        'TECHNIQUE': `STRATÉGIE D'ORGANISATION POUR CONTENU TECHNIQUE:
1. **CORRECTION SPÉCIALISÉE:**
   - Corrige la terminologie technique précisément
   - Préserve les noms d'APIs, frameworks, outils
   - Standardise les termes techniques
   
2. **SECTIONS TECHNIQUES:**
   - ## Contexte Technique
   - ## Problèmes Identifiés
   - ## Solutions Proposées
   - ## Actions de Développement
   - ## Considérations Techniques
   
3. **ANALYSE AVANCÉE:**
   - Identifie les dépendances techniques
   - Note les impacts potentiels
   - Suggère des alternatives si pertinent`,

        'BUSINESS': `STRATÉGIE D'ORGANISATION POUR CONTENU BUSINESS:
1. **ANALYSE STRATÉGIQUE:**
   - Identifie les enjeux commerciaux
   - Structure par priorité business
   - Distingue court terme vs long terme
   
2. **SECTIONS BUSINESS:**
   - ## Contexte Marché
   - ## Opportunités Identifiées
   - ## Défis et Risques
   - ## Stratégies Proposées
   - ## Métriques et Objectifs
   
3. **RECOMMANDATIONS:**
   - Priorise les actions par impact
   - Identifie les ressources nécessaires
   - Suggère des KPIs de suivi`,

        'FORMATION': `STRATÉGIE D'ORGANISATION POUR CONTENU FORMATION:
1. **STRUCTURATION PÉDAGOGIQUE:**
   - Organise par concepts progressifs
   - Identifie les points clés d'apprentissage
   - Structure les exemples et exercices
   
2. **SECTIONS FORMATION:**
   - ## Objectifs d'Apprentissage
   - ## Concepts Clés
   - ## Exemples Pratiques
   - ## Points à Retenir
   - ## Exercices/Applications
   
3. **VALEUR AJOUTÉE:**
   - Ajoute des clarifications si nécessaire
   - Suggère des ressources complémentaires
   - Structure pour révision facile`,

        'GÉNÉRAL': `STRATÉGIE D'ORGANISATION GÉNÉRALE:
1. **ORGANISATION INTELLIGENTE:**
   - Structure logiquement par thèmes
   - Identifie les idées principales
   - Crée une progression cohérente
   
2. **SECTIONS ADAPTATIVES:**
   - ## Résumé Exécutif
   - ## Points Principaux
   - ## Détails et Contexte
   - ## Conclusions
   - ## Prochaines Étapes (si applicable)
   
3. **ENRICHISSEMENT:**
   - Ajoute du contexte pertinent
   - Clarifie les concepts complexes
   - Suggère des implications`
    },
    
    SYSTEM_ROLES: {
        ORGANIZER: "Tu es un expert senior en organisation et structuration de contenu avec 15 ans d'expérience. Tu maîtrises tous les domaines métier et produis des analyses approfondies avec des recommandations actionables. Tu es particulièrement doué pour identifier les points de décision et les prochaines étapes.",
        SUMMARIZER: "Tu produis des résumés concis et informatifs."
    }
};

module.exports = PROMPTS;
