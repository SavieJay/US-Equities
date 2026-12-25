// Thin predicted.gg HTTP client: only the calls the bot and the bind script need.

export interface Position {
  symbol: string;
  /** Kept as the venue's own decimal string so a close-out sells exactly what is held. */
  qty: string;
  /** The bid a long would close at, or null while the venue has no mark. */
  markPrice: number | null;
  /** When that mark was taken, epoch ms; the venue stores about one a minute. */
  markedAt: number | null;
}

interface VenuePosition {
  symbol: string;
  qty?: string;
  mark_price?: string;
  marked_at?: string;
}

export interface OrderRequest {
  client_order_id: string;
  symbol: string;
  asset_class: 'stock' | 'crypto';
  side: 'buy' | 'sell';
  type: 'market' | 'limit';
  time_in_force: 'day' | 'gtc';
  qty?: string;
  notional?: string;
  limit_price?: string;
}

export interface OrderAccepted {
  order: Record<string, unknown> & { status?: string };
  receipt: Record<string, unknown> & { order_id?: string };
}

export class VenueError extends Error {
  readonly status: number;

  constructor(status: number, path: string, body: string) {
    super(`HTTP ${status} ${path}: ${body.slice(0, 300)}`);
    this.name = 'VenueError';
    this.status = status;
  }
}

export class Venue {
  readonly #baseUrl: string;
  readonly #apiKey: string;

  constructor(baseUrl: string, apiKey: string) {
    this.#baseUrl = baseUrl.replace(/\/+$/, '');
    this.#apiKey = apiKey;
  }

  async #call<T>(path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.#baseUrl}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${this.#apiKey}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    if (!res.ok) throw new VenueError(res.status, path, text);
    return JSON.parse(text) as T;
  }

  async equity(): Promise<number> {
    const account = await this.#call<{ equity?: string | number }>('/v1/account');
    const equity = Number(account.equity);
    if (!Number.isFinite(equity) || equity <= 0) throw new Error(`unusable account equity: ${account.equity}`);
    return equity;
  }

  async positions(): Promise<Position[]> {
    const list = await this.#call<{ items?: VenuePosition[] }>('/v1/positions');
    return (list.items ?? []).map((p) => {
      const mark = Number(p.mark_price ?? NaN);
      const at = Date.parse(p.marked_at ?? '');
      return {
        symbol: p.symbol,
        qty: String(p.qty ?? '0'),
        markPrice: mark > 0 ? mark : null,
        markedAt: Number.isFinite(at) ? at : null,
      };
    });
  }

  async placeOrder(order: OrderRequest): Promise<OrderAccepted> {
    const accepted = await this.#call<OrderAccepted>('/v1/orders', order);
    if (!accepted?.order || !accepted?.receipt) throw new Error('order response carries no order and receipt');
    return accepted;
  }
}

/** The venue base URL and key, from the environment only: neither ever belongs in the repository. */
export function venueFromEnv(): Venue {
  const apiKey = process.env.CT_API_KEY?.trim();
  if (!apiKey) throw new Error('set CT_API_KEY to your predicted.gg agent key');
  const baseUrl = process.env.PREDICTED_API_URL?.trim() || process.env.CT_API_URL?.trim() || 'https://api.predicted.gg';
  return new Venue(baseUrl, apiKey);
}
