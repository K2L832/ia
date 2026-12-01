const { AI_API_URL, AI_API_KEY, AI_MODEL, MAX_HISTORY_TURNS, SESSION_TTL_MS } = require('./config');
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

async function callGeminiNative(apiKey, model, history) {
    const modelsToTry = [...new Set([AI_MODEL, 'gemini-3.8-flash', 'gemini-2.5-flash'].filter(Boolean))];

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);

    try {
        const res = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                systemInstruction: {
                    parts: [{ text: SYSTEM_PROMPT }]
                },
                contents: buildContents(history),
                generationConfig: {
                    temperature: 0.65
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
            const err = new Error(`HTTP ${res.status} (${cleanModel}) : ${msg}`);
            err.status = res.status;
            throw err;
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

    const modelsToTry = [...new Set([AI_MODEL, 'gemini-2.5-flash', 'gemini-2.0-flash'].filter(Boolean))];
    let lastError = null;

    for (const modelName of modelsToTry) {
        try {
            const reply = await callGeminiNative(AI_API_KEY, modelName, session.messages);
            session.messages.push({ role: 'assistant', content: reply });
            session.updatedAt = Date.now();
            return reply;
        } catch (err) {
            lastError = err;
            if (err.status !== 404) {
                session.messages.pop();
                console.error('[AI] Erreur génération :', err.message);
                return `Erreur IA : ${err.message}`;
            }
        }
    }

    session.messages.pop();
    console.error('[AI] Erreur génération :', lastError?.message);
    return `Erreur IA : ${lastError?.message || 'Aucun modèle disponible.'}`;
}

module.exports = {
    generateReply,
    resetSession
};
