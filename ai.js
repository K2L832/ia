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
        const fresh = {
            messages: [],
            updatedAt: now
        };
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

function sanitizeUrl(rawUrl) {
    const cleaned = String(rawUrl || '').trim();
    const mdMatch = cleaned.match(/\[([^\]]+)\]\(([^)]+)\)/);
    const candidate = mdMatch ? mdMatch[2].trim() : cleaned;
    return new URL(candidate).toString();
}

async function callChatCompletion(url, apiKey, model, messages) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);

    try {
        const res = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${apiKey}`
            },
            body: JSON.stringify({
                model,
                messages,
                temperature: 0.65
            }),
            signal: controller.signal
        });

        const rawBody = await res.text().catch(() => '');
        let parsed = null;
        try {
            parsed = rawBody ? JSON.parse(rawBody) : null;
        } catch (_) {
            parsed = null;
        }

        if (!res.ok) {
            const apiMsg =
                parsed?.error?.message ||
                parsed?.message ||
                rawBody.slice(0, 240) ||
                'Réponse vide';
            const err = new Error(`HTTP ${res.status} (${model}) : ${apiMsg}`);
            err.status = res.status;
            throw err;
        }

        const reply = parsed?.choices?.[0]?.message?.content?.trim();
        if (!reply) {
            throw new Error('Réponse vide reçue de l’API IA.');
        }
        return reply;
    } finally {
        clearTimeout(timeout);
    }
}

async function generateReply(channelId, userId, userText) {
    if (!AI_API_KEY) {
        return 'Clé API manquante : ajoute `AI_API_KEY` (et optionnellement `AI_API_URL` / `AI_MODEL`) dans tes variables d’environnement.';
    }

    const session = getOrCreateSession(channelId, userId);
    session.messages.push({ role: 'user', content: userText });

    if (session.messages.length > MAX_HISTORY_TURNS * 2) {
        session.messages = session.messages.slice(-MAX_HISTORY_TURNS * 2);
    }

    const fullMessages = [
        { role: 'system', content: SYSTEM_PROMPT },
        ...session.messages
    ];

    try {
        const endpoint = sanitizeUrl(AI_API_URL);
        const modelsToTry = [...new Set([AI_MODEL, 'gemini-2.5-flash', 'gemini-2.0-flash'].filter(Boolean))];

        let lastError = null;
        for (const modelName of modelsToTry) {
            try {
                const reply = await callChatCompletion(endpoint, AI_API_KEY, modelName, fullMessages);
                session.messages.push({ role: 'assistant', content: reply });
                session.updatedAt = Date.now();
                return reply;
            } catch (err) {
                lastError = err;
                if (err.status !== 404) {
                    throw err;
                }
            }
        }

        throw lastError || new Error('Aucun modèle disponible.');
    } catch (err) {
        session.messages.pop();
        console.error('[AI] Erreur génération :', err.message);
        return `Erreur IA : ${err.message}`;
    }
}

module.exports = {
    generateReply,
    resetSession
};
