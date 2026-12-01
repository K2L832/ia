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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function requestModel(apiKey, model, history, timeoutMs = 8000) {
    const cleanModel = String(model || '').replace(/^models\//, '').trim();
    if (!cleanModel) {
        throw new Error('Modèle vide');
    }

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
                    maxOutputTokens: 450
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

function getFallbackReply(userText) {
    const clean = String(userText || '').trim();
    const shortPreview = clean.length > 80 ? `${clean.slice(0, 80)}...` : clean;
    return [
        '**Petit contretemps côté serveur IA** — la demande est saturée à l’instant.',
        shortPreview ? `• Message reçu : *"${shortPreview}"*` : null,
        '• Renvoie ton message dans 2–3 secondes pour que je te réponde proprement.'
    ]
        .filter(Boolean)
        .join('\n');
}

async function generateReply(channelId, userId, userText) {
    if (!AI_API_KEY) {
        return '**Configuration incomplète**\n• Ajoute la variable `AI_API_KEY` sur Render pour activer l’IA.';
    }

    const session = getOrCreateSession(channelId, userId);
    const snapshot = session.messages.slice(-(MAX_HISTORY_TURNS * 2));
    const candidateHistory = [...snapshot, { role: 'user', content: userText }];

    // Ordre de priorité : modèle configuré en env, puis alternatives rapides
    const models = [
        ...new Set(
            [
                AI_MODEL,
                'gemini-3.8-flash',
                'gemini-2.5-flash-lite',
                'gemini-2.0-flash-lite'
            ]
                .map((m) => String(m || '').trim())
                .filter(Boolean)
        )
    ];

    for (let i = 0; i < models.length; i++) {
        const modelName = models[i];
        try {
            const reply = await requestModel(AI_API_KEY, modelName, candidateHistory, 8500);
            session.messages = [...candidateHistory, { role: 'assistant', content: reply }].slice(
                -(MAX_HISTORY_TURNS * 2)
            );
            session.updatedAt = Date.now();
            return reply;
        } catch (err) {
            console.warn(`[AI] Échec sur ${modelName} :`, err.message);
            // Sur surcharge/limite/404/timeout, on passe vite au modèle suivant
            if (i < models.length - 1 && (err.status === 503 || err.status === 429 || err.status === 404 || err.name === 'AbortError')) {
                await sleep(250);
                continue;
            }
            if (i < models.length - 1) {
                continue;
            }
        }
    }

    // Aucun message d'erreur technique ajouté à l'historique
    session.updatedAt = Date.now();
    return getFallbackReply(userText);
}

module.exports = {
    generateReply,
    resetSession
};
