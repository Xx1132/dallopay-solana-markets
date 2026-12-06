/**
 * Solana Pay transfer-request URLs (https://docs.solanapay.com/spec):
 *   solana:<recipient>?amount=<decimal>&spl-token=<mint>&reference=<key>&label=..&message=..&memo=..
 * A wallet that opens the link pays `amount` of `spl-token` to `recipient` and
 * adds `reference` to the transfer instruction as a read-only key, which is how
 * the rail finds the payment on chain without trusting the payer's word.
 */

export interface TransferRequest {
  recipient: string;
  amount: string;
  splToken: string;
  reference: string;
  label?: string;
  message?: string;
  memo?: string;
}

export function encodeTransferRequest(request: TransferRequest): string {
  const params = new URLSearchParams();
  params.set('amount', request.amount);
  params.set('spl-token', request.splToken);
  params.set('reference', request.reference);
  if (request.label) params.set('label', request.label);
  if (request.message) params.set('message', request.message);
  if (request.memo) params.set('memo', request.memo);
  // The spec encodes spaces as %20, not "+".
  return `solana:${request.recipient}?${params.toString().replace(/\+/g, '%20')}`;
}

export function parseTransferRequest(url: string): TransferRequest {
  if (!url.startsWith('solana:')) throw new Error('Not a solana: URL.');
  const rest = url.slice('solana:'.length);
  const q = rest.indexOf('?');
  const recipient = decodeURIComponent(q < 0 ? rest : rest.slice(0, q));
  const params = new URLSearchParams(q < 0 ? '' : rest.slice(q + 1));
  const amount = params.get('amount');
  const splToken = params.get('spl-token');
  const references = params.getAll('reference');
  if (!amount || !/^\d+(\.\d+)?$/.test(amount)) throw new Error('Transfer request has no valid amount.');
  if (!splToken) throw new Error('Transfer request has no spl-token.');
  if (references.length !== 1) throw new Error('Transfer request must carry exactly one reference.');
  return {
    recipient,
    amount,
    splToken,
    reference: references[0],
    label: params.get('label') ?? undefined,
    message: params.get('message') ?? undefined,
    memo: params.get('memo') ?? undefined,
  };
}
