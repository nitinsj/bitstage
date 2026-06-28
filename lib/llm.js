/**
 * lib/llm.js — LM Studio API client.
 *
 * LM Studio exposes an OpenAI-compatible REST API at /v1/chat/completions
 * AND its own simpler endpoint at /api/v1/chat.
 * We use /v1/chat/completions (standard) for maximum compatibility.
 */
const config = require('../config');

const DEFAULT_TIMEOUT = config.lmStudio.timeoutMs;

/**
 * Low-level fetch with timeout.
 */
async function fetchWithTimeout(url, options, timeoutMs = DEFAULT_TIMEOUT) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetch(url, { ...options, signal: controller.signal });
        clearTimeout(timer);
        return res;
    } catch (err) {
        clearTimeout(timer);
        if (err.name === 'AbortError') {
            throw new Error(`LLM call timed out after ${timeoutMs / 1000}s. Is LM Studio running with the local server enabled?`);
        }
        throw err;
    }
}

/**
 * Check if LM Studio is reachable.
 * Call this before starting the pipeline to give a clear error early.
 */
async function checkConnection() {
    try {
        const url = `${config.lmStudio.host}/api/v1/models`;
        const res = await fetchWithTimeout(url, {}, 5000);
        if (res.ok) {
            const data = await res.json();
            const models = data.models || [];
            const loaded = models
                .filter(m => m.loaded_instances && m.loaded_instances.length > 0)
                .map(m => m.key || (m.loaded_instances[0] && m.loaded_instances[0].id));
            return { ok: true, models: loaded.filter(Boolean), fallback: false };
        }
    } catch (err) {
        // Fall back to /v1/models
    }

    const fallbackUrl = `${config.lmStudio.host}/v1/models`;
    try {
        const res = await fetchWithTimeout(fallbackUrl, {}, 5000);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const models = data.data || [];
        return { ok: true, models: models.map(m => m.id), fallback: true };
    } catch (err) {
        return { ok: false, error: err.message };
    }
}

/**
 * Main LLM call — OpenAI /v1/chat/completions format.
 *
 * @param {string} systemPrompt  — Sets the model's role and output rules
 * @param {string} userPrompt    — The actual generation request
 * @param {object} opts          — Optional overrides (model, temperature, max_tokens)
 * @returns {string}             — The raw text response from the model
 */
async function call(systemPrompt, userPrompt, opts = {}) {
    const model = opts.model || config.lmStudio.model;
    const url = `${config.lmStudio.host}/v1/chat/completions`;

    const body = {
        model,
        messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user',   content: userPrompt },
        ],
        temperature: opts.temperature ?? 0.7,
        max_tokens:  opts.max_tokens  ?? 8192,
        stream:      false,
    };

    let res;
    try {
        res = await fetchWithTimeout(url, {
            method:  'POST',
            headers: { 'Content-Type': 'application/json' },
            body:    JSON.stringify(body),
        });
    } catch (err) {
        throw new Error(`LM Studio request failed: ${err.message}\n  → Make sure LM Studio is open and the local server is running (port 1234).`);
    }

    if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`LM Studio returned HTTP ${res.status}: ${text}`);
    }

    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content;

    if (typeof content !== 'string') {
        throw new Error(`Unexpected LM Studio response shape: ${JSON.stringify(data).slice(0, 300)}`);
    }

    return content.trim();
}

/**
 * Convenience: call expecting JSON output.
 * Strips markdown fences (```json ... ```) the model often wraps output in,
 * then parses and returns the object.
 */
async function callJSON(systemPrompt, userPrompt, opts = {}) {
    const raw = await call(systemPrompt, userPrompt, opts);
    return parseJSON(raw);
}

/**
 * Strip markdown code fences and parse JSON robustly.
 * Handles ```json ... ```, ``` ... ```, and bare JSON.
 */
function parseJSON(text) {
    // Strip fences
    let clean = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim();

    // Find the first { or [ to handle preamble text
    const firstBrace = clean.search(/[\[{]/);
    if (firstBrace > 0) clean = clean.slice(firstBrace);

    // Find matching closing brace/bracket
    const lastBrace = Math.max(clean.lastIndexOf('}'), clean.lastIndexOf(']'));
    if (lastBrace !== -1) clean = clean.slice(0, lastBrace + 1);

    try {
        return JSON.parse(clean);
    } catch (err) {
        throw new Error(`LLM returned invalid JSON:\n${clean.slice(0, 500)}\n\nParse error: ${err.message}`);
    }
}

module.exports = { call, callJSON, checkConnection, parseJSON };
