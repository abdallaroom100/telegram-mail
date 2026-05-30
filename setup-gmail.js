import fs from 'fs/promises';
import path from 'path';
import { authenticate } from '@google-cloud/local-auth';

const SCOPES = ['https://www.googleapis.com/auth/gmail.readonly'];

const TOKEN_PATH = path.join(process.cwd(), 'token.json');
const CREDENTIALS_PATH = path.join(process.cwd(), 'credentials.json');

async function main() {
  const client = await authenticate({
    scopes: SCOPES,
    keyfilePath: CREDENTIALS_PATH,
  });

  await client.getAccessToken();

  const content = await fs.readFile(CREDENTIALS_PATH, 'utf8');
  const keys = JSON.parse(content);
  const key = keys.installed || keys.web;

  if (!client.credentials.refresh_token) {
    console.log('مفيش refresh_token اتولد.');
    console.log('امسح token.json لو موجود، واحذف صلاحية التطبيق من Google Account Permissions، وجرب تاني.');
    return;
  }

  const payload = {
    type: 'authorized_user',
    client_id: key.client_id,
    client_secret: key.client_secret,
    refresh_token: client.credentials.refresh_token,
  };

  await fs.writeFile(TOKEN_PATH, JSON.stringify(payload, null, 2));

  console.log('تم إنشاء token.json بنجاح.');
}

main().catch(console.error);