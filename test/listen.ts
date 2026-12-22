import type { Server } from 'node:http';

// The ports above 1023 that fetch and browsers refuse. Windows can hand them out as free ones.
const REFUSED = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);

/** Starts a server on a free port that fetch accepts. */
export async function listen(server: Server): Promise<void> {
  for (;;) {
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const address = server.address();
    if (address === null || typeof address === 'string' || !REFUSED.has(address.port)) return;
    await new Promise((done) => server.close(done));
  }
}
