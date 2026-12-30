// Die Chain-ID zum Signieren kommt live vom Knoten (lib/ketteLive.ts). Hier
// steuert der Test, was der Knoten meldet: eine Zahl oder einen Fehler.
let mockCid: number | Error = 1926;
jest.mock('../ketteLive', () => ({
  signierChainId: jest.fn(async () => {
    if (mockCid instanceof Error) throw mockCid;
    return mockCid;
  }),
}));

import { SendenUnklar, sendeFehlerText } from '../ueberweisung';
import { DOMAENE_FALSCHE_KETTE, NETZ_NICHT_FREIGEGEBEN, NETZ_UNBEKANNT, SENDEN_BIS_MS, SENDEN_ZU_SPAET, adresseEinheitlich, istUnbekannteKette, sitzungsKetten, withTimeout, walletConnectSigner } from '../signer';

const AEQUITAS_CAIP = 'eip155:1926';
beforeEach(() => { mockCid = 1926; });

const MIT_AEQUITAS = () => ['eip155:1', AEQUITAS_CAIP];
const NUR_ETHEREUM = () => ['eip155:1'];
const V8_DOMAIN = { name: 'Aequitas', version: '8', chainId: 1926, verifyingContract: '0x20D271028f32577FCd07b4583A8e0E4eBBdB4F78', salt: '0x' + '11'.repeat(32) };

it('adresseEinheitlich: jede Schreibweise ergibt dieselbe Adresse, anderes keine', () => {
  const soll = '0x52908400098527886E0F7030069857D2E4169EE7';
  for (const a of [soll, soll.toLowerCase(), '0x' + soll.slice(2).toUpperCase()]) expect(adresseEinheitlich(a)).toBe(soll);
  for (const a of [undefined, null, '', 7, {}, soll + '0', soll.slice(2), `eip155:1:${soll}`, soll + '\n']) expect(adresseEinheitlich(a)).toBeNull();
});

describe('withTimeout', () => {
  it('resolves with the underlying promise\'s value when it settles before the timeout', async () => {
    const result = await withTimeout(Promise.resolve('ok'), 1000, 'timed out');
    expect(result).toBe('ok');
  });

  it('rejects with the original error when the promise rejects before the timeout', async () => {
    await expect(
      withTimeout(Promise.reject(new Error('boom')), 1000, 'timed out')
    ).rejects.toThrow('boom');
  });

  it('rejects with the timeout message when the promise never settles in time', async () => {
    jest.useFakeTimers();
    const neverResolves = new Promise(() => {});
    const raced = withTimeout(neverResolves, 5000, 'timed out');
    // Der Code sagt fehlerArt, dass offen ist, ob gesendet wurde (in jeder Sprache).
    const assertion = expect(raced).rejects.toMatchObject({ message: 'timed out', code: 'TIMEOUT' });
    jest.advanceTimersByTime(5000);
    await assertion;
    jest.useRealTimers();
  });

  it('does not fire the timeout after the promise already resolved (no leaked timer rejection)', async () => {
    jest.useFakeTimers();
    const raced = withTimeout(Promise.resolve('fast'), 5000, 'timed out');
    await Promise.resolve(); // let the microtask queue flush the immediate resolve
    jest.advanceTimersByTime(10000); // well past the timeout window
    await expect(raced).resolves.toBe('fast');
    jest.useRealTimers();
  });
});

describe('walletConnectSigner', () => {
  it('hex-encodes a plain-text message before calling personal_sign', async () => {
    const request = jest.fn().mockResolvedValue('0xsignature');
    const signer = walletConnectSigner('0xABC', request, MIT_AEQUITAS);
    await signer.signMessage('hello world');
    expect(request).toHaveBeenCalledWith({
      method: 'personal_sign',
      // "hello world" in UTF-8 hex
      params: ['0x68656c6c6f20776f726c64', '0xABC'],
    });
  });

  it('passes an already-hex message straight through unmodified', async () => {
    const request = jest.fn().mockResolvedValue('0xsignature');
    const signer = walletConnectSigner('0xABC', request, MIT_AEQUITAS);
    const digest = '0x' + 'ab'.repeat(32);
    await signer.signMessage(digest);
    expect(request).toHaveBeenCalledWith({
      method: 'personal_sign',
      params: [digest, '0xABC'],
    });
  });

  it('builds eth_sendTransaction with a hex-encoded value, the Aequitas chainId, routed via the Aequitas chain', async () => {
    const request = jest.fn().mockResolvedValue('0xtxhash');
    const signer = walletConnectSigner('0xABC', request, MIT_AEQUITAS);
    await signer.sendTransaction({ to: '0xDEF', value: 255n });
    expect(request).toHaveBeenCalledWith(
      {
        method: 'eth_sendTransaction',
        params: [{ from: '0xABC', to: '0xDEF', value: '0xff', chainId: '0x786' }],
      },
      'eip155:1926',
    );
  });

  it('sends eth_signTypedData_v4 with EIP712Domain and bigints as decimal text', async () => {
    const request = jest.fn().mockResolvedValue('0xsignature');
    const signer = walletConnectSigner('0xABC', request, MIT_AEQUITAS);
    await signer.signTypedData(V8_DOMAIN, { Register: [{ name: 'nonce', type: 'uint256' }] }, { nonce: 0n });
    const [{ method, params }, kette] = request.mock.calls[0];
    expect(kette).toBe('eip155:1926');
    expect(method).toBe('eth_signTypedData_v4');
    expect(params[0]).toBe('0xABC');
    const payload = JSON.parse(params[1]);
    expect(payload.primaryType).toBe('Register');
    expect(payload.types.EIP712Domain.map((f: any) => f.name)).toEqual(['name', 'version', 'chainId', 'verifyingContract', 'salt']);
    expect(payload.message).toEqual({ nonce: '0' });
  });

  it('reports kind: "walletconnect"', () => {
    const signer = walletConnectSigner('0xABC', jest.fn(), MIT_AEQUITAS);
    expect(signer.kind).toBe('walletconnect');
    expect(signer.address).toBe('0xABC');
  });

  // Befund vom Geraet (30.09.2026, MetaMask Mobile): alle Anfragen liefen
  // ueber den Routing-Anker eip155:1; MetaMask nahm Ethereum als aktives Netz
  // und lehnte die V8-Unterschrift ab: "active chainId is different than the
  // one provided".
  it('routes the V8 signature via the Aequitas chain, never via the eip155:1 anchor', async () => {
    const request = jest.fn().mockResolvedValue('0xsignature');
    const signer = walletConnectSigner('0xABC', request, MIT_AEQUITAS);
    await signer.signTypedData(V8_DOMAIN, { Register: [{ name: 'nonce', type: 'uint256' }] }, { nonce: 0n });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][1]).not.toBe('eip155:1');
  });

  it('sends nothing when the wallet has not approved the Aequitas chain for this session (fail-closed)', async () => {
    const request = jest.fn().mockResolvedValue('0xsignature');
    const signer = walletConnectSigner('0xABC', request, NUR_ETHEREUM);
    await expect(
      signer.signTypedData(V8_DOMAIN, { Register: [{ name: 'nonce', type: 'uint256' }] }, { nonce: 0n })
    ).rejects.toThrow(NETZ_NICHT_FREIGEGEBEN);
    await expect(signer.sendTransaction({ to: '0xDEF', value: 1n })).rejects.toThrow(NETZ_NICHT_FREIGEGEBEN);
    expect(request).not.toHaveBeenCalled();
  });

  it('refuses a typed-data domain for another chain or without chainId, without contacting the wallet', async () => {
    const request = jest.fn().mockResolvedValue('0xsignature');
    const signer = walletConnectSigner('0xABC', request, MIT_AEQUITAS);
    const types = { Register: [{ name: 'nonce', type: 'uint256' }] };
    await expect(signer.signTypedData({ ...V8_DOMAIN, chainId: 1 }, types, { nonce: 0n })).rejects.toThrow(DOMAENE_FALSCHE_KETTE);
    const { chainId: _weg, ...ohneKette } = V8_DOMAIN;
    await expect(signer.signTypedData(ohneKette, types, { nonce: 0n })).rejects.toThrow(DOMAENE_FALSCHE_KETTE);
    await expect(signer.signTypedData({ ...V8_DOMAIN, chainId: 'kaputt' as any }, types, { nonce: 0n })).rejects.toThrow(DOMAENE_FALSCHE_KETTE);
    expect(request).not.toHaveBeenCalled();
  });

  it('reads the approved chains live, so a session_update after adding the chain takes effect', async () => {
    const request = jest.fn().mockResolvedValue('0xsignature');
    let ketten = ['eip155:1'];
    const signer = walletConnectSigner('0xABC', request, () => ketten);
    const types = { Register: [{ name: 'nonce', type: 'uint256' }] };
    await expect(signer.signTypedData(V8_DOMAIN, types, { nonce: 0n })).rejects.toThrow(NETZ_NICHT_FREIGEGEBEN);
    ketten = ['eip155:1', 'eip155:1926'];
    await signer.signTypedData(V8_DOMAIN, types, { nonce: 0n });
    expect(request).toHaveBeenCalledTimes(1);
  });
});

