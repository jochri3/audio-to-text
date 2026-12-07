/**
 * Shared prompt for the faithful transcription-correction pass (STT + LLM).
 * Goal: clean up recognition errors and leftover repetition/hallucination
 * WITHOUT summarizing, reorganizing, translating, or inventing content.
 * The speaker mixes English and French, so each part must stay in its own
 * language.
 */

const CORRECTION_SYSTEM =
    'You are a meticulous transcription editor. You clean raw speech-to-text ' +
    'output into a faithful, readable transcript without changing what was said.';

function buildCorrectionPrompt(rawText) {
    return `Below is a raw automatic speech-to-text transcript. It may contain recognition errors, repeated or looping words/phrases from model glitches, and occasional nonsensical segments (including stretches wrongly transcribed in another language).

Produce a faithful, cleaned version of the SAME transcript:
- Correct obvious misrecognitions, spelling, punctuation and capitalization for readability.
- Remove repeated/looping words or phrases and hallucinated gibberish.
- The speaker mixes English and French. KEEP each sentence in its ORIGINAL language — never translate.
- Do NOT summarize, reorganize, shorten, add, or invent content. Preserve the meaning and wording as closely as possible.
- If a passage is genuinely unintelligible, replace just that passage with "[inaudible]" rather than guessing wildly.

Return ONLY the corrected transcript text — no comments, no headings, no preamble, no code fences.

TRANSCRIPT:
"""
${rawText}
"""`;
}

module.exports = { CORRECTION_SYSTEM, buildCorrectionPrompt };
