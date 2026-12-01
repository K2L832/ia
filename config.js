module.exports = {
    PREFIX: '*',
    PORT: Number(process.env.PORT) || 3001,
    AI_API_URL: (process.env.AI_API_URL || 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions').trim(),
    AI_API_KEY: (process.env.AI_API_KEY || '').trim(),
    AI_MODEL: (process.env.AI_MODEL || 'gemini-2.5-flash').trim(),
    MAX_HISTORY_TURNS: 16,
    SESSION_TTL_MS: 20 * 60 * 1000,
    MAX_DISCORD_MSG_LEN: 1900
};