describe('sitzungsKetten', () => {
  const addr = '0x' + 'ab'.repeat(20);

  it('collects chains from both `chains` and the CAIP-10 accounts', () => {
    const provider = { session: { namespaces: { eip155: { chains: ['eip155:1'], accounts: [`eip155:1:${addr}`, `eip155:1926:${addr}`] } } } };
    expect(sitzungsKetten(provider).sort()).toEqual(['eip155:1', 'eip155:1926']);
  });

  it('returns an empty list for a missing or malformed session instead of throwing', () => {
    expect(sitzungsKetten(undefined)).toEqual([]);
    expect(sitzungsKetten({})).toEqual([]);
    expect(sitzungsKetten({ session: { namespaces: { eip155: { chains: 'eip155:1926', accounts: {} } } } })).toEqual([]);
  });

  it('ignores entries that only look like the Aequitas chain', () => {
    const provider = { session: { namespaces: { eip155: { chains: ['eip155:1926x', 'solana:1926', 'eip155:19260'], accounts: ['eip155:1926:nichtadresse'] } } } };
    expect(sitzungsKetten(provider)).not.toContain('eip155:1926');
  });
});

describe('walletConnectSigner: Wallet auf falschem Netz (Vorfall 01.10.2026)', () => {
  const unterschreibe = (s: ReturnType<typeof walletConnectSigner>) =>
    s.signTypedData(V8_DOMAIN as any, { Register: [{ name: 'x', type: 'uint256' }] }, { x: 1n });

  it('wechselt einmal das Netz und wiederholt bei "Invalid chainId"', async () => {
    const request = jest.fn()
      .mockRejectedValueOnce(new Error('Invalid chainId'))
      .mockResolvedValueOnce('0xsig');
    const wechseln = jest.fn(async () => {});
    const s = walletConnectSigner('0xABC', request, MIT_AEQUITAS, wechseln);
    await expect(unterschreibe(s)).resolves.toBe('0xsig');
    expect(wechseln).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1][1]).toBe(AEQUITAS_CAIP);
  });

  it('wiederholt hoechstens einmal', async () => {
    const request = jest.fn().mockRejectedValue(new Error('Invalid chainId'));
    const wechseln = jest.fn(async () => {});
    const s = walletConnectSigner('0xABC', request, MIT_AEQUITAS, wechseln);
    await expect(unterschreibe(s)).rejects.toThrow('Invalid chainId');
    expect(request).toHaveBeenCalledTimes(2);
    expect(wechseln).toHaveBeenCalledTimes(1);
  });

  it('andere Fehler (z. B. Ablehnung) loesen keinen Wechsel aus', async () => {
    const request = jest.fn().mockRejectedValue(Object.assign(new Error('User rejected'), { code: 4001 }));
    const wechseln = jest.fn(async () => {});
    const s = walletConnectSigner('0xABC', request, MIT_AEQUITAS, wechseln);
    await expect(unterschreibe(s)).rejects.toThrow('User rejected');
    expect(wechseln).not.toHaveBeenCalled();
  });

  it('lehnt der Mensch den Wechsel ab, wird nicht unterschrieben', async () => {
    const request = jest.fn().mockRejectedValueOnce(new Error('Invalid chainId'));
    const wechseln = jest.fn(async () => { throw Object.assign(new Error('User rejected'), { code: 4001 }); });
    const s = walletConnectSigner('0xABC', request, MIT_AEQUITAS, wechseln);
    await expect(unterschreibe(s)).rejects.toThrow('User rejected');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('ohne freigegebene Aequitas-Kette: einmal wechseln, bleibt sie aus, keine Anfrage', async () => {
    const request = jest.fn();
    const wechseln = jest.fn(async () => {});
    const s = walletConnectSigner('0xABC', request, NUR_ETHEREUM, wechseln);
    await expect(unterschreibe(s)).rejects.toThrow(NETZ_NICHT_FREIGEGEBEN);
    expect(request).not.toHaveBeenCalled();
    expect(wechseln).toHaveBeenCalledTimes(1);
  });
});

