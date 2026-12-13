import net from 'node:net';
import type { QuotaDecision } from './quotaGatewayPolicy.js';

/** TCP probe listener: open port means gateway is healthy (or fail-safe unknown), closed port means quota is low. */
export class LocalQuotaProbe {
  private server: net.Server | null = null;
  private currentPort: number | null = null;
  private closed = false;
  private errorMessage: string | null = null;

  constructor(
    private readonly requestedPort: number,
    private readonly host: string = '127.0.0.1',
  ) {
    if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
      throw new Error('Invalid probe port');
    }
  }

  get port(): number | null { return this.currentPort; }
  get listening(): boolean { return this.server !== null; }
  get lastError(): string | null { return this.errorMessage; }

  async apply(decision: QuotaDecision): Promise<void> {
    if (this.closed) throw new Error('Probe is closed');
    if (decision.state === 'low') {
      await this.stopListening();
      this.errorMessage = null;
    } else if (!this.server) {
      const server = net.createServer(socket => socket.end());
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen(this.currentPort ?? this.requestedPort, this.host, () => {
            server.removeListener('error', reject);
            resolve();
          });
        });
        this.server = server;
        this.currentPort = (server.address() as net.AddressInfo).port;
        this.errorMessage = null;
      } catch (err) {
        this.errorMessage = err instanceof Error ? err.message : 'Failed to bind TCP probe port';
        throw err;
      }
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.stopListening();
  }

  private async stopListening(): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.server = null;
    await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  }
}
