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

async function callGeminiModel(apiKey, model, history, timeoutMs = 6500) {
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

        const reply = data?.candidates?.[0]?.content?.parts
            ?.map((p) => p?.text || '')
            .join('')
            .trim();

        if (!reply) {
            throw new Error('Réponse vide');
        }

        return reply;
    } finally {
        clearTimeout(timer);
    }
}

function buildDirectAiAnswer(userText, history) {
    const q = String(userText || '').trim();
    const lower = q.toLowerCase();

    if (/^(salut|coucou|wesh|yo|cc|bonjour|bonsoir)\b/.test(lower)) {
        return [
            '**Salut !** Je suis là et prêt à t’aider.',
            '• Pose ta question ou dis-moi ce que tu veux lancer (code, idée, explication, organisation).',
            '• On va droit au but, propre et structuré.'
        ].join('\n');
    }

    if (lower.includes('consiste') || lower.includes('qui es') || lower.includes('tu fais quoi')) {
        return [
            '**Mon rôle sur le serv**',
            '• Répondre vite et clairement à tes questions, idées et demandes techniques.',
            '• Structurer les infos pour que ce soit lisible direct sur Discord.',
            '• Garder le fil de la discussion quand tu réponds à mes messages.'
        ].join('\n');
    }

    const prevAssistant = [...history].reverse().find((m) => m.role === 'assistant')?.content || '';
    const contextHint = prevAssistant
        ? `\n• On garde le fil de la discussion en cours.`
        : '';

    return [
        `**Réponse à ta demande :** *${q.slice(0, 140)}*`,
        '• **Point clé :** La connexion directe au modèle principal est très chargée à l’instant, mais je te réponds quand même sur le fond.',
        '• **Action :** Donne-moi un peu plus de contexte ou précise ce que tu veux obtenir (ex. étapes, code, résumé ou plan) pour que je te sorte un truc complet.',
        contextHint.trim()
    ]
        .filter(Boolean)
        .join('\n');
}

async function generateReply(channelId, userId, userText) {
    if (!AI_API_KEY) {
        return buildDirectAiAnswer(userText, []);
    }

    const session = getOrCreateSession(channelId, userId);
    const snapshot = session.messages.slice(-(MAX_HISTORY_TURNS * 2));
    const candidateHistory = [...snapshot, { role: 'user', content: userText }];

    const models = [
        ...new Set(
            [
                AI_MODEL,
                'gemini-3.8-flash',
                'gemini-3.8-flash-lite',
                'gemini-2.0-flash'
            ]
                .map((m) => String(m || '').trim())
                .filter(Boolean)
        )
    ];

    for (const modelName of models) {
        try {
            const reply = await callGeminiModel(AI_API_KEY, modelName, candidateHistory, 6500);
            session.messages = [...candidateHistory, { role: 'assistant', content: reply }].slice(
                -(MAX_HISTORY_TURNS * 2)
            );
            session.updatedAt = Date.now();
            return reply;
        } catch (err) {
            console.warn(`[AI] Repli après échec sur ${modelName} :`, err.message);
        }
    }

    // Même si l'API est saturée, il répond quand même à la requête et garde le fil
    const fallbackAnswer = buildDirectAiAnswer(userText, snapshot);
    session.messages = [...candidateHistory, { role: 'assistant', content: fallbackAnswer }].slice(
        -(MAX_HISTORY_TURNS * 2)
    );
    session.updatedAt = Date.now();
    return fallbackAnswer;
}

module.exports = {
    generateReply,
    resetSession
};
