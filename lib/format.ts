export function fmtAEQ(v: number | string | null | undefined): string {
  if (v == null) return '—';
  const n = typeof v === 'string' ? parseFloat(v) : v;
  if (Number.isNaN(n)) return '—';
  if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(2) + 'K';
  return n.toFixed(4);
}

export function formatBalance(v: number | string | null | undefined): string {
  if (v == null) return '0';
  const n = typeof v === 'string' ? parseFloat(v) : v;
  if (Number.isNaN(n)) return '0';
  return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

/** Betrag eines Topfs aus /api/status: eine Dezimalzahl ab 0, sonst null. */
function topfBetrag(topf: unknown): number | null {
  const text = typeof topf === 'number' ? String(topf) : topf;
  return typeof text === 'string' && /^\d{1,15}(\.\d{1,18})?$/.test(text) ? Number(text) : null;
}

/** Ein Topf fuer die Anzeige: "—", wenn der Knoten ihn nicht lesen konnte (null)
 *  oder etwas anderes als einen Betrag schickt. */
export function topfText(topf: unknown): string {
  return topfBetrag(topf) == null ? '—' : `${topf} AEQ`;
}

/** Summe der Toepfe. null, sobald einer fehlt oder kein Betrag ist: Ein Topf, den
 *  der Knoten nicht lesen konnte, zaehlt nicht als leer. */
export function topfSumme(toepfe: readonly unknown[]): number | null {
  let summe = 0;
  for (const topf of toepfe) {
    const betrag = topfBetrag(topf);
    if (betrag == null) return null;
    summe += betrag;
  }
  return summe;
}

/** Sekunden bis zur naechsten Auszahlung aus /api/status: 0 bis eine Woche (sie
 *  ist taeglich), sonst null. */
export function terminSekunden(termin: unknown): number | null {
  return typeof termin === 'number' && termin >= 0 && termin <= 7 * 86400 ? termin : null;
}

export function shortWallet(addr: string | null | undefined): string {
  if (!addr) return '';
  return addr.slice(0, 10) + '...' + addr.slice(-6);
}

/**
 * String -> wei BigInt without floating point, matching aequitas-dapp.html's
 * parseAEQToWei exactly (server-side signature checks depend on identical
 * amount formatting, e.g. amt.toFixed(8) in the swap message).
 */
export function parseAEQToWei(str: string): bigint | null {
  const s = str.trim();
  if (!/^\d+(\.\d*)?$/.test(s)) return null;
  const parts = s.split('.');
  const intPart = parts[0];
  const fracPart = (parts[1] || '').padEnd(18, '0').slice(0, 18);
  return BigInt(intPart) * 10n ** 18n + BigInt(fracPart || '0');
}

export function formatWeiToAEQ(wei: bigint, maxDecimals = 6): string {
  const whole = wei / 10n ** 18n;
  const frac = wei % 10n ** 18n;
  const fracStr = frac.toString().padStart(18, '0').slice(0, maxDecimals).replace(/0+$/, '');
  return fracStr ? `${whole}.${fracStr}` : whole.toString();
}

export function isValidAddress(addr: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(addr);
}
