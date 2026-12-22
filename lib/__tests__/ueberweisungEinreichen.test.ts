// Nr. 158, Befund 1 der Nachpruefung 6469044202: Was sagt die App, wenn eine
// Ueberweisung aus der Wallet scheitert? "Nichts gesendet" und "fehlgeschlagen"
// nur, wenn jeder Knoten klar abgelehnt hat; sonst kann sie angekommen sein, und
// ein erneutes Senden zahlte doppelt. Mit dem echten ethers; ersetzt ist nur das
// Netz (FetchRequest.registerGetUrl).
jest.mock('expo-secure-store', () => ({ canUseBiometricAuthentication: () => false, WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1 }));
jest.mock('expo-local-authentication', () => ({}));

type Antwort = { status?: number; result?: unknown; error?: { code: number; message: string }; text?: string } | 'weg' | 'zeit';
/** Antwort eines Knotens auf eine Methode; ohne Eintrag wie ein gesunder Knoten. */
type Knoten = (method: string, params: any[]) => Antwort | undefined;

const A = 'https://a.test/rpc';
const B = 'https://b.test/rpc';
const ZIEL = '0x' + '22'.repeat(20);
const t = (k: string) => k;
const UNKLAR = 'wallet.err_sendenUnklar';

function aufbau(knoten: Record<string, Knoten>) {
  let ethers!: typeof import('ethers').ethers;
  let wallet!: typeof import('../wallet');
  let u!: typeof import('../ueberweisung');
  jest.isolateModules(() => {
    jest.doMock('../config', () => ({ ...jest.requireActual('../config'), RPC_URL: A, RPC_FALLBACKS: Object.keys(knoten).filter((k) => k !== A) }));
    ({ ethers } = require('ethers'));
    wallet = require('../wallet');
    u = require('../ueberweisung');
  });
  const eingereicht: { url: string; roh: string; frist: number }[] = [];
  const gesund = (method: string, params: any[]): Antwort => {
    if (method === 'eth_sendRawTransaction') return { result: ethers.Transaction.from(params[0]).hash };
    if (method === 'eth_getBlockByNumber') {
      const null32 = '0x' + '00'.repeat(32);
      return { result: { hash: null32, parentHash: null32, number: '0x1', timestamp: '0x1', nonce: '0x0000000000000000', difficulty: '0x0', gasLimit: '0x1', gasUsed: '0x0', miner: ZIEL, extraData: '0x', baseFeePerGas: '0x1', transactions: [] } };
    }
    return { result: ({ eth_chainId: '0x786', eth_getTransactionCount: '0x7', eth_estimateGas: '0x5208', eth_gasPrice: '0x1', eth_blockNumber: '0x1', eth_maxPriorityFeePerGas: '0x1' } as Record<string, string>)[method] };
  };
  ethers.FetchRequest.registerGetUrl(async (req) => {
    const anfrage = JSON.parse(ethers.toUtf8String(req.body!));
    const alle = Array.isArray(anfrage) ? anfrage : [anfrage];
    const antworten = alle.map(({ method, params, id }: any) => {
      if (method === 'eth_sendRawTransaction') eingereicht.push({ url: req.url, roh: params[0], frist: req.timeout });
      return { id, a: knoten[req.url]?.(method, params) ?? gesund(method, params) };
    });
    const erste = antworten[0].a;
    if (erste === 'weg') throw new TypeError('Network request failed');
    if (erste === 'zeit') throw ethers.makeError('request timeout', 'TIMEOUT', { operation: 'request.send', reason: 'timeout', request: req });
    const koerper = erste.text ?? JSON.stringify(antworten.map(({ id, a }: any) => ({ jsonrpc: '2.0', id, ...(a.error ? { error: a.error } : { result: a.result ?? null }) })));
    return { statusCode: erste.status ?? 200, statusMessage: '', headers: {}, body: ethers.toUtf8Bytes(Array.isArray(anfrage) || erste.text ? koerper : koerper.slice(1, -1)) };
  });
  const schluessel = new ethers.Wallet('0x' + '33'.repeat(32));
  const senden = (cid = 1926) => wallet.sendeUeberweisung(schluessel, ZIEL, 5n, async () => cid);
  /** Was die Seite zeigt. */
  const anzeige = async (): Promise<string> => {
    try {
      return 'gesendet ' + (await senden());
    } catch (e) {
      return u.sendeFehlerText(e, t);
    }
  };
  return { ethers, wallet, u, senden, anzeige, eingereicht, schluessel };
}
/** Der Knoten antwortet nur auf das Einreichen so. */
const beimEinreichen = (a: Antwort): Knoten => (method) => (method === 'eth_sendRawTransaction' ? a : undefined);
const fehler = (message: string, code = -32000): Antwort => ({ error: { code, message } });

