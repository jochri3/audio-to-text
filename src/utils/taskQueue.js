/**
 * Minimal FIFO queue with a (possibly dynamic) concurrency limit.
 * @param {object} o
 * @param {() => number|Promise<number>} o.limit   max simultaneous workers, re-read each time a slot may open
 * @param {(item: any) => Promise<any>} o.worker   never rejects the queue: errors are swallowed after onError
 * @param {() => void} [o.onChange]                called whenever the waiting list changes (positions shift)
 */
function createQueue({ limit, worker, onChange = () => {}, onError = () => {} }) {
    const waiting = [];
    let running = 0;
    let pumping = false;

    const pump = async () => {
        if (pumping) return;
        pumping = true;
        try {
            for (;;) {
                if (!waiting.length) break;
                let max = 1;
                try { max = Math.max(1, parseInt(await limit(), 10) || 1); } catch (_) { max = 1; }
                if (running >= max || !waiting.length) break;
                const item = waiting.shift();
                running++;
                onChange();
                Promise.resolve().then(() => worker(item)).catch(onError).finally(() => { running--; pump(); });
            }
        } finally { pumping = false; }
    };

    return {
        push(item) { waiting.push(item); onChange(); pump(); },
        waiting: () => waiting.slice(),
        get running() { return running; },
        get size() { return waiting.length; },
    };
}

module.exports = { createQueue };
