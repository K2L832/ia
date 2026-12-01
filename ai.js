const { AI_API_KEY, AI_MODEL, MAX_HISTORY_TURNS, SESSION_TTL_MS } = require('./config');
const { SYSTEM_PROMPT } = require('./prompt');

const sessions = new Map();

function getSessionKey(channelId, userId) {
    return `${channelId}:${userId}`;
}

function getOrCreateSession(channelId, userId) {
    const key = getSessionKey(channelId, userId);
    const now = Date.now();
    const existing = sessions.get(key);

    if (!existing || now - existing.updatedAt > SESSION_TTL_MS) {
        const fresh = { messages: [], updatedAt: now };
        sessions.set(key, fresh);
        return fresh;
    }

    existing.updatedAt = now;
    return existing;
}

function resetSession(channelId, userId) {
    sessions.delete(getSessionKey(channelId, userId));
}

function pruneExpiredSessions() {
    const now = Date.now();
    for (const [key, sess] of sessions.entries()) {
        if (!sess || now - sess.updatedAt > SESSION_TTL_MS) {
            sessions.delete(key);
        }
    }
}

setInterval(pruneExpiredSessions, 60 * 1000).unref();

function buildContents(history) {
    return history.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }]
    }));
}

async function callGeminiFast(apiKey, model, history) {
    const cleanModel = String(model || 'gemini-3.8-flash').replace(/^models\//, '').trim();
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60000);

    try {
        const res = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                systemInstruction: {
                    parts: [{ text: `${SYSTEM_PROMPT}\nRéponds de façon directe, naturelle et rapide.` }]
                },
                contents: buildContents(history),
                generationConfig: {
                    temperature: 0.65,
                    maxOutputTokens: 600
                }
            }),
            signal: controller.signal
        });

        const rawText = await res.text().catch(() => '');
        let data = null;
        try {
            data = rawText ? JSON.parse(rawText) : null;
        } catch (_) {
            data = null;
        }

        if (!res.ok) {
            const msg = data?.error?.message || rawText.slice(0, 240) || 'Réponse vide';
            throw new Error(`HTTP ${res.status} (${cleanModel}) : ${msg}`);
        }

        const reply = data?.candidates?.[0]?.content?.parts
            ?.map((p) => p?.text || '')
            .join('')
            .trim();

        if (!reply) {
            throw new Error('Réponse vide reçue de Gemini.');
        }

        return reply;
    } finally {
        clearTimeout(timeout);
    }
}

async function generateReply(channelId, userId, userText) {
    if (!AI_API_KEY) {
        return 'Clé API manquante : ajoute `AI_API_KEY` dans tes variables Render.';
    }

    const session = getOrCreateSession(channelId, userId);
    session.messages.push({ role: 'user', content: userText });

    if (session.messages.length > MAX_HISTORY_TURNS * 2) {
        session.messages = session.messages.slice(-MAX_HISTORY_TURNS * 2);
    }

    try {
        const reply = await callGeminiFast(AI_API_KEY, AI_MODEL, session.messages);
        session.messages.push({ role: 'assistant', content: reply });
        session.updatedAt = Date.now();
        return reply;
    } catch (err) {
        session.messages.pop();
        console.error('[AI] Erreur génération :', err.message);
        if (err.name === 'AbortError') {
            return 'La réponse a pris trop de temps côté API, réessaie dans quelques secondes.';
        }
        return `Erreur IA : ${err.message}`;
    }
}

module.exports = {
    generateReply,
    resetSession
};