describe('sendeUeberweisung: unterschreiben und einreichen', () => {
  it.each([1926, 19260930])('unterschreibt mit der ID, die der Knoten meldet (%s), und gibt den Hash zurueck', async (cid) => {
    const { senden, eingereicht, ethers, schluessel } = aufbau({ [A]: () => undefined });
    const hash = await senden(cid);
    expect(eingereicht).toHaveLength(1);
    const tx = ethers.Transaction.from(eingereicht[0].roh);
    expect(tx).toMatchObject({ hash, chainId: BigInt(cid), to: ZIEL, value: 5n, nonce: 7, from: schluessel.address });
  });

  it('reicht bei allen Knoten dieselbe Ueberweisung ein; einer genuegt', async () => {
    for (const [a, b] of [[undefined, 'weg'], ['weg', undefined], [fehler('this node does not accept transfers'), undefined]] as const) {
      const { senden, eingereicht, ethers } = aufbau({ [A]: a ? beimEinreichen(a) : () => undefined, [B]: b ? beimEinreichen(b) : () => undefined });
      const hash = await senden();
      // Ein Knoten genuegt; der andere bekommt sie trotzdem.
      for (let i = 0; i < 200 && eingereicht.length < 2; i++) await new Promise((weiter) => setTimeout(weiter, 5));
      expect(eingereicht.map((e) => e.url).sort()).toEqual([A, B]);
      expect(new Set(eingereicht.map((e) => e.roh)).size).toBe(1);
      expect(ethers.Transaction.from(eingereicht[0].roh).hash).toBe(hash);
    }
  });

  it('ein Knoten, der nicht antwortet, haelt die Seite hoechstens die eigene Frist auf', async () => {
    const { senden, eingereicht, wallet } = aufbau({ [A]: () => undefined });
    await senden();
    expect(wallet.RPC_FRIST_MS).toBeGreaterThan(20_000);
    expect(wallet.RPC_FRIST_MS).toBeLessThan(60_000);
    expect(eingereicht[0].frist).toBeGreaterThan(0);
    expect(eingereicht[0].frist).toBeLessThanOrEqual(wallet.RPC_FRIST_MS);
  });

  it('die Blockhoehe ist nicht zu lesen: gesendet ist gesendet', async () => {
    const { anzeige } = aufbau({ [A]: (method) => (method === 'eth_blockNumber' ? fehler('rate limited: too many requests, try again shortly', -32005) : undefined) });
    expect(await anzeige()).toMatch(/^gesendet 0x/);
  });
});