describe('walletAufAequitasSchalten (Netz fehlt in MetaMask, 01.10.2026)', () => {
  const { walletAufAequitasSchalten, NETZ_FEHLT_IN_WALLET } = require('../signer');
  const KETTE = { chainId: '0x786', chainName: 'Aequitas Chain', nativeCurrency: {}, rpcUrls: ['https://aequitas.digital/rpc'], blockExplorerUrls: ['https://aequitas.digital'] };
  const fehler = (message: string, code?: number) => Object.assign(new Error(message), code ? { code } : {});

  it('eine einzige Anfrage, wenn die Wallet auf dem ersten Leitweg steht', async () => {
    const senden = jest.fn(async (_m: string, _p: unknown[], _w: string) => null);
    await walletAufAequitasSchalten(senden, ['eip155:1', AEQUITAS_CAIP], KETTE);
    expect(senden).toHaveBeenCalledTimes(1);
    expect(senden.mock.calls[0][0]).toBe('wallet_addEthereumChain');
    expect(senden.mock.calls[0][1]).toEqual([KETTE]);
  });

  it('falscher Leitweg -> naechster, dort hinzufuegen', async () => {
    const aufrufe: string[] = [];
    const senden = jest.fn(async (m: string, _p: unknown[], weg: string) => {
      aufrufe.push(`${m}@${weg}`);
      if (weg !== AEQUITAS_CAIP) throw fehler('Invalid chainId');
      return null;
    });
    await walletAufAequitasSchalten(senden, ['eip155:1', AEQUITAS_CAIP], KETTE);
    expect(aufrufe).toEqual(['wallet_addEthereumChain@eip155:1', `wallet_addEthereumChain@${AEQUITAS_CAIP}`]);
  });

  it('Ablehnung beendet sofort', async () => {
    const senden = jest.fn(async () => { throw fehler('User rejected the request.', 4001); });
    await expect(walletAufAequitasSchalten(senden, ['eip155:1', AEQUITAS_CAIP], KETTE)).rejects.toThrow('User rejected');
    expect(senden).toHaveBeenCalledTimes(1);
  });

  it('nichts klappt: klare Meldung, hoechstens 8 Anfragen', async () => {
    const senden = jest.fn(async () => { throw fehler('internal error'); });
    const wege = Array.from({ length: 20 }, (_, i) => `eip155:${i + 1}`);
    await expect(walletAufAequitasSchalten(senden, wege, KETTE)).rejects.toThrow(NETZ_FEHLT_IN_WALLET);
    expect(senden).toHaveBeenCalledTimes(8);
  });
});

describe('Netz noch nicht freigegeben (neue Verbindung, 01.10.2026)', () => {
  const unterschreibe = (s: ReturnType<typeof walletConnectSigner>) =>
    s.signTypedData(V8_DOMAIN as any, { Register: [{ name: 'x', type: 'uint256' }] }, { x: 1n });

  it('bringt die Wallet erst auf Aequitas, dann wird unterschrieben', async () => {
    let ketten = ['eip155:1'];
    const request = jest.fn(async (_a: unknown, _k?: string) => '0xsig');
    const wechseln = jest.fn(async () => { ketten = ['eip155:1', AEQUITAS_CAIP]; });
    const s = walletConnectSigner('0xABC', request, () => ketten, wechseln);
    await expect(unterschreibe(s)).resolves.toBe('0xsig');
    expect(wechseln).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][1]).toBe(AEQUITAS_CAIP);
  });

  it('gibt die Wallet das Netz nicht frei: keine Unterschrift', async () => {
    const request = jest.fn();
    const wechseln = jest.fn(async () => {});
    const s = walletConnectSigner('0xABC', request, NUR_ETHEREUM, wechseln);
    await expect(unterschreibe(s)).rejects.toThrow(NETZ_NICHT_FREIGEGEBEN);
    expect(request).not.toHaveBeenCalled();
  });
});

describe('walletAufAequitasSchalten: Wallet antwortet nicht', () => {
  const { walletAufAequitasSchalten, WALLET_ANTWORTET_NICHT } = require('../signer');
  it('bricht ab statt weitere Anfragen zu stapeln', async () => {
    const senden = jest.fn(() => new Promise(() => {}));
    await expect(walletAufAequitasSchalten(senden, ['eip155:1', AEQUITAS_CAIP], { chainId: '0x786', chainName: 'A', nativeCurrency: {}, rpcUrls: [], blockExplorerUrls: [] }, 20))
      .rejects.toThrow(WALLET_ANTWORTET_NICHT);
    expect(senden).toHaveBeenCalledTimes(1);
  });
});

describe('Sitzung lesen (Vorfall 1.8.8: keine Adresse ohne Aequitas-Freigabe)', () => {
  const { adresseDerSitzung, kettenDerSitzung } = require('../signer');
  const sitzung = { namespaces: { eip155: { chains: ['eip155:1'], accounts: ['eip155:1:0x52908400098527886e0f7030069857d2e4169ee7'] } } };

  it('Adresse kommt aus der Sitzung, mit Pruefsumme', () => {
    expect(adresseDerSitzung(sitzung)).toBe('0x52908400098527886E0F7030069857D2E4169EE7');
  });

  it('kaputte oder fehlende Sitzung -> null, keine Ausnahme', () => {
    expect(adresseDerSitzung(undefined)).toBeNull();
    expect(adresseDerSitzung({ namespaces: { eip155: { accounts: ['eip155:1:0x123', 42] } } })).toBeNull();
  });

  it('Ketten aus der Sitzung', () => {
    expect(kettenDerSitzung(sitzung)).toEqual(['eip155:1']);
    expect(kettenDerSitzung(null)).toEqual([]);
  });
});

