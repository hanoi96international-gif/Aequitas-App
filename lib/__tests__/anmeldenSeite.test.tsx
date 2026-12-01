/**
 * app/anmelden.tsx: ungueltiger Link -> nur Hinweis, kein Knopf; kein Mensch ->
 * kein Knopf; sonst gross das Ziel (Hostname) und erst nach „Anmelden“ eine
 * Unterschrift und ein POST an genau dieses Ziel.
 */
import React from 'react';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

let mockParams: any = {};
let mockWallet: any = {};
jest.mock('expo-router', () => ({
  router: { canGoBack: () => false, back: jest.fn(), replace: jest.fn() },
  useLocalSearchParams: () => mockParams,
}));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }: any) => children }));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string) => k, lang: 'de' }) }));
jest.mock('@/contexts/WalletContext', () => ({ useWallet: () => mockWallet }));
jest.mock('@/lib/signer', () => ({ withTimeout: (p: Promise<any>) => p }));
jest.mock('@/lib/ketteLive', () => ({ ...jest.requireActual('@/lib/ketteLive'), signierChainId: async () => 1926 }));

import { ethers } from 'ethers';
import Anmelden from '../../app/anmelden';

function wallet(mensch: boolean) {
  const w = ethers.Wallet.createRandom();
  return { address: w.address, signer: { address: w.address, kind: 'local', signMessage: jest.fn((m: string) => w.signMessage(m)) }, balance: { is_human: mensch } };
}

const gueltig = () => ({
  ursprung: 'https://forum.example', nonce: 'ab'.repeat(16), bis: String(Math.floor(Date.now() / 1000) + 200), rueckweg: '/a',
});

async function seite() {
  let r: any;
  await act(async () => { r = TestRenderer.create(<Anmelden />); });
  return r;
}
const ids = (r: any) => r.root.findAll((n: any) => typeof n.props?.testID === 'string').map((n: any) => n.props.testID);

describe('Seite Anmelden', () => {
  const fetchSpy = jest.spyOn(global, 'fetch' as any);
  afterEach(() => fetchSpy.mockReset());

  it('ungueltiger Link: Hinweis, kein Knopf, nichts unterschrieben', async () => {
    mockWallet = wallet(true);
    for (const p of [{ ...gueltig(), ursprung: 'https://192.168.1.1' }, { ...gueltig(), rueckweg: '//boese.example' }, { ...gueltig(), bis: '1' }, {}]) {
      mockParams = p;
      const r = await seite();
      expect(ids(r)).toContain('an-ungueltig');
      expect(ids(r)).not.toContain('an-bestaetigen');
    }
    expect(mockWallet.signer.signMessage).not.toHaveBeenCalled();
  });

  it('kein bestaetigter Mensch: kein Knopf', async () => {
    mockWallet = wallet(false);
    mockParams = gueltig();
    const r = await seite();
    expect(ids(r)).toContain('an-kein-mensch');
    expect(ids(r)).not.toContain('an-bestaetigen');
  });

  it('Mensch: Ziel gross, Unterschrift erst nach dem Knopf, POST an genau das Ziel', async () => {
    mockWallet = wallet(true);
    mockParams = gueltig();
    const r = await seite();
    const zielText = r.root.find((n: any) => n.props?.testID === 'an-ziel' && n.props.children !== undefined);
    expect(zielText.props.children).toBe('forum.example');
    expect(mockWallet.signer.signMessage).not.toHaveBeenCalled();
    fetchSpy.mockResolvedValue(new Response('{"ok":true}', { status: 200 }) as any);
    const knopf = r.root.find((n: any) => n.props?.testID === 'an-bestaetigen' && n.props.onPress);
    await act(async () => { await knopf.props.onPress(); });
    expect(mockWallet.signer.signMessage).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect((fetchSpy.mock.calls[0] as any[])[0]).toBe('https://forum.example/a');
    expect(ids(r)).toContain('an-ergebnis');
    expect(ids(r)).not.toContain('an-bestaetigen');
  });
});
