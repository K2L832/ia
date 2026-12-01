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

async function callGemini(apiKey, model, history, timeoutMs = 15000) {
    const cleanModel = String(model || 'gemini-3.8-flash').replace(/^models\//, '').trim();
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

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
                    temperature: 0.65,
                    maxOutputTokens: 400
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
            const msg = data?.error?.message || rawText.slice(0, 180) || 'Erreur API';
            const err = new Error(`HTTP ${res.status}: ${msg}`);
            err.status = res.status;
            throw err;
        }

        const text = data?.candidates?.[0]?.content?.parts
            ?.map((p) => p?.text || '')
            .join('')
            .trim();

        if (!text) {
            throw new Error('Réponse vide');
        }

        return text;
    } finally {
        clearTimeout(timer);
    }
}

async function generateReply(channelId, userId, userText) {
    if (!AI_API_KEY) {
        return 'Clé API manquante : ajoute `AI_API_KEY` dans tes variables d’environnement.';
    }

    const session = getOrCreateSession(channelId, userId);
    const snapshot = session.messages.slice(-(MAX_HISTORY_TURNS * 2));
    const candidateHistory = [...snapshot, { role: 'user', content: userText }];

    try {
        const reply = await callGemini(AI_API_KEY, AI_MODEL || 'gemini-3.8-flash', candidateHistory, 15000);
        session.messages = [...candidateHistory, { role: 'assistant', content: reply }].slice(
            -(MAX_HISTORY_TURNS * 2)
        );
        session.updatedAt = Date.now();
        return reply;
    } catch (err) {
        console.error('[AI] Erreur :', err.message);
        session.updatedAt = Date.now();
        if (err.name === 'AbortError') {
            return 'L’API a mis trop de temps à répondre, réessaie dans un instant.';
        }
        if (err.status === 503 || err.status === 429) {
            return 'Le modèle est momentanément surchargé, renvoie ton message dans quelques secondes.';
        }
        return 'Impossible de joindre l’IA pour le moment, réessaie dans un instant.';
    }
}

module.exports = {
    generateReply,
    resetSession
};