describe('aequitasNetzEinrichten', () => {
  const { aequitasNetzEinrichten, NETZ_FEHLT_IN_WALLET, KEINE_KETTE_IN_SITZUNG } = require('../signer');
  const KETTE = { chainId: '0x786', chainName: 'Aequitas Chain', nativeCurrency: { name: 'Aequitas', symbol: 'AEQ', decimals: 18 }, rpcUrls: ['https://aequitas.digital/rpc'], blockExplorerUrls: ['https://aequitas.digital'] };
  const fehler = (message: string, code?: number) => Object.assign(new Error(message), code ? { code } : {});
  const schnell = { zeitJeAnfrageMs: 2_000, freigabeWarteMs: 600 };

  it('scheitert das Umschalten am ungueltigen Recht, geht nur eine solche Anfrage hinaus', async () => {
    const senden = jest.fn(async (m: string) => {
      if (m === 'wallet_switchEthereumChain') throw new Error('endowment:caip25 error: x');
      return null;
    });
    await expect(aequitasNetzEinrichten({ senden, ketten: () => ['eip155:1', 'eip155:10', 'eip155:137'], kette: KETTE, ...schnell }))
      .rejects.toMatchObject({ name: 'NeuVerbinden', grund: 'endowment:caip25 error: x' });
    expect(senden.mock.calls.filter(([m]) => m === 'wallet_switchEthereumChain')).toHaveLength(1);
  });

  it('Aequitas schon freigegeben: keine Anfrage an die Wallet', async () => {
    const senden = jest.fn();
    await aequitasNetzEinrichten({ senden, ketten: MIT_AEQUITAS, kette: KETTE, ...schnell });
    expect(senden).not.toHaveBeenCalled();
  });

  it('Netz fehlt: EIN wallet_addEthereumChain ueber die aktive Kette der Wallet, dann Freigabe', async () => {
    let ketten = ['eip155:1', 'eip155:59144'];
    const senden = jest.fn(async (m: string, _p: unknown[], _w: string) => {
      if (m === 'wallet_addEthereumChain') ketten = [...ketten, AEQUITAS_CAIP];
      return null;
    });
    await aequitasNetzEinrichten({ senden, ketten: () => ketten, walletKette: () => 'eip155:59144', kette: KETTE, ...schnell });
    expect(senden).toHaveBeenCalledTimes(1);
    expect(senden.mock.calls[0][0]).toBe('wallet_addEthereumChain');
    expect(senden.mock.calls[0][1]).toEqual([KETTE]);
    expect(senden.mock.calls[0][2]).toBe('eip155:59144');
  });

  it('Freigabe kommt erst nach der Antwort (session_update spaeter): wartet darauf', async () => {
    let ketten = ['eip155:1'];
    const senden = jest.fn(async () => {
      setTimeout(() => { ketten = ['eip155:1', AEQUITAS_CAIP]; }, 200);
      return null;
    });
    await aequitasNetzEinrichten({ senden, ketten: () => ketten, kette: KETTE, ...schnell });
    expect(senden).toHaveBeenCalledTimes(1);
  });

  it('Antwort geht verloren, Freigabe ist aber da: gilt als gelungen', async () => {
    let ketten = ['eip155:1'];
    const senden = jest.fn(() => {
      setTimeout(() => { ketten = ['eip155:1', AEQUITAS_CAIP]; }, 100);
      return new Promise(() => {});
    });
    await aequitasNetzEinrichten({ senden, ketten: () => ketten, kette: KETTE, zeitJeAnfrageMs: 5_000, freigabeWarteMs: 600 });
    expect(senden).toHaveBeenCalledTimes(1);
  });

  it('angelegt, aber nicht freigegeben: einmal umschalten, dann freigegeben', async () => {
    let ketten = ['eip155:1'];
    const senden = jest.fn(async (m: string, _p?: unknown[], _w?: string) => {
      if (m === 'wallet_switchEthereumChain') ketten = ['eip155:1', AEQUITAS_CAIP];
      return null;
    });
    await aequitasNetzEinrichten({ senden, ketten: () => ketten, kette: KETTE, ...schnell });
    expect(senden.mock.calls.map((c) => c[0])).toEqual(['wallet_addEthereumChain', 'wallet_switchEthereumChain']);
    expect(senden.mock.calls[1][1]).toEqual([{ chainId: '0x786' }]);
  });

  it('bleibt die Freigabe ganz aus: fail-closed mit Meldung, begrenzte Anfragen', async () => {
    const senden = jest.fn(async () => null);
    await expect(aequitasNetzEinrichten({ senden, ketten: NUR_ETHEREUM, kette: KETTE, ...schnell })).rejects.toThrow(NETZ_NICHT_FREIGEGEBEN);
    expect(senden).toHaveBeenCalledTimes(2);
  });

  it('Ablehnung beim Hinzufuegen: sofort Schluss, kein Umschalten', async () => {
    const senden = jest.fn(async () => { throw fehler('User rejected the request.', 4001); });
    await expect(aequitasNetzEinrichten({ senden, ketten: NUR_ETHEREUM, kette: KETTE, ...schnell })).rejects.toThrow('User rejected');
    expect(senden).toHaveBeenCalledTimes(1);
  });

  it('Fehler der Wallet steht in der Meldung (Diagnose am Geraet)', async () => {
    const senden = jest.fn(async () => { throw fehler('Chain ID returned by RPC URL does not match 0x786'); });
    await expect(aequitasNetzEinrichten({ senden, ketten: NUR_ETHEREUM, kette: KETTE, ...schnell }))
      .rejects.toThrow(`${NETZ_FEHLT_IN_WALLET} (Wallet: Chain ID returned by RPC URL does not match 0x786)`);
  });

  it('Sitzung ohne Kette: keine Anfrage', async () => {
    const senden = jest.fn();
    await expect(aequitasNetzEinrichten({ senden, ketten: () => [], kette: KETTE, ...schnell })).rejects.toThrow(KEINE_KETTE_IN_SITZUNG);
    expect(senden).not.toHaveBeenCalled();
  });
});

describe('walletConnectSigner: Umschalten statt Einrichten bei "Invalid chainId"', () => {
  it('nutzt walletUmschalten, wenn angegeben', async () => {
    const request = jest.fn()
      .mockRejectedValueOnce(new Error('Invalid chainId'))
      .mockResolvedValueOnce('0xsig');
    const einrichten = jest.fn(async () => {});
    const umschalten = jest.fn(async () => {});
    const s = walletConnectSigner('0xABC', request, MIT_AEQUITAS, einrichten, umschalten);
    await expect(s.signTypedData(V8_DOMAIN as any, { Register: [{ name: 'x', type: 'uint256' }] }, { x: 1n })).resolves.toBe('0xsig');
    expect(umschalten).toHaveBeenCalledTimes(1);
    expect(einrichten).not.toHaveBeenCalled();
  });
});

