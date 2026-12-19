const URL = 'https://clodex.xyz/v1/messages';
export const MODEL = 'claude-haiku-5-5';
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

// Call from a server-side, explicitly authorized action only. Importing this
// module does not send anything, read any files, or subscribe to any events.
export async function requestHaiku({ text, image, system, maxTokens = 512 } = {}, {
  enabled = process.env.CLODEX_ENABLED === '1',
  key = process.env.CLODEX_API_KEY,
  send = fetch,
  timeoutMs = 20000,
} = {}) {
  if (!enabled) throw new Error('Clodex is disabled.');
  if (!key?.trim()) throw new Error('Clodex server key is missing.');
  if (typeof text !== 'string' || !text.trim() || text.length > 20000) throw new Error('Invalid text.');
  if (system !== undefined && (typeof system !== 'string' || system.length > 12000)) throw new Error('Invalid system instruction.');
  const content = [];
  if (image) {
    if (!IMAGE_TYPES.has(image.type) || !Buffer.isBuffer(image.bytes) ||
        !image.bytes.length || image.bytes.length > 4 * 1024 * 1024) {
      throw new Error('Invalid image.');
    }
    content.push({ type: 'image', source: {
      type: 'base64', media_type: image.type, data: image.bytes.toString('base64'),
    } });
  }
  content.push({ type: 'text', text });
  const result = await send(URL, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
    headers: {
      authorization: 'Bearer ' + key,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ model: MODEL, max_tokens: Math.min(768, Math.max(32, Number(maxTokens) || 512)), ...(system ? {system} : {}), messages: [{ role: 'user', content }] }),
  });
  if (!result.ok) throw new Error('Clodex returned HTTP ' + result.status + '.');
  const data = await result.json();
  if (!Array.isArray(data.content)) throw new Error('Invalid Clodex response.');
  return data.content.filter(c => c?.type === 'text' && typeof c.text === 'string').map(c => c.text).join('\n');
}
