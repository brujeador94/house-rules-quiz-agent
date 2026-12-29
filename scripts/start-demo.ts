/**
 * Starts the app and fills it with made-up guests, for a public demo. A free host loses the disk
 * when the app goes to sleep, so the guests are made again at every start.
 */
const address = process.env['RENDER_EXTERNAL_URL'];
if (address) process.env['PUBLIC_URL'] ??= address;

await import('../src/server.ts');
// The app is up. If the guests cannot be made, it runs without them.
await import('./demo.ts').catch((error: unknown) => console.error('No made-up guests:', error));

export {};
