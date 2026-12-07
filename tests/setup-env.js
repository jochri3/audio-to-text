// Chargé avant chaque fichier de test : aucun test ne doit ouvrir la vraie base des transcriptions.
process.env.TRANSCRIPTIONS_DB = ':memory:';