describe('Was die Seite nach dem Einreichen sagt', () => {
  it.each<[string, Antwort]>([
    ['Verbindung weg', 'weg'],
    ['Zeitueberschreitung', 'zeit'],
    ['HTTP 502', { status: 502, text: 'Bad Gateway' }],
    ['HTTP 504 mit dem Text einer Ablehnung', { status: 504, text: 'user rejected insufficient funds' }],
    ['HTTP 200 ohne JSON', { text: '<html>' }],
    ['anderer Hash', { result: '0x' + '11'.repeat(32) }],
    ['kein Hash', { result: null }],
    ['schon bekannt', fehler('already known')],
    ['Nonce verbraucht', fehler('nonce too low: 7 (next allowed 8)')],
    ['Folger konnte nicht weiterleiten', fehler('dieser Knoten ist gerade nicht der Leiter und konnte nicht weiterleiten (Leiterwechsel laeuft) -- bitte in wenigen Sekunden erneut versuchen', -32005)],
    ['gebucht, aber nicht gesichert', fehler('Transfer failed: transfer applied but not durable: write wal: no space left on device', -32603)],
    ['gebucht, aber nicht gesichert, mit dem Text einer Ablehnung', fehler('Transfer failed: transfer applied but not durable: insufficient funds', -32603)],
    ['Commit mit offenem Ausgang', fehler('Transfer failed: commit failed, outcome unknown (not rolled back): server busy', -32603)],
    ['Nonce schon reserviert', fehler('nonce already reserved: tx=7 expected=8', -32603)],
    ['Folger leitet nicht weiter, mit dem Text einer Ablehnung', fehler('could not forward: server busy', -32005)],
    ['Folger leitet nicht weiter, ebenso auf Deutsch', fehler('konnte nicht weiterleiten: dieser Knoten nimmt gerade nichts an', -32005)],
    ['neuer Grund', fehler('ein neuer Grund')],
    ['Missbrauch: "user rejected" vom Knoten ist kein Abbruch der Person', fehler('user rejected')],
    ['Missbrauch: "user denied" vom Knoten (ethers macht daraus ACTION_REJECTED)', fehler('user denied')],
  ])('unklar, nie "nichts gesendet": %s', async (_name, a) => {
    const { anzeige, eingereicht } = aufbau({ [A]: beimEinreichen(a) });
    expect((await anzeige()).startsWith(UNKLAR)).toBe(true);
    expect(eingereicht.length).toBeGreaterThan(0);
  });

  it.each<[string, Antwort, string]>([
    ['zu wenig Guthaben', fehler('insufficient funds'), 'wallet.err_guthaben'],
    ['zu wenig Guthaben, Text des Knotens', fehler('Transfer failed: insufficient balance (have 1.000000 after demurrage, need 2.000000)', -32603), 'wallet.err_guthaben'],
    ['Nonce zu hoch', fehler('nonce too high: 9 (next allowed 7)'), 'wallet.err_nonce'],
    ['beschaeftigt', fehler('server busy: earlier transfers of this sender are still being written, try again shortly', -32005), 'wallet.err_beschaeftigt'],
    ['Nonce des Kontos nicht lesbar', fehler('nonce unknown: account state not readable, retry later', -32603), 'wallet.err_beschaeftigt'],
    ['Knoten baut keine Bloecke', fehler('this validator has not produced a block for 95s and cannot include new transactions; retry shortly or send to another validator', -32005), 'wallet.err_beschaeftigt'],
    ['Knoten ohne Platz', fehler('this validator has only 12 MB of disk left and cannot durably record new transactions; retry shortly or send to another validator', -32005), 'wallet.err_beschaeftigt'],
    ['Topf des Protokolls', fehler('aus diesem Topf zahlt nur das Protokoll aus (Grundeinkommen, Validatoren, Liquiditaet, Schatzkammer) -- keine Ueberweisung, kein Tausch, von niemandem', -32003), 'wallet.errUnknown (aus diesem Topf zahlt nur das Protokoll aus (Grundeinkommen, Validatoren, Liquiditaet, Schatzkammer) -- keine Ueberweisung, kein Tausch, von niemandem)'],
    ['freie Adresse voll', fehler('recipient is a free address and may hold at most 1000 AEQ'), 'wallet.err_freieAdresseVoll'],
    ['nimmt keine an', fehler('this node does not accept transfers'), 'wallet.err_nichtAngenommen'],
    ['nur lesend', fehler('dieser Knoten nimmt keine Ueberweisungen an (ANNAHME_ROLLE=nur_lesend) -- er traegt Lesungen und Registrierung weiter'), 'wallet.err_nichtAngenommen'],
    ['nimmt gerade nichts an', fehler('dieser Knoten nimmt gerade nichts an'), 'wallet.errUnknown (dieser Knoten nimmt gerade nichts an)'],
    ['zu viele Anfragen', fehler('rate limited: too many requests, try again shortly', -32005), 'wallet.err_beschaeftigt'],
    ['Vermoegensgrenze', fehler('Transfer failed: recipient would exceed the wealth cap of 1 AEQ', -32603), 'wallet.errUnknown (Transfer failed: recipient would exceed the wealth cap of 1 AEQ)'],
    ['an sich selbst', fehler('Transfer failed: self-transfer not allowed', -32603), 'wallet.errUnknown (Transfer failed: self-transfer not allowed)'],
    ['Betrag ungueltig', fehler('Transfer failed: invalid transfer amount: 0', -32603), 'wallet.errUnknown (Transfer failed: invalid transfer amount: 0)'],
    ['Kette falsch', fehler('transaction must be replay-protected with chain id 1926 (EIP-155)'), 'wallet.errUnknown (transaction must be replay-protected with chain id 1926 (EIP-155))'],
    ['Anfrage ungueltig', fehler('invalid params', -32602), 'wallet.errUnknown (invalid params)'],
    ['Anfrage ohne Angaben', fehler('Missing params', -32602), 'wallet.errUnknown (Missing params)'],
  ])('klar abgelehnt: %s', async (_name, a, text) => {
    expect(await aufbau({ [A]: beimEinreichen(a) }).anzeige()).toBe(text);
  });

  it('mehrere Knoten: klar nur, wenn alle ablehnen; dann der Grund des annehmenden Knotens', async () => {
    const nimmtNicht = beimEinreichen(fehler('this node does not accept transfers'));
    const zuWenig = beimEinreichen(fehler('insufficient funds'));
    const weg = beimEinreichen('weg');
    expect(await aufbau({ [A]: nimmtNicht, [B]: zuWenig }).anzeige()).toBe('wallet.err_guthaben');
    expect(await aufbau({ [A]: zuWenig, [B]: nimmtNicht }).anzeige()).toBe('wallet.err_guthaben');
    expect(await aufbau({ [A]: nimmtNicht, [B]: nimmtNicht }).anzeige()).toBe('wallet.err_nichtAngenommen');
    // Der Leiter kann gebucht haben, bevor seine Antwort verloren ging. Der Grund des anderen steht dabei.
    for (const [a, b] of [[weg, nimmtNicht], [nimmtNicht, weg]]) {
      expect(await aufbau({ [A]: a, [B]: b }).anzeige()).toBe(`${UNKLAR} (this node does not accept transfers)`);
    }
  });

  it('Missbrauch: auch in der unklaren Meldung steht Text eines Knotens begrenzt und in einer Zeile', async () => {
    const text = await aufbau({ [A]: beimEinreichen(fehler('nonce too low\n\u202e' + 'x'.repeat(5000))) }).anzeige();
    expect(text.length).toBeLessThanOrEqual(UNKLAR.length + 403);
    expect(text).not.toMatch(/[\n\u202e]/);
  });
});

