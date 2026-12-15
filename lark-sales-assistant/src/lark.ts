import * as lark from '@larksuiteoapi/node-sdk';
import { config } from './config.js';

const domain = config.larkDomain === 'feishu' ? lark.Domain.Feishu : lark.Domain.Lark;

export const larkClient = new lark.Client({
  appId: config.larkAppId,
  appSecret: config.larkAppSecret,
  domain,
});

export const wsClient = new lark.WSClient({
  appId: config.larkAppId,
  appSecret: config.larkAppSecret,
  domain,
  loggerLevel: lark.LoggerLevel.info,
});

export { lark };

/** One message from the group, flattened to what the bot needs. */
export interface ChatMessage {
  messageId: string;
  senderId: string;
  senderType: string; // 'user' | 'app'
  msgType: string; // 'text' | 'post' | 'image' | ...
  text: string; // plain text we could extract
  imageKeys: string[]; // image_key values (for screenshots)
  createTime: number; // ms
}

/** Pull plain text and image keys out of Lark's message content JSON. */
export function parseContent(msgType: string, rawContent: string): { text: string; imageKeys: string[] } {
  let content: any;
  try {
    content = JSON.parse(rawContent);
  } catch {
    return { text: '', imageKeys: [] };
  }

  if (msgType === 'text') return { text: content.text ?? '', imageKeys: [] };
  if (msgType === 'image') return { text: '', imageKeys: content.image_key ? [content.image_key] : [] };

  if (msgType === 'post') {
    // Rich text: content.content is an array of paragraphs, each an array of elements.
    const body = content.content ?? content?.[Object.keys(content)[0]]?.content ?? [];
    const texts: string[] = [];
    const images: string[] = [];
    for (const para of body) {
      for (const el of para ?? []) {
        if (el.tag === 'text' || el.tag === 'a') texts.push(el.text ?? '');
        if (el.tag === 'img' && el.image_key) images.push(el.image_key);
      }
    }
    const title = content.title ? `${content.title}\n` : '';
    return { text: title + texts.join(''), imageKeys: images };
  }

  return { text: `[${msgType} message]`, imageKeys: [] };
}

/** Read the most recent N messages of a group, oldest first. Needs the "read all group messages" scope. */
export async function fetchRecentMessages(chatId: string, count: number): Promise<ChatMessage[]> {
  const res = await larkClient.im.message.list({
    params: {
      container_id_type: 'chat',
      container_id: chatId,
      sort_type: 'ByCreateTimeDesc',
      page_size: count,
    },
  });

  const items = res.data?.items ?? [];
  return items
    .map((m) => {
      const { text, imageKeys } = parseContent(m.msg_type ?? '', m.body?.content ?? '');
      return {
        messageId: m.message_id ?? '',
        senderId: m.sender?.id ?? '',
        senderType: m.sender?.sender_type ?? '',
        msgType: m.msg_type ?? '',
        text,
        imageKeys,
        createTime: Number(m.create_time ?? 0),
      };
    })
    .reverse();
}

/** Download an image from a message as base64 (for Claude to read screenshots). */
export async function downloadImage(messageId: string, imageKey: string): Promise<{ data: string; mediaType: string } | null> {
  try {
    const res: any = await larkClient.im.messageResource.get({
      path: { message_id: messageId, file_key: imageKey },
      params: { type: 'image' },
    });
    const stream = res.getReadableStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    const buf = Buffer.concat(chunks);
    return { data: buf.toString('base64'), mediaType: sniffImageType(buf) };
  } catch (err) {
    console.error('[lark] image download failed', imageKey, err);
    return null;
  }
}

function sniffImageType(buf: Buffer): string {
  if (buf[0] === 0x89 && buf[1] === 0x50) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf[0] === 0x47 && buf[1] === 0x49) return 'image/gif';
  if (buf[0] === 0x52 && buf[1] === 0x49) return 'image/webp';
  return 'image/png';
}

/** Reply inside the thread of the asker's message (keeps the main chat clean). */
export async function replyText(messageId: string, text: string): Promise<void> {
  await larkClient.im.message.reply({
    path: { message_id: messageId },
    data: { msg_type: 'text', content: JSON.stringify({ text }), reply_in_thread: true },
  });
}

export type CardColor = 'green' | 'orange' | 'grey' | 'blue';

/** Reply inside the thread with a formatted card (title bar + markdown body). */
export async function replyCard(messageId: string, title: string, color: CardColor, markdown: string, note?: string): Promise<void> {
  const elements: any[] = [{ tag: 'markdown', content: markdown }];
  if (note) elements.push({ tag: 'hr' }, { tag: 'note', elements: [{ tag: 'plain_text', content: note }] });
  const card = {
    config: { wide_screen_mode: true },
    header: { title: { tag: 'plain_text', content: title }, template: color },
    elements,
  };
  await larkClient.im.message.reply({
    path: { message_id: messageId },
    data: { msg_type: 'interactive', content: JSON.stringify(card), reply_in_thread: true },
  });
}

/** All messages in a thread (oldest first). */
export async function fetchThreadMessages(threadId: string): Promise<ChatMessage[]> {
  const res = await larkClient.im.message.list({
    params: { container_id_type: 'thread', container_id: threadId, sort_type: 'ByCreateTimeAsc', page_size: 50 },
  });
  return (res.data?.items ?? []).map((m) => {
    const { text, imageKeys } = parseContent(m.msg_type ?? '', m.body?.content ?? '');
    return { messageId: m.message_id ?? '', senderId: m.sender?.id ?? '', senderType: m.sender?.sender_type ?? '', msgType: m.msg_type ?? '', text, imageKeys, createTime: Number(m.create_time ?? 0) };
  });
}

/** Root messages of a chat since `sinceSec` that have a thread: [{rootId, threadId}]. */
export async function listThreadRoots(chatId: string, sinceSec: number, maxPages = 6): Promise<{ rootId: string; threadId: string }[]> {
  const out: { rootId: string; threadId: string }[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const res: any = await larkClient.im.message.list({
      params: { container_id_type: 'chat', container_id: chatId, start_time: String(sinceSec), sort_type: 'ByCreateTimeDesc', page_size: 50, page_token: pageToken },
    });
    for (const m of res.data?.items ?? []) if (m.thread_id && m.message_id && !m.root_id) out.push({ rootId: m.message_id, threadId: m.thread_id });
    if (!res.data?.has_more) break;
    pageToken = res.data?.page_token;
  }
  return out;
}