// Chain-ID-Wechsel 1926 -> 19260930 (Chain-Repo docs/CHAIN_ID_WECHSEL.md).
describe('walletConnectSigner: Chain-ID live vom Knoten', () => {
  const NEU = 'eip155:19260930';
  const types = { Register: [{ name: 'nonce', type: 'uint256' }] };

  it('nach dem Stichtag: Ueberweisung mit 0x125e602 ueber eip155:19260930', async () => {
    mockCid = 19260930;
    const request = jest.fn().mockResolvedValue('0xtxhash');
    const signer = walletConnectSigner('0xABC', request, () => ['eip155:1', AEQUITAS_CAIP, NEU]);
    await signer.sendTransaction({ to: '0xDEF', value: 1n });
    expect(request).toHaveBeenCalledWith(
      { method: 'eth_sendTransaction', params: [{ from: '0xABC', to: '0xDEF', value: '0x1', chainId: '0x125e602' }] },
      NEU,
    );
  });

  it('nach dem Stichtag: EIP-712 nur mit der neuen ID in der Domaene; 1926 wird nicht mehr unterschrieben', async () => {
    mockCid = 19260930;
    const request = jest.fn().mockResolvedValue('0xsig');
    const signer = walletConnectSigner('0xABC', request, () => [AEQUITAS_CAIP, NEU]);
    await expect(signer.signTypedData(V8_DOMAIN, types, { nonce: 0n })).rejects.toThrow(DOMAENE_FALSCHE_KETTE);
    expect(request).not.toHaveBeenCalled();
    await signer.signTypedData({ ...V8_DOMAIN, chainId: 19260930 }, types, { nonce: 0n });
    expect(request.mock.calls[0][1]).toBe(NEU);
  });

  it('vor dem Stichtag: eine Domaene mit der neuen ID wird nicht unterschrieben (keine Vorab-Signatur)', async () => {
    const request = jest.fn();
    const signer = walletConnectSigner('0xABC', request, () => [AEQUITAS_CAIP, NEU]);
    await expect(signer.signTypedData({ ...V8_DOMAIN, chainId: 19260930 }, types, { nonce: 0n })).rejects.toThrow(DOMAENE_FALSCHE_KETTE);
    expect(request).not.toHaveBeenCalled();
  });

  it('Knoten unerreichbar oder Antwort ungueltig: nichts geht an die Wallet', async () => {
    mockCid = new Error('Aequitas-Netz nicht bestätigt');
    const request = jest.fn();
    const signer = walletConnectSigner('0xABC', request, MIT_AEQUITAS);
    await expect(signer.sendTransaction({ to: '0xDEF', value: 1n })).rejects.toThrow('nicht bestätigt');
    await expect(signer.signTypedData(V8_DOMAIN, types, { nonce: 0n })).rejects.toThrow('nicht bestätigt');
    expect(request).not.toHaveBeenCalled();
  });

  it('Wallet kennt nur die alte ID: Netz fuer die neue einrichten, nie ueber eip155:1926 senden', async () => {
    mockCid = 19260930;
    let ketten = ['eip155:1', AEQUITAS_CAIP];
    const request = jest.fn(async () => '0xtx');
    const wechseln = jest.fn(async (cid: number) => { if (cid === 19260930) ketten = [...ketten, NEU]; });
    const signer = walletConnectSigner('0xABC', request, () => ketten, wechseln);
    await signer.sendTransaction({ to: '0xDEF', value: 1n });
    expect(wechseln).toHaveBeenCalledWith(19260930);
    expect(request.mock.calls.map((c: any[]) => c[1])).toEqual([NEU]);
  });

  it('beim Umschalten wird die live gemeldete ID mitgegeben', async () => {
    mockCid = 19260930;
    const request = jest.fn().mockRejectedValueOnce(new Error('Invalid chainId')).mockResolvedValueOnce('0xsig');
    const umschalten = jest.fn(async (_cid: number) => {});
    const signer = walletConnectSigner('0xABC', request, () => [NEU], undefined, umschalten);
    await signer.sendTransaction({ to: '0xDEF', value: 1n });
    expect(umschalten).toHaveBeenCalledWith(19260930);
  });
});

