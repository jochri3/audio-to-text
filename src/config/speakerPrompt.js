/**
 * Shared prompt for inferring speaker names from conversational context.
 * Diarization only yields anonymous labels (A, B, ...). An LLM can often map
 * them to names using cues in what was said: someone addressed by name who
 * then answers, self-introductions, a moderator giving the floor, etc.
 * It must never invent a name when there is no explicit cue.
 */

const SPEAKER_SYSTEM =
    'You identify speakers in a transcript strictly from explicit cues in the text. ' +
    'You never guess or invent names. You answer with JSON only.';

const MAX_PROMPT_CHARS = 14000;
const MAX_REFERENCE_CHARS = 10000;

/**
 * Build a compact "A: text" view of the turns, capped in size (names are
 * usually established early; the cap keeps the call cheap on long debates).
 */
function formatTurns(turns) {
    const lines = [];
    let total = 0;
    for (const t of turns) {
        const text = String(t.text || '').replace(/\s+/g, ' ').trim();
        if (!text) continue;
        const line = `[${t.i ?? lines.length}] ${t.speaker}: ${text.length > 400 ? text.slice(0, 400) + '…' : text}`;
        if (total + line.length > MAX_PROMPT_CHARS) break;
        lines.push(line);
        total += line.length + 1;
    }
    return lines.join('\n');
}

function buildSpeakerPrompt(turns, referenceText = '', hints = null) {
    const labels = [...new Set(turns.map(t => t.speaker))];
    const hintBlock = hints && (hints.participants?.length || hints.moderators?.length)
        ? `\nKNOWN PEOPLE (hints, may be incomplete): participants ${JSON.stringify(hints.participants || [])}; moderators ${JSON.stringify(hints.moderators || [])}${hints.others?.length ? `; others ${JSON.stringify(hints.others)}` : ''}.\n`
        : '';
    const reference = String(referenceText || '').replace(/\s+/g, ' ').trim();
    const referenceBlock = reference
        ? `
A higher-quality transcript of the SAME audio (no speaker labels) is provided as REFERENCE. The diarized
lines below may have dropped or garbled words — in particular names. Use the REFERENCE to recover names
and align them with the diarized turns (same order, same sentences).

REFERENCE TRANSCRIPT:
${reference.length > MAX_REFERENCE_CHARS ? reference.slice(0, MAX_REFERENCE_CHARS) + '…' : reference}
`
        : '';
    return `Below is a diarized transcript. Each line starts with an anonymous speaker label (${labels.join(', ')}).
The conversation may mix French and English.${hintBlock}
${referenceBlock}
Infer, ONLY from explicit cues, which real name (and role) each label corresponds to.

THE RULE THAT MATTERS MOST — vocatives: a name spoken IN ADDRESS ("Sure, Mr. Greenfield.", "Madame Le Pen, …", "Mr. Lee, from your conversation…", "Christian, tu avais une question ?") belongs to the person being SPOKEN TO — the explicit addressee, usually the NEXT speaker — and NEVER to the speaker who pronounces it. Assigning a vocative name to the current speaker is the classic error; do not make it.
Other cues:
- Self-introductions ("Je suis Denise…", "I'm …") name the CURRENT speaker.
- Third-person mentions ("comme le disait Monsieur X") name nobody present unless corroborated elsewhere.
- Roles from behaviour: the label that opens, gives the floor, keeps time, frames or recaps is the moderator ("moderator"), even if it speaks very little; audience noise/applause/questions from the floor is "public"; everyone else is "participant".
- Known people (hints) are given above when available: try to LOCATE EACH hinted person. If the hints name a moderator and one label behaves as the moderator, that label is the hinted moderator unless the text contradicts it.
- If there is no explicit cue for a label's NAME, name = null. Never guess a name from tone, topic or language. The ROLE, however, can always be inferred from behaviour.

Return ONLY a JSON object with exactly these keys: ${labels.map(l => `"${l}"`).join(', ')}.
Each value: {"name": string|null, "role": "moderator"|"participant"|"public"|null, "cue": "self_intro"|"addressed"|"third_person"|"behavior"|"hint"|"none", "evidenceTurn": <line index or null>, "confidence": "high"|"medium"|"low", "reason": short string}.

DIARIZED TRANSCRIPT:
${formatTurns(turns)}`;
}

/** Tolerant JSON-object extractor for model output (strips fences / preambles). */
function parseJsonObject(text) {
    if (!text) return null;
    const cleaned = String(text).replace(/```(?:json)?/gi, '').trim();
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try { return JSON.parse(cleaned.slice(start, end + 1)); } catch (_) { return null; }
}

module.exports = { SPEAKER_SYSTEM, buildSpeakerPrompt, parseJsonObject };
