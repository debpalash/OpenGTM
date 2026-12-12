// Never take the workspace from a shared URL or send data to it from this page.
export function recipeDestination(address: string, slug: string): string | null {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null;
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
  url.pathname = '/templates';
  url.searchParams.set('recipe', slug);
  return url.href;
}
