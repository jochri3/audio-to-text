/**
 * Prompt du « Compte rendu » : un seul document, ordre fixe, qui remplace Organisé + Synthèse (décision du 2026-12-06).
 * Sections vides omises. Rien d'inventé. Langue du document = langue majoritaire de l'enregistrement.
 */
const REPORT_SYSTEM =
    'You write faithful meeting reports from raw transcripts. You never invent facts, names, dates or decisions ' +
    'that are not in the transcript, and you keep the language of the recording.';

function buildReportPrompt(text, language = 'fr') {
    const lang = /^en/i.test(language || '') ? 'English' : 'French';
    return `Write a report of the recording below, in ${lang} (the main language of the recording), as Markdown.

Use exactly these sections, in this order, with these ${lang === 'French' ? 'French' : 'English'} headings, and OMIT any section that would be empty:
${lang === 'French'
        ? '## En bref\n## Points clés\n## Décisions\n## Actions\n## Détail par sujet'
        : '## In brief\n## Key points\n## Decisions\n## Actions\n## Detail by topic'}

Rules:
- In brief: 2 to 3 sentences, the essentials.
- Key points: a bulleted list.
- Decisions: only what was actually decided, as a bulleted list.
- Actions: a Markdown task list ("- [ ] action — owner — due date"), owner and date only if they were said.
- Detail by topic: one "### Topic" sub-heading per topic, short paragraphs.
- No emoji, no title above the first section, no preamble, no closing remark, no code fences.
- Names, figures and dates exactly as said. If something is unclear, say so instead of guessing.

TRANSCRIPT:
"""
${text}
"""`;
}

module.exports = { REPORT_SYSTEM, buildReportPrompt };
