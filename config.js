module.exports = {
    PREFIX: '*',
    PORT: Number(process.env.PORT) || 3001,
    AI_API_URL: process.env.AI_API_URL || 'https://api.openai.com/v1/chat/completions',
    AI_API_KEY: process.env.AI_API_KEY || '',
    AI_MODEL: process.env.AI_MODEL || 'gpt-4.1-mini',
    MAX_HISTORY_TURNS: 16,
    SESSION_TTL_MS: 20 * 60 * 1000,
    MAX_DISCORD_MSG_LEN: 1900
};

