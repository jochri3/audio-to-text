# Audio-to-Text

Application web locale qui transcrit des enregistrements audio et vidéo, puis aide à les exploiter (texte corrigé,
compte rendu, locuteurs). La transcription se fait **sur ce Mac, gratuitement** par défaut ; OpenAI (payant) se
choisit à chaque envoi, avec son prix affiché.

## Les quatre pages

- **Transcrire** : glisser un ou plusieurs fichiers (ou cliquer sur la zone). L'app lit leur durée, propose
  « Sur ce Mac » (gratuit, présélectionné) ou « OpenAI » (prix du lot affiché), puis les met en file d'attente.
  Au-delà de 1 $, une confirmation est demandée. La file montre l'avancement, le temps restant et la position.
- **Historique** : transcriptions groupées par période (Aujourd'hui, Hier, Cette semaine, mois). Filtres Toutes /
  En cours / À reprendre / Payées / Archivées, recherche dans les noms et dans le texte (archivées comprises,
  marquées). Les lignes en cours se mettent à jour seules.
  - **Sélection multiple** : une case par ligne, Maj+clic pour une plage, « Tout sélectionner » sur ce qui est
    affiché. Une transcription en cours ne peut pas être cochée.
  - **Archiver** : range sans rien effacer (plus visible dans Toutes ni dans Récentes), « Annuler » possible.
  - **Supprimer…** : confirmation en tapant `delete` ; efface les transcriptions et leurs copies audio gardées
    par l'app (jamais les fichiers d'origine, jamais un travail en cours). Un échec est signalé et la ligne reste
    sélectionnée.
- **Fiche d'une transcription** :
  - onglet **Texte** avec ses versions : Transcription, Corrigée, Par locuteur (selon ce qui existe) ;
  - onglet **Compte rendu** : un seul document (En bref, Points clés, Décisions, Actions, Détail par sujet) ;
  - **Copier**, **Exporter** en texte (.txt) ou Markdown (.md) : texte affiché, compte rendu, ou les deux ;
  - **Avec l'IA** (payant, prix affiché avant le clic) : Corriger le texte, Rédiger le compte rendu, Identifier
    les locuteurs (l'audio part chez OpenAI, même transcrit sur ce Mac) ;
  - **Réessayer** (transcription interrompue ou en erreur) : gratuit sur ce Mac ou avec OpenAI. Efface la version
    corrigée et le compte rendu, garde les locuteurs ;
  - **Supprimer** (confirmation simple) : efface la transcription et la copie audio gardée par l'app, jamais le
    fichier d'origine ; **Archiver / Désarchiver** à côté.
- **Réglages** : modèle local, modèle OpenAI (prix à l'heure), IA des actions (Claude ou OpenAI), présence des clés,
  place prise par les copies audio.

La correction se fait par parties : si une partie échoue, la version est marquée « Corrigée incomplète » au lieu
d'être enregistrée coupée. Les anciens « texte organisé » et « synthèse » s'affichent dans l'onglet Compte rendu.

## Démarrer

```bash
pnpm install
cp .env.example .env      # puis renseigner les clés utiles
pnpm dev                  # http://localhost:9000 (ou le port affiché, plage 9000–9999)
pnpm test
```

Prérequis : Node.js 20.17 ou plus récent, et pnpm. FFmpeg est fourni par les dépendances du projet.

### Pour un nouveau développeur

- **Rien de personnel dans git** : ni la base, ni les enregistrements, ni les modèles. Au premier lancement, l'app crée
  une base vide dans `data/` et le dossier des copies audio `src/public/uploads/`.
- **Ses propres clés** dans `.env` (jamais commité). Sans clé, la transcription sur ce Mac fonctionne ; Réglages
  indique les clés présentes ou absentes.
- **Pour transcrire sur ce Mac** : installer whisper.cpp et le modèle (section suivante). Sans eux, seul OpenAI est
  possible.
- **Essais** : sur ce Mac et avec des extraits courts ; les services payants seulement en connaissance de cause.
- `pnpm test` doit rester vert avant tout envoi.

## Transcription sur ce Mac (gratuite)

Le modèle **large-v3-turbo** passe par whisper.cpp (GPU Apple Silicon) et accepte des fichiers jusqu'à 5 Go, vidéos
comprises.

```bash
brew install whisper-cpp
curl -L --create-dirs -o models/ggml-large-v3-turbo.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin   # 1,6 Go, une fois
```

- La piste audio est extraite, découpée aux silences toutes les 10 minutes environ, puis transcrite morceau par
  morceau : progression réelle et temps restant.
- Après une transcription réussie, la copie d'une vidéo ou d'un gros fichier dans `src/public/uploads/` est remplacée
  par un MP3 compact (≈ 21 Mo par heure). Le fichier d'origine n'est jamais modifié (`KEEP_ORIGINAL_UPLOADS=true`
  pour garder la copie complète).
- Les autres modèles locaux (tiny à large-v3) passent par openai-whisper en Python, sur le processeur
  (`pip install -r requirements.txt`).

## Services payants

| Service | Sert à | Prix relevé le 2026-12-06 |
|---|---|---|
| OpenAI gpt-transcribe | Transcrire quand OpenAI est choisi | 0,0045 $ / min |
| OpenAI gpt-4o-transcribe-diarize | Identifier les locuteurs | 0,006 $ / min |
| Claude Opus 4.8 ou GPT-4o | Corriger, rédiger le compte rendu, nommer les locuteurs | selon la longueur du texte |

Tous les prix affichés viennent de `src/config/pricing.js` : mettre à jour la date et les montants à chaque relevé.

## Formats

Audio : MP3, WAV, M4A, MP4A, AAC, FLAC, OGG, Opus, WebM. Vidéo : MP4, MOV, AVI, WebM. Jusqu'à 5 Go par fichier
(`MAX_UPLOAD_MB`). Export : .txt et .md.

## Suivi

- File d'attente dans l'ordre d'arrivée, deux transcriptions à la fois (`LOCAL_TRANSCRIPTION_CONCURRENCY`).
- La console du serveur affiche un tableau des travaux en cours.
- Une transcription coupée par un arrêt du serveur passe en « Interrompue », avec Réessayer ; elle n'est pas relancée
  seule.
- `GET /api/jobs` : transcriptions en cours et récentes, actions IA payantes en cours.

## Organisation du code

```
src/app.js                 serveur Express et pages
src/routes/                API (envoi, transcription et actions IA, historique, export, réglages, travaux)
src/services/              moteurs de transcription, file d'attente, actions IA
src/config/                prix, consignes données à l'IA
src/utils/viewModel.js     ce que les pages affichent (groupes, paragraphes, prix)
src/utils/filePaths.js     copies audio : retrouver, mesurer, n'effacer que celles du dossier des envois
src/public/                styles (atelier.css) et scripts des pages ; uploads/ = copies audio (hors git)
src/scripts/               moteur Python (openai-whisper)
templates/                 pages Nunjucks
data/transcriptions.db     base SQLite, créée au premier lancement (hors git)
models/                    modèle whisper.cpp (hors git)
tests/                     tests Jest
```

## Licence

MIT, voir [LICENSE](LICENSE).