describe('Vor dem Einreichen ist nichts gesendet', () => {
  it('Knoten nicht erreichbar oder lehnt eine Abfrage ab: nichts eingereicht, kein "kann angekommen sein"', async () => {
    const tot = aufbau({ [A]: () => 'weg' });
    expect((await tot.anzeige()).startsWith(UNKLAR)).toBe(false);
    expect(tot.eingereicht).toEqual([]);
    const nein = aufbau({ [A]: (method) => (method === 'eth_getTransactionCount' ? fehler('ein neuer Grund') : undefined) });
    expect(await nein.anzeige()).toBe('wallet.errUnknown (ein neuer Grund)');
    expect(nein.eingereicht).toEqual([]);
  });

  it('Missbrauch: "user denied" vom Knoten auf eine Abfrage ist kein Abbruch der Person', async () => {
    const { anzeige, eingereicht } = aufbau({ [A]: (method) => (method === 'eth_estimateGas' ? fehler('user denied') : undefined) });
    expect(await anzeige()).toMatch(/^wallet\.errUnknown/);
    expect(eingereicht).toEqual([]);
  });

  it('Chain-ID nicht bestaetigt oder fremd: nichts wird gefragt, unterschrieben oder eingereicht', async () => {
    const { schluessel, eingereicht, senden, wallet } = aufbau({ [A]: () => undefined });
    const verbinden = jest.spyOn(schluessel, 'connect');
    for (const cid of [1, 1927, NaN]) await expect(senden(cid)).rejects.toThrow('Chain-ID nicht im Aequitas-Netz');
    const unbestaetigt = async () => { throw new Error('Aequitas-Netz nicht bestätigt'); };
    await expect(wallet.sendeUeberweisung(schluessel, ZIEL, 5n, unbestaetigt)).rejects.toThrow('nicht bestätigt');
    expect(verbinden).not.toHaveBeenCalled();
    expect(eingereicht).toEqual([]);
  });
});
