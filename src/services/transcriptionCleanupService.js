class TranscriptionCleanupService {
    constructor() {
        this.shortRepeatPattern = /\b(ok|okay|bonjour|bonsoir|all[oô]|oui|non|d'accord|daccord|euh|hum|hein)\b(?:[\s,.;:!?-]+\1\b){2,}/gi;
    }

    clean(text) {
        if (!text || typeof text !== 'string') {
            return {
                text: '',
                changed: false,
                removedCharacters: 0
            };
        }

        const original = text;
        let cleaned = this.normalizeWhitespace(text);
        cleaned = this.collapseShortRepeatedWords(cleaned);
        cleaned = this.collapseTokenRepeats(cleaned);
        cleaned = this.collapseRepeatedSentenceBlocks(cleaned);
        cleaned = this.removeDanglingFragment(cleaned);
        cleaned = this.normalizeWhitespace(cleaned);

        return {
            text: cleaned,
            changed: cleaned !== original,
            removedCharacters: Math.max(0, original.length - cleaned.length)
        };
    }

    normalizeWhitespace(text) {
        return text
            .replace(/\s+/g, ' ')
            .replace(/\s+([,.;:!?])/g, '$1')
            .trim();
    }

    collapseShortRepeatedWords(text) {
        return text.replace(this.shortRepeatPattern, (match, word) => {
            const finalPunctuation = match.match(/[.!?]\s*$/) ? '.' : '';
            return `${word}${finalPunctuation}`;
        });
    }

    /**
     * Collapse Whisper repetition/hallucination loops: any word or short phrase
     * (1-8 tokens) repeated 3+ times in a row is reduced to a single occurrence.
     * Language-agnostic (Unicode-aware) — catches "tamam, tamam, ...",
     * "CEO, CEO, ...", "zorunda kalmasını sağlamak ..." and similar.
     */
    collapseTokenRepeats(text) {
        const protectedText = this.protectEmails(text);
        const tokens = protectedText.text.split(/\s+/).filter(Boolean);
        if (tokens.length < 4) {
            return text;
        }

        const norm = tokens.map(token => this.normalizeToken(token));
        const result = [];
        const MAX_BLOCK = 8;
        const MIN_REPEATS = 3;
        let i = 0;

        while (i < tokens.length) {
            let collapsed = false;
            const maxSize = Math.min(MAX_BLOCK, Math.floor((tokens.length - i) / MIN_REPEATS));

            // Smallest block first, so a single repeated word collapses fully
            // rather than being mistaken for a repeated multi-word block.
            for (let size = 1; size <= maxSize; size++) {
                const block = norm.slice(i, i + size);
                if (block.some(part => part.length === 0)) continue;

                const signature = block.join(' ');
                let count = 1;
                while (
                    i + (count + 1) * size <= tokens.length &&
                    norm.slice(i + count * size, i + (count + 1) * size).join(' ') === signature
                ) {
                    count++;
                }

                if (count >= MIN_REPEATS) {
                    // Keep a single copy of the repeated block, drop the rest
                    result.push(...tokens.slice(i, i + size));
                    i += size * count;
                    collapsed = true;
                    break;
                }
            }

            if (!collapsed) {
                result.push(tokens[i]);
                i++;
            }
        }

        return this.restoreEmails(result.join(' '), protectedText.emails);
    }

    normalizeToken(token) {
        return token
            .toLowerCase()
            .normalize('NFD')
            .replace(/[̀-ͯ]/g, '')
            .replace(/[^\p{L}\p{N}]+/gu, '');
    }

    collapseRepeatedSentenceBlocks(text) {
        const protectedText = this.protectEmails(text);
        const sentences = this.splitSentences(protectedText.text);
        if (sentences.length < 3) {
            return text;
        }

        const result = [];
        let index = 0;

        while (index < sentences.length) {
            const repeat = this.findRepeatAt(sentences, index);

            if (repeat.count >= 3) {
                result.push(...sentences.slice(index, index + repeat.size));
                index += repeat.size * repeat.count;
            } else {
                result.push(sentences[index]);
                index++;
            }
        }

        return this.restoreEmails(result.join(' '), protectedText.emails);
    }

    protectEmails(text) {
        const emails = [];
        const protectedText = text.replace(/[A-Z0-9._%+-]*@[A-Z0-9.-]+\.[A-Z]{2,}/gi, (email) => {
            const token = `__EMAIL_${emails.length}__`;
            emails.push(email);
            return token;
        });

        return { text: protectedText, emails };
    }

    restoreEmails(text, emails) {
        return emails.reduce((restored, email, index) => {
            return restored.replaceAll(`__EMAIL_${index}__`, email);
        }, text);
    }

    splitSentences(text) {
        return (text.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [])
            .map(sentence => sentence.trim())
            .filter(Boolean);
    }

    findRepeatAt(sentences, start) {
        const maxBlockSize = Math.min(6, Math.floor((sentences.length - start) / 3));

        for (let size = maxBlockSize; size >= 1; size--) {
            const block = this.normalizedBlock(sentences, start, size);
            if (!block) continue;

            let count = 1;
            while (
                start + (count + 1) * size <= sentences.length &&
                this.normalizedBlock(sentences, start + count * size, size) === block
            ) {
                count++;
            }

            if (count >= 3) {
                return { size, count };
            }
        }

        return { size: 1, count: 1 };
    }

    normalizedBlock(sentences, start, size) {
        const block = sentences.slice(start, start + size).map(sentence => this.normalizeSentence(sentence));

        if (block.length !== size || block.some(sentence => sentence.length === 0)) {
            return '';
        }

        return block.join('|');
    }

    normalizeSentence(sentence) {
        return sentence
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/__email_\d+__/g, '__email__')
            .replace(/[^\p{L}\p{N}@._-]+/gu, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    removeDanglingFragment(text) {
        const match = text.match(/^(.*[.!?])\s+([A-Za-zÀ-ÿ]{1,4})$/);
        if (!match) {
            return text;
        }

        return match[1].trim();
    }
}

module.exports = new TranscriptionCleanupService();