// Nr. 158: Ob die fremde Wallet gesendet hat, weiss die App nur nach einer
// klaren Ablehnung. Sonst sagt die Seite, dass die Ueberweisung angekommen sein kann.
describe('walletConnectSigner: Fehler beim Senden', () => {
  const t = (k: string) => k;
  const mitCode = (code: number, message: string) => Object.assign(new Error(message), { code });
  const anzeige = async (fehler: unknown) => {
    const signer = walletConnectSigner('0xABC', jest.fn().mockRejectedValue(fehler), MIT_AEQUITAS);
    return signer.sendTransaction({ to: '0xDEF', value: 1n }).then(() => 'gesendet', (e) => sendeFehlerText(e, t));
  };

  it.each<[string, unknown, string]>([
    ['Person lehnt ab (4001)', mitCode(4001, 'nein'), 'wallet.err_abgebrochen'],
    ['Person lehnt ab (nur Text)', new Error('User rejected the request.'), 'wallet.err_abgebrochen'],
    ['Person lehnt ab (WalletConnect 5000)', mitCode(5000, 'User rejected.'), 'wallet.err_abgebrochen'],
    ['Knoten der Wallet lehnt ab', mitCode(-32000, 'insufficient funds'), 'wallet.err_guthaben'],
    ['Anfrage nicht erlaubt', mitCode(4100, 'nicht erlaubt'), 'wallet.errUnknown (nicht erlaubt)'],
    ['Anfrage unbekannt', mitCode(4200, 'kenne ich nicht'), 'wallet.errUnknown (kenne ich nicht)'],
    ['Kette unbekannt', mitCode(4902, 'ein neuer Grund'), `wallet.errUnknown (${NETZ_UNBEKANNT} (Wallet: ein neuer Grund))`],
    ['Anfrage ungueltig', mitCode(-32602, 'ein neuer Grund'), 'wallet.errUnknown (ein neuer Grund)'],
    ['Anfrage unlesbar', mitCode(-32700, 'ein neuer Grund'), 'wallet.errUnknown (ein neuer Grund)'],
    ['keine Anfrage', mitCode(-32600, 'ein neuer Grund'), 'wallet.errUnknown (ein neuer Grund)'],
    ['Methode unbekannt', mitCode(-32601, 'ein neuer Grund'), 'wallet.errUnknown (ein neuer Grund)'],
    ['fremdes Netz', new Error('Invalid chainId'), 'wallet.errUnknown (Invalid chainId)'],
    ['Netz unbekannt', new Error('Unrecognized chain'), `wallet.errUnknown (${NETZ_UNBEKANNT} (Wallet: Unrecognized chain))`],
  ])('klar abgelehnt: %s', async (_name, fehler, text) => {
    expect(await anzeige(fehler)).toBe(text);
  });

  it.each<[string, unknown]>([
    ['Verbindung zur Wallet weg', new Error('WebSocket connection closed')],
    ['Anfrage abgelaufen', mitCode(8000, 'Request expired. Please try again.')],
    ['innerer Fehler der Wallet', mitCode(-32603, 'Internal JSON-RPC error.')],
    ['schon bekannt', mitCode(-32000, 'already known')],
    ['Nonce verbraucht', mitCode(-32000, 'nonce too low')],
    ['getrennt (4900)', mitCode(4900, 'Disconnected')],
    ['von der Kette getrennt (4901)', mitCode(4901, 'Chain disconnected')],
    ['getrennt (4900), mit einem bekannten Grund', mitCode(4900, 'insufficient funds')],
    ['getrennt (4901), mit einem bekannten Grund', mitCode(4901, 'server busy')],
    ['getrennt (4900), mit dem Text eines Abbruchs', mitCode(4900, 'user rejected')],
    ['Missbrauch: "user denied" vom Knoten der Wallet (-32603)', mitCode(-32603, 'user denied')],
    ['Missbrauch: "user rejected" vom Knoten der Wallet (-32000)', mitCode(-32000, 'User rejected the request.')],
    ['Netzfehler der Wallet', mitCode(-32000, 'failed to fetch')],
    ['neuer Grund', mitCode(-32000, 'ein neuer Grund')],
    ['gebucht, nicht gesichert', mitCode(-32000, 'transfer applied but not durable: insufficient funds')],
    ['Grund ohne Code', new Error('insufficient funds')],
    ['gar kein Fehler', undefined],
  ])('unklar: %s', async (_name, fehler) => {
    expect((await anzeige(fehler)).startsWith('wallet.err_sendenUnklar')).toBe(true);
  });

  // MetaMask Mobile prueft das Konto vor dem Senden (-32602): nichts gesendet,
  // und nur eine neue Verbindung hilft. Scheitert sie mit -32603 an den Rechten
  // der Verbindung, ist offen, ob vorher gesendet wurde.
  it('Konto nicht freigegeben: neu verbinden, nichts gesendet; kaputtes Recht beim Senden bleibt unklar', async () => {
    const senden = (fehler: unknown) => walletConnectSigner('0xABC', jest.fn().mockRejectedValue(fehler), MIT_AEQUITAS).sendTransaction({ to: '0xDEF', value: 1n });
    const konto = mitCode(-32602, 'Invalid parameters: must provide an Ethereum address.');
    await expect(senden(konto)).rejects.toMatchObject({ name: 'NeuVerbinden', code: -32602 });
    expect(await anzeige(konto)).toMatch(/^wallet\.errUnknown/);
    expect(await anzeige(mitCode(-32603, 'endowment:caip25 error: x'))).toMatch(/^wallet\.err_sendenUnklar/);
    // Beim Senden meldet MetaMask Mobile es mit Code 5000.
    for (const text of ['Invalid parameters: must provide an Ethereum address.', 'Invalid parameters: must provide a permitted Ethereum address.']) {
      await expect(senden(mitCode(5000, text))).rejects.toMatchObject({ name: 'NeuVerbinden', traegtNicht: true, code: 5000 });
      expect(await anzeige(mitCode(-32603, text))).toMatch(/^wallet\.err_sendenUnklar/);
    }
    // Missbrauch: Mit Code 5000 zaehlt nur genau dieser Satz.
    for (const text of ['Transaction sent. Invalid parameters: must provide an Ethereum address.', 'Invalid parameters: must provide an Ethereum address; transaction sent', 'must provide an Ethereum address', 'x']) {
      expect(await anzeige(mitCode(5000, text))).toMatch(/^wallet\.err_sendenUnklar/);
    }
    // Missbrauch: Die Meldung allein, ohne klaren Code, sagt nicht "nichts gesendet".
    expect(await anzeige(mitCode(-32603, 'must provide an Ethereum address'))).toMatch(/^wallet\.err_sendenUnklar/);
  });

  it('personal_sign ohne freigegebenes Konto: neu verbinden', async () => {
    const signer = walletConnectSigner('0xABC', jest.fn().mockRejectedValue(mitCode(-32602, 'Invalid parameters: must provide a permitted Ethereum address.')), MIT_AEQUITAS);
    await expect(signer.signMessage('hallo')).rejects.toMatchObject({ name: 'NeuVerbinden', traegtNicht: true });
  });

  it('eine Unterschrift scheitert am ungueltigen Recht: neu verbinden, fuer diese Verbindung endgueltig', async () => {
    const signer = walletConnectSigner('0xABC', jest.fn().mockRejectedValue(mitCode(-32603, 'endowment:caip25 error: x')), MIT_AEQUITAS);
    await expect(signer.signMessage('hallo')).rejects.toMatchObject({ name: 'NeuVerbinden', traegtNicht: true, grund: 'endowment:caip25 error: x' });
  });

  it('die Kette fehlt auch nach dem Einrichten: neu verbinden, aber die Freigabe kann noch kommen; nichts geht hinaus', async () => {
    const request = jest.fn();
    const signer = walletConnectSigner('0xABC', request, NUR_ETHEREUM, async () => true);
    await expect(signer.signTypedData(V8_DOMAIN, { Register: [{ name: 'nonce', type: 'uint256' }] }, { nonce: 0n }))
      .rejects.toMatchObject({ name: 'NeuVerbinden', traegtNicht: false });
    expect(request).not.toHaveBeenCalled();
  });

  it('eine Unterschrift sendet nichts: ihr Fehler bleibt, wie er ist', async () => {
    const fehler = new Error('WebSocket connection closed');
    const signer = walletConnectSigner('0xABC', jest.fn().mockRejectedValue(fehler), MIT_AEQUITAS);
    await expect(signer.signTypedData(V8_DOMAIN, { Register: [{ name: 'nonce', type: 'uint256' }] }, { nonce: 0n })).rejects.toBe(fehler);
  });
});

describe('aequitasNetzEinrichten: nur Ketten des Netzes', () => {
  const { aequitasNetzEinrichten } = require('../signer');
  const { kettenAngabenFuer } = require('../kette');

  it('richtet die neue ID ein und wartet auf eip155:19260930, nicht auf 1926', async () => {
    let ketten = ['eip155:1', AEQUITAS_CAIP];
    const senden = jest.fn(async (m: string, p: any[]) => {
      if (m === 'wallet_addEthereumChain' && p[0].chainId === '0x125e602') ketten = [...ketten, 'eip155:19260930'];
      return null;
    });
    await aequitasNetzEinrichten({ senden, ketten: () => ketten, kette: kettenAngabenFuer(19260930), zeitJeAnfrageMs: 2_000, freigabeWarteMs: 600 });
    expect(senden).toHaveBeenCalledTimes(1);
    expect(senden.mock.calls[0][1][0]).toMatchObject({ chainId: '0x125e602', chainName: 'Aequitas Chain' });
  });

  it('fremde Chain-ID in den Angaben: keine Anfrage an die Wallet', async () => {
    const senden = jest.fn();
    for (const chainId of ['0x1', '0x787', '0x125e603', 'kaputt', 1926 as any]) {
      await expect(aequitasNetzEinrichten({ senden, ketten: () => ['eip155:1'], kette: { chainId, chainName: 'X', nativeCurrency: {}, rpcUrls: [], blockExplorerUrls: [] } }))
        .rejects.toThrow('Chain-ID');
    }
    expect(senden).not.toHaveBeenCalled();
  });
});

describe('localWalletSigner: EIP-712 nur mit der live gemeldeten ID', () => {
  const { localWalletSigner } = require('../signer');
  const wallet = require('../wallet');
  it('fremde oder veraltete Domaene: der Schluessel wird gar nicht erst entsperrt', async () => {
    const spion = jest.spyOn(wallet, 'signTypedData').mockResolvedValue('0xsig');
    const s = localWalletSigner('0xABC', async () => 19260930);
    await expect(s.signTypedData(V8_DOMAIN, { Register: [{ name: 'nonce', type: 'uint256' }] }, { nonce: 0n })).rejects.toThrow(DOMAENE_FALSCHE_KETTE);
    expect(spion).not.toHaveBeenCalled();
    await expect(s.signTypedData({ ...V8_DOMAIN, chainId: 19260930 }, { Register: [{ name: 'nonce', type: 'uint256' }] }, { nonce: 0n })).resolves.toBe('0xsig');
    const kaputt = localWalletSigner('0xABC', async () => { throw new Error('Aequitas-Netz nicht bestätigt'); });
    await expect(kaputt.signTypedData(V8_DOMAIN, { Register: [{ name: 'nonce', type: 'uint256' }] }, { nonce: 0n })).rejects.toThrow('nicht bestätigt');
    expect(spion).toHaveBeenCalledTimes(1);
    spion.mockRestore();
  });
});

