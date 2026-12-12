/**
 * contexts/LanguageContext.tsx: Die gewaehlte Sprache gilt auch fuer Texte
 * ausserhalb von React (gewaehlteTexte in lib/i18n), etwa die Meldung
 * SCHLUESSEL_WEG von unlockWallet, die viele Seiten unveraendert zeigen.
 * Beim Start kommt die gespeicherte Sprache, danach jeder Wechsel.
 */
import React from 'react';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

let mockGespeichert: string | null = null;
jest.mock('@/lib/geraetSpeicher', () => ({
  geraetLesen: jest.fn(async () => mockGespeichert),
  geraetSchreiben: jest.fn(async () => {}),
}));

import { LanguageProvider, useLanguage } from '@/contexts/LanguageContext';
import { gewaehlteTexte, RESOURCES, spracheMerken, type Locale } from '@/lib/i18n';

let wechseln: (l: Locale) => void = () => {};
function Wechsler() {
  wechseln = useLanguage().setLang;
  return null;
}

async function starten() {
  await act(async () => {
    TestRenderer.create(
      <LanguageProvider>
        <Wechsler />
      </LanguageProvider>,
    );
  });
}

afterEach(() => {
  spracheMerken('de');
  mockGespeichert = null;
});

describe('gewaehlte Sprache ausserhalb von React', () => {
  it('ohne gespeicherte Sprache: Deutsch', async () => {
    spracheMerken('en');
    await starten();
    expect(gewaehlteTexte()).toBe(RESOURCES.de);
  });

  it('die gespeicherte Sprache gilt nach dem Start', async () => {
    mockGespeichert = 'fr';
    await starten();
    expect(gewaehlteTexte()).toBe(RESOURCES.fr);
  });

  it('jeder Wechsel gilt sofort, auch fuer die Meldung der Wallet', async () => {
    await starten();
    await act(async () => wechseln('tr'));
    expect(gewaehlteTexte().wallet.schluesselWeg).toBe(RESOURCES.tr.wallet.schluesselWeg);
    await act(async () => wechseln('ar'));
    expect(gewaehlteTexte()).toBe(RESOURCES.ar);
  });

  it('eine gespeicherte Sprache, die die App nicht kennt, aendert nichts', async () => {
    mockGespeichert = 'xx';
    await starten();
    expect(gewaehlteTexte()).toBe(RESOURCES.de);
  });
});
