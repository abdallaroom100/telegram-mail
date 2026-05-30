import 'dotenv/config';
import fs from 'fs/promises';
import path from 'path';
import { google } from 'googleapis';
import { Telegraf } from 'telegraf';

const SCOPES = ['https://www.googleapis.com/auth/gmail.readonly'];

const TOKEN_PATH = path.join(process.cwd(), 'token.json');
const CREDENTIALS_PATH = path.join(process.cwd(), 'credentials.json');

const bot = new Telegraf(process.env.TELEGRAM_BOT_TOKEN);

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

async function loadSavedCredentialsIfExist() {
  try {
    if (process.env.GMAIL_TOKEN_JSON) {
      return google.auth.fromJSON(JSON.parse(process.env.GMAIL_TOKEN_JSON));
    }

    const content = await fs.readFile(TOKEN_PATH, 'utf8');
    const credentials = JSON.parse(content);

    if (!credentials.refresh_token) {
      throw new Error('token.json لا يحتوي على refresh_token');
    }

    return google.auth.fromJSON(credentials);
  } catch {
    return null;
  }
}

async function authorizeGmail() {
  const client = await loadSavedCredentialsIfExist();

  if (!client) {
    throw new Error('token.json مش موجود أو مش صالح. شغل setup-gmail.js الأول.');
  }

  await client.getAccessToken();
  return client;
}

function decodeBase64Url(data = '') {
  const normalized = data.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(normalized, 'base64').toString('utf8');
}

function stripHtml(html = '') {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractBodyFromPayload(payload) {
  let plainText = '';
  let htmlText = '';

  function walk(part) {
    if (!part) return;

    const mimeType = part.mimeType;
    const bodyData = part.body?.data;

    if (bodyData) {
      const decoded = decodeBase64Url(bodyData);

      if (mimeType === 'text/plain') {
        plainText += decoded + '\n';
      }

      if (mimeType === 'text/html') {
        htmlText += decoded + '\n';
      }
    }

    if (part.parts?.length) {
      for (const child of part.parts) {
        walk(child);
      }
    }
  }

  walk(payload);

  if (plainText.trim()) {
    return plainText.trim();
  }

  if (htmlText.trim()) {
    return stripHtml(htmlText);
  }

  return '';
}

function cleanBodyText(body = '') {
  return body
    .replace(/\u200B/g, '')
    .replace(/\u200C/g, '')
    .replace(/\u200D/g, '')
    .replace(/\uFEFF/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractVerificationCode(body = '') {
  const text = cleanBodyText(body);

  const patterns = [
    /verification code is[:\s]+([A-Z0-9]{4,10})/i,
    /your verification code[:\s]+([A-Z0-9]{4,10})/i,
    /security code is[:\s]+([A-Z0-9]{4,10})/i,
    /your security code[:\s]+([A-Z0-9]{4,10})/i,
    /confirmation code is[:\s]+([A-Z0-9]{4,10})/i,
    /your confirmation code[:\s]+([A-Z0-9]{4,10})/i,
    /login code is[:\s]+([A-Z0-9]{4,10})/i,
    /your login code[:\s]+([A-Z0-9]{4,10})/i,
    /code is[:\s]+([A-Z0-9]{4,10})/i,
    /otp[:\s]+([A-Z0-9]{4,10})/i,
    /رمز التحقق[:\s]+([A-Z0-9]{4,10})/i,
    /كود التحقق[:\s]+([A-Z0-9]{4,10})/i,
    /رمز الأمان[:\s]+([A-Z0-9]{4,10})/i,
    /كود الأمان[:\s]+([A-Z0-9]{4,10})/i,
  ];

  for (const pattern of patterns) {
    const match = text.match(pattern);

    if (match?.[1]) {
      return match[1];
    }
  }

  const sixDigitCode = text.match(/\b\d{6}\b/);
  if (sixDigitCode?.[0]) {
    return sixDigitCode[0];
  }

  const numericCode = text.match(/\b\d{4,8}\b/);
  if (numericCode?.[0]) {
    return numericCode[0];
  }

  return null;
}

function getHeader(headers = [], name) {
  const header = headers.find(
    (item) => item.name.toLowerCase() === name.toLowerCase()
  );

  return header?.value || '';
}

async function findLatestMessage(gmail, email) {
  const searchQueries = [
    `to:${email}`,
    `deliveredto:${email}`,
    `"${email}"`,
    `from:${email}`,
  ];

  for (const q of searchQueries) {
    const listResponse = await gmail.users.messages.list({
      userId: 'me',
      maxResults: 1,
      q,
    });

    const messages = listResponse.data.messages || [];

    if (messages.length > 0) {
      return {
        message: messages[0],
        query: q,
      };
    }
  }

  return null;
}

async function getLatestCodeForEmail(email) {
  const auth = await authorizeGmail();

  const gmail = google.gmail({
    version: 'v1',
    auth,
  });

  const foundMessage = await findLatestMessage(gmail, email);

  if (!foundMessage) {
    return {
      found: false,
      hasCode: false,
      code: null,
      body: '',
    };
  }

  const emailResponse = await gmail.users.messages.get({
    userId: 'me',
    id: foundMessage.message.id,
    format: 'full',
  });

  const payload = emailResponse.data.payload;
  const headers = payload?.headers || [];

  const body = extractBodyFromPayload(payload);
  const code = extractVerificationCode(body);

  return {
    found: true,
    hasCode: Boolean(code),
    code,
    body,
    from: getHeader(headers, 'From'),
    to: getHeader(headers, 'To'),
    subject: getHeader(headers, 'Subject'),
    date: getHeader(headers, 'Date'),
  };
}

bot.start((ctx) => {
  ctx.reply(
    'ابعتلي الإيميل اللي عايز أجيب منه آخر كود.\n\nمثال:\n *****@bot.alqawan.com'
  );
});

bot.on('text', async (ctx) => {
  const email = ctx.message.text.trim();

  console.log('CHAT ID:', ctx.chat.id);

  if (
    process.env.TELEGRAM_ALLOWED_CHAT_ID &&
    String(ctx.chat.id) !== String(process.env.TELEGRAM_ALLOWED_CHAT_ID)
  ) {
    return ctx.reply('غير مسموح لك باستخدام هذا البوت.');
  }

  if (!isValidEmail(email)) {
    return ctx.reply('ابعت إيميل صحيح، مثال:\nclient@example.com');
  }

  try {
    const result = await getLatestCodeForEmail(email);

    if (!result.found) {
      return ctx.reply(`مفيش رسايل لقيتها تخص:\n${email}`);
    }

    if (!result.hasCode) {
      return ctx.reply('آخر رسالة لا تحتوي على كود');
    }

    return ctx.reply(result.code);
  } catch (error) {
    console.error(error);
    return ctx.reply('حصل خطأ وأنا بجيب الكود. راجع الـ terminal.');
  }
});

bot.launch();

console.log('Telegram bot is running...');

process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));