describe('walletConnectSigner: Die Wallet kennt die freigegebene Kette nicht', () => {
  const unbekannt = () => Object.assign(new Error('Unrecognized chain ID "0x786"'), { code: 4902 });

  it('einmal umschalten, einmal wiederholen; bleibt sie unbekannt, sagt es NeuVerbinden mit netzFehlt', async () => {
    const request = jest.fn().mockRejectedValue(unbekannt());
    const umschalten = jest.fn(async () => {});
    const signer = walletConnectSigner('0xABC', request, MIT_AEQUITAS, undefined, umschalten);
    await expect(signer.sendTransaction({ to: '0xDEF', value: 1n })).rejects.toMatchObject({ name: 'NeuVerbinden', traegtNicht: true, netzFehlt: true, code: 4902 });
    expect(umschalten).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('fehlt der Verbindung das Recht, hilft weder Umschalten noch Eintragen, auch mit dem Code 4902', async () => {
    const request = jest.fn().mockRejectedValue(Object.assign(new Error('endowment:caip25 error: x'), { code: 4902 }));
    const umschalten = jest.fn(async () => {});
    const signer = walletConnectSigner('0xABC', request, MIT_AEQUITAS, undefined, umschalten);
    await expect(signer.sendTransaction({ to: '0xDEF', value: 1n })).rejects.toMatchObject({ name: 'NeuVerbinden', netzFehlt: false });
    await expect(signer.signMessage('hallo')).rejects.toMatchObject({ name: 'NeuVerbinden', netzFehlt: false });
    expect(umschalten).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledTimes(2);
  });

  // Die Zahl 4902 steht auch in Hashes, Nonces und Blocknummern. Dort sagt sie
  // nicht, dass die Kette fehlt: Die Ueberweisung kann draussen sein.
  it.each([
    'timeout waiting for receipt of 0x7c1b4902d5e0a93f7c1b88d5e0a93f7c1b88d5e0a93f7c1b88d5e0a93f7c1b88',
    'nonce too low: next nonce 4902, tx nonce 4901',
    'no receipt after block 4902',
    'transaction has not been added to a block yet',
    // Kette oder Netz stehen dabei, der Satz meint aber die Transaktion.
    ['Transaction sent to network but has not been added to a block yet', -32603],
    'Network busy: transaction has not been added to the mempool yet',
    ['transaction 0xabc broadcast on chain 1926, not been added to a block after 60s', -32000],
    ['The network returned an error and the transaction has not been added', -32603],
    'transaction sent, unknown chain state',
    ['transaction broadcast, unrecognized chain state', -32603],
    ['Transaction sent: unknown chain state', -32603],
    ['Unknown chain state after broadcast', -32603],
    'Transaction pending. Chain 0x786 has not been added yet',
    'transaction sent, receipt code 4902',
    // Der Satz beginnt mit der Kette, sagt danach aber noch etwas.
    ['Unknown chain; transaction already broadcast', -32603],
    ['Invalid chainId in receipt of 0xabc', -32603],
    ['Transaction sent, but receipt lookup failed: invalid chain id', -32603],
    ['transaction broadcast; chain mismatch in receipt', -32603],
    ['Transaction sent. Active chainId is different than the one provided.', -32603],
    ['Active chainId is different than the one provided in receipt of 0xabc', -32603],
    ['Invalid parameters: active address is different than the one provided.', 5000],
    // Andere Schriften sind keine Satzzeichen ("Transaktion gesendet").
    ['交易已发送，unknown chain id', -32603],
    ['交易已发送。network has not been added', -32603],
    ['Транзакция отправлена: unknown chain id', -32603],
    ['unknown chain id，交易已发送', -32603],
    // Getrennt: Ob vorher gesendet wurde, ist offen, was immer dabeisteht.
    ['disconnected from network, transaction has not been added to a block', 4900],
    ['Unrecognized chain ID "0x786"', 4900],
    ['Invalid chainId', 4901],
  ].map((x) => (typeof x === 'string' ? [x, undefined] : x) as [string, number | undefined]))('keine Aussage ueber die Kette: unklar, nie ein zweites Mal gesendet (%s, Code %s)', async (text, code) => {
    const request = jest.fn().mockRejectedValue(Object.assign(new Error(text), code === undefined ? {} : { code }));
    const umschalten = jest.fn(async () => {});
    const signer = walletConnectSigner('0xABC', request, MIT_AEQUITAS, undefined, umschalten);
    await expect(signer.sendTransaction({ to: '0xDEF', value: 1n })).rejects.toBeInstanceOf(SendenUnklar);
    expect(request).toHaveBeenCalledTimes(1);
    expect(umschalten).not.toHaveBeenCalled();
  });

  it.each([
    '{"code":4902,"message":"x"}', 'Error code 4902', 'RPC error (code: 4902)', 'Chain 0x786 has not been added to this wallet',
    'MetaMask - RPC Error: Chain ID "0x786" has not been added', 'This network has not been added to the wallet', 'Unknown chain 0x786', '{"message":"unknown chain"}',
    'Unrecognized chain ID "0x786". Try adding the chain using wallet_addEthereumChain first.', 'Internal JSON-RPC error: unrecognized chain.',
    'Unknown chain eip155:1926', 'Chain 1926 has not been added to MetaMask',
  ])('nur im Text gesagt zaehlt weiter, auch beim Senden: %s', async (text) => {
    expect(istUnbekannteKette(new Error(text))).toBe(true);
    const request = jest.fn().mockRejectedValueOnce(new Error(text)).mockResolvedValue('0xhash');
    await expect(walletConnectSigner('0xABC', request, MIT_AEQUITAS, undefined, jest.fn(async () => {})).sendTransaction({ to: '0xDEF', value: 1n })).resolves.toBe('0xhash');
    expect(request).toHaveBeenCalledTimes(2);
  });

  it.each([
    'Invalid chainId', 'MetaMask - RPC Error: Invalid chain id 1926.', 'chain mismatch', 'chainId is different',
    'Provided chainId "1926" must match the active chainId "1"',
    // Der ganze Wortlaut von MetaMask Mobile, mit den Codes, die dort vorkommen.
    'Invalid parameters: active chainId is different than the one provided.',
    ['Invalid parameters: active chainId is different than the one provided.', 5000],
    ['Invalid parameters: active chainId is different than the one provided.', -32602],
  ].map((x) => (typeof x === 'string' ? [x, undefined] : x) as [string, number | undefined]))('steht die Wallet auf einem anderen Netz, geht die Ueberweisung nach dem Umschalten noch einmal hinaus: %s (Code %s)', async (text, code) => {
    const request = jest.fn().mockRejectedValueOnce(Object.assign(new Error(text), code === undefined ? {} : { code })).mockResolvedValue('0xhash');
    await expect(walletConnectSigner('0xABC', request, MIT_AEQUITAS, undefined, jest.fn(async () => {})).sendTransaction({ to: '0xDEF', value: 1n })).resolves.toBe('0xhash');
    expect(request).toHaveBeenCalledTimes(2);
  });

  // Ein Grund aus KLARE_ABLEHNUNG heisst "nicht gesendet", aber nicht "das Netz
  // stimmt nicht": Der Knoten kann trotzdem gebucht haben (Nr. 162).
  it.each<[string, any]>([
    ['server busy: network overloaded, transaction has not been added', { code: -32000 }],
    ['rate limited, network: transaction has not been added to the mempool', { code: -32000 }],
    // Die Person hat abgelehnt; was sonst dabeisteht, zaehlt nicht.
    ['User rejected the request: unknown chain', { code: 4001 }],
    ['User rejected the request.', { code: 4001, data: { originalError: { code: 4902 } } }],
  ])('abgelehnt, aber nicht wegen des Netzes: nie eine zweite Anfrage, kein Umschalten (%s)', async (text, mehr) => {
    const fehler = Object.assign(new Error(text), mehr);
    const umschalten = jest.fn(async () => {});
    const request = jest.fn().mockRejectedValue(fehler);
    const signer = walletConnectSigner('0xABC', request, MIT_AEQUITAS, undefined, umschalten);
    await expect(signer.sendTransaction({ to: '0xDEF', value: 1n })).rejects.toBe(fehler);
    // Ohne walletUmschalten ist der erste Versuch auch der letzte.
    await expect(walletConnectSigner('0xABC', request, MIT_AEQUITAS).sendTransaction({ to: '0xDEF', value: 1n })).rejects.toBe(fehler);
    expect(request).toHaveBeenCalledTimes(2);
    expect(umschalten).not.toHaveBeenCalled();
  });

  it('eine Unterschrift bekommt die Hilfe auch bei ungewohntem Wortlaut und beim Code im urspruenglichen Fehler', async () => {
    for (const fehler of [
      new Error('Request failed because the selected network has not been added'),
      Object.assign(new Error('x'), { code: -32603, data: { originalError: { code: 4902 } } }),
    ]) {
      const umschalten = jest.fn(async () => {});
      const request = jest.fn().mockRejectedValueOnce(fehler).mockResolvedValue('0xsig');
      const signer = walletConnectSigner('0xABC', request, MIT_AEQUITAS, undefined, umschalten);
      await expect(signer.signTypedData(V8_DOMAIN, { Register: [{ name: 'nonce', type: 'uint256' }] }, { nonce: 0n })).resolves.toBe('0xsig');
      expect(umschalten).toHaveBeenCalledTimes(1);
    }
  });

  it('ein langer Text haelt die Pruefung nicht auf', async () => {
    const beginn = Date.now();
    for (const text of ['error '.repeat(50_000) + 'x', '('.repeat(300_000), 'chain '.repeat(50_000), 'unknown chain' + ' '.repeat(486) + 'x', 'unknown chain' + ' '.repeat(300_000) + 'x', 'unknown chain' + ' '.repeat(500)]) {
      await expect(walletConnectSigner('0xABC', jest.fn().mockRejectedValue(new Error(text)), MIT_AEQUITAS).sendTransaction({ to: '0xDEF', value: 1n })).rejects.toBeInstanceOf(SendenUnklar);
    }
    expect(Date.now() - beginn).toBeLessThan(5_000);
  });

  // Die Seite wartet 120 s und meldet dann einen unklaren Ausgang.
  describe('dauert das Einrichten zu lange, geht die Ueberweisung nicht mehr hinaus', () => {
    beforeEach(() => { jest.useFakeTimers(); });
    afterEach(() => { jest.useRealTimers(); });
    it('die Grenze liegt unter der Frist der Seite', () => {
      const seite = /^const TIMEOUT_MS = ([0-9_]+);$/m.exec(require('fs').readFileSync(require('path').join(__dirname, '../../app/tresor.tsx'), 'utf8'));
      expect(SENDEN_BIS_MS).toBeLessThan(Number(seite![1].replace(/_/g, '')));
    });
    const nach = (ms: number) => jest.fn(async () => { jest.setSystemTime(Date.now() + ms); });

    it.each<[string, number, number]>([['kurz davor', SENDEN_BIS_MS - 1, 2], ['danach', SENDEN_BIS_MS, 1], ['Uhr zurueckgestellt', -5_000, 1]])('nach dem Umschalten: %s', async (_n, ms, anfragen) => {
      const request = jest.fn().mockRejectedValueOnce(unbekannt()).mockResolvedValue('0xhash');
      const senden = walletConnectSigner('0xABC', request, MIT_AEQUITAS, undefined, nach(ms)).sendTransaction({ to: '0xDEF', value: 1n });
      await (anfragen === 2 ? expect(senden).resolves.toBe('0xhash') : expect(senden).rejects.toThrow(SENDEN_ZU_SPAET));
      expect(request).toHaveBeenCalledTimes(anfragen);
    });

    it('nach dem ersten Einrichten des Netzes: gar keine Anfrage; eine Unterschrift geht weiter', async () => {
      const ketten: string[] = [];
      const request = jest.fn().mockResolvedValue('0xsig');
      const signer = walletConnectSigner('0xABC', request, () => ketten, async () => { await nach(SENDEN_BIS_MS)(); ketten.splice(0, 1, 'eip155:1926'); }, undefined);
      await expect(signer.sendTransaction({ to: '0xDEF', value: 1n })).rejects.toThrow(SENDEN_ZU_SPAET);
      expect(request).not.toHaveBeenCalled();
      ketten.length = 0;
      await expect(signer.signTypedData(V8_DOMAIN, { Register: [{ name: 'nonce', type: 'uint256' }] }, { nonce: 0n })).resolves.toBe('0xsig');
    });
  });

  it('ein unklarer Fehler beim Senden wird nie wiederholt, auch wenn er zuerst nach einer unbekannten Kette kommt', async () => {
    const request = jest.fn().mockRejectedValueOnce(unbekannt()).mockRejectedValueOnce(new Error('Verbindung weg'));
    const signer = walletConnectSigner('0xABC', request, MIT_AEQUITAS, undefined, jest.fn(async () => {}));
    await expect(signer.sendTransaction({ to: '0xDEF', value: 1n })).rejects.toBeInstanceOf(SendenUnklar);
    expect(request).toHaveBeenCalledTimes(2);
  });
});
