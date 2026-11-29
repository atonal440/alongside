import { handleFoundationRequest } from './foundation';
import { handleCommandRequest } from './commands';
import type { DB } from './db';

export async function handleApiRequest(request: Request, url: URL, db: DB): Promise<Response> {
  const command = await handleCommandRequest(request, url, db);
  if (command) return command;
  const foundation = await handleFoundationRequest(request, url, db);
  if (foundation) return foundation;

  return new Response(JSON.stringify({ error: 'Not found' }), {
    status: 404,
    headers: { 'Content-Type': 'application/json' },
  });
}
