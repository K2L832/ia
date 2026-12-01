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

async function generateReply(channelId, userId, userText) {
    if (!AI_API_KEY) {
        return 'Clé API manquante : ajoute `AI_API_KEY` (et optionnellement `AI_API_URL` / `AI_MODEL`) dans tes variables d’environnement.';
    }

    const session = getOrCreateSession(channelId, userId);
    session.messages.push({ role: 'user', content: userText });

    if (session.messages.length > MAX_HISTORY_TURNS * 2) {
        session.messages = session.messages.slice(-MAX_HISTORY_TURNS * 2);
    }

    const payload = {
        model: AI_MODEL,
        messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            ...session.messages
        ],
        temperature: 0.65
    };

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);

    try {
        const res = await fetch(AI_API_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${AI_API_KEY}`
            },
            body: JSON.stringify(payload),
            signal: controller.signal
        });

        if (!res.ok) {
            const errText = await res.text().catch(() => '');
            throw new Error(`HTTP ${res.status} - ${errText.slice(0, 200)}`);
        }

        const data = await res.json();
        const reply = data?.choices?.[0]?.message?.content?.trim();
        if (!reply) {
            throw new Error('Réponse vide reçue de l’API IA.');
        }

        session.messages.push({ role: 'assistant', content: reply });
        session.updatedAt = Date.now();
        return reply;
    } catch (err) {
        session.messages.pop();
        console.error('[AI] Erreur génération :', err.message);
        return `Erreur temporaire côté IA (${err.message}). Réessaie dans un instant.`;
    } finally {
        clearTimeout(timeout);
    }
}

module.exports = {
    generateReply,
    resetSession
};

