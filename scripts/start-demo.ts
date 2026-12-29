/**
 * Starts the app as a public demo: it fills itself with made-up guests, and every visitor of the start
 * page can take the quiz without a key. A free host loses the disk when the app goes to sleep, so the
 * guests are made again at every start.
 */
process.env['PUBLIC_DEMO'] = 'true';
const address = process.env['RENDER_EXTERNAL_URL'];
if (address) process.env['PUBLIC_URL'] ??= address;

await import('../src/server.ts');
// The app is up. If the guests cannot be made, it runs without them.
await import('./demo.ts').catch((error: unknown) => console.error('No made-up guests:', error));

export {};
