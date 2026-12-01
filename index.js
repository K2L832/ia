const http = require('http');
const { Client, GatewayIntentBits } = require('discord.js');
const { PREFIX, PORT, MAX_DISCORD_MSG_LEN } = require('./config');
const { generateReply, resetSession } = require('./ai');

http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Kyuro AI Bot OK\n');
}).listen(PORT, '0.0.0.0', () => {
    console.log(`[HTTP] Serveur actif sur le port ${PORT}`);
});

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent
    ]
});

const botReplies = new Map();
const userActiveConv = new Map();
const busyUsers = new Set();

function splitDiscordMessage(text, limit = MAX_DISCORD_MSG_LEN) {
    const clean = String(text || '').trim();
    if (!clean) return ['Réponse vide.'];
    if (clean.length <= limit) return [clean];

    const chunks = [];
    let current = '';
    for (const line of clean.split('\n')) {
        if ((current + (current ? '\n' : '') + line).length > limit) {
            if (current) chunks.push(current);
            if (line.length > limit) {
                for (let i = 0; i < line.length; i += limit) {
                    chunks.push(line.slice(i, i + limit));
                }
                current = '';
            } else {
                current = line;
            }
        } else {
            current += (current ? '\n' : '') + line;
        }
    }
    if (current) chunks.push(current);
    return chunks;
}

function stripBotMention(content, botId) {
    return content.replace(new RegExp(`<@!?${botId}>`, 'g'), '').trim();
}

async function sendConversationReply(message, replyText) {
    const chunks = splitDiscordMessage(replyText);
    let lastSent = null;

    for (let i = 0; i < chunks.length; i++) {
        if (i === 0) {
            lastSent = await message.reply({ content: chunks[i], allowedMentions: { parse: [] } });
        } else {
            lastSent = await message.channel.send({ content: chunks[i], allowedMentions: { parse: [] } });
        }
        if (lastSent) {
            botReplies.set(lastSent.id, message.author.id);
            setTimeout(() => botReplies.delete(lastSent.id), 30 * 60 * 1000).unref();
        }
    }

    if (lastSent) {
        userActiveConv.set(`${message.channel.id}:${message.author.id}`, {
            lastBotMsgId: lastSent.id,
            expiresAt: Date.now() + 15 * 60 * 1000
        });
    }
}

client.on('messageCreate', async (message) => {
    try {
        if (!message.author || message.author.bot || !client.user) return;

        const botId = client.user.id;
        const isMentioned = message.mentions.users.has(botId);
        const repliedToId = message.reference?.messageId || null;
        const isReplyToBot = Boolean(repliedToId && botReplies.get(repliedToId) === message.author.id);

        const activeKey = `${message.channel.id}:${message.author.id}`;
        const activeConv = userActiveConv.get(activeKey);
        const isInActiveFollowup = Boolean(
            activeConv &&
            Date.now() < activeConv.expiresAt &&
            !message.content.startsWith(PREFIX) &&
            !isMentioned &&
            !repliedToId
        );

        const isPrefixAsk = message.content.toLowerCase().startsWith(`${PREFIX}ask `);
        const isPrefixReset = message.content.toLowerCase().trim() === `${PREFIX}reset`;

        if (isPrefixReset) {
            resetSession(message.channel.id, message.author.id);
            userActiveConv.delete(activeKey);
            await message.reply({ content: 'Conversation réinitialisée.', allowedMentions: { parse: [] } });
            return;
        }

        let promptText = '';
        if (isMentioned) {
            promptText = stripBotMention(message.content, botId);
        } else if (isReplyToBot) {
            promptText = message.content.trim();
        } else if (isPrefixAsk) {
            promptText = message.content.slice((`${PREFIX}ask `).length).trim();
        } else if (isInActiveFollowup) {
            promptText = message.content.trim();
        } else {
            return;
        }

        if (!promptText) {
            await message.reply({ content: 'Écris ton message après le ping pour lancer la conversation.', allowedMentions: { parse: [] } });
            return;
        }

        if (busyUsers.has(message.author.id)) {
            await message.reply({ content: 'Je termine déjà ta réponse précédente, attends 2 secondes.', allowedMentions: { parse: [] } });
            return;
        }

        busyUsers.add(message.author.id);
        try {
            await message.channel.sendTyping().catch(() => {});
            const answer = await generateReply(message.channel.id, message.author.id, promptText);
            await sendConversationReply(message, answer);
        } finally {
            busyUsers.delete(message.author.id);
        }
    } catch (err) {
        console.error('[MessageCreate] Erreur :', err.message);
    }
});

process.on('unhandledRejection', (reason) => {
    console.error('[Process] Unhandled Rejection :', reason);
});

process.on('uncaughtException', (err) => {
    console.error('[Process] Uncaught Exception :', err.message);
});

client.once('clientReady', () => {
    console.log(`[Bot] IA prête : ${client.user.tag}`);
});

client.login(process.env.DISCORD_TOKEN).catch((err) => {
    console.error('[Login] Échec connexion :', err.message);
});

