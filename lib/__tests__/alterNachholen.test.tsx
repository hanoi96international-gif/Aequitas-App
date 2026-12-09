/**
 * components/AlterNachholen.tsx: Scheitert das Speichern des Merkzeichens
 * (lib/geraetSpeicher.ts wirft), bleibt die Karte offen und zeigt eine
 * Meldung. Ein zweiter Versuch, der gelingt, schliesst sie.
 */
import React from 'react';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

const mockSchreiben = jest.fn();
jest.mock('@/lib/geraetSpeicher', () => ({
  geraetLesen: jest.fn(async () => null),
  geraetSchreiben: (...a: unknown[]) => mockSchreiben(...a),
}));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string) => k, lang: 'de' }) }));
jest.mock('@/lib/altersregel', () => ({ ...jest.requireActual('@/lib/altersregel'), landAusGeraet: () => 'DE' }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }: any) => children }));

import { AlterNachholen } from '../../components/AlterNachholen';

async function karte() {
  let r: any;
  await act(async () => {
    r = TestRenderer.create(<AlterNachholen onLoeschen={() => {}} />);
  });
  return r;
}
const knopf = (r: any, id: string) => r.root.find((n: any) => n.props?.testID === id && n.props.onPress);
const text = (r: any) => JSON.stringify(r.toJSON());

describe('AlterNachholen', () => {
  beforeEach(() => mockSchreiben.mockReset());

  it('bleibt offen und meldet den Fehler, wenn das Speichern scheitert; der naechste Versuch schliesst sie', async () => {
    mockSchreiben.mockRejectedValueOnce(new Error('Schluesselbund: aequitas_alter_nachgeholt_v1 nicht geloescht'));
    const r = await karte();
    expect(text(r)).toContain('identity.alterNachholenTitel');
    await act(async () => {
      knopf(r, 'alter-nachholen-haken').props.onPress();
    });
    await act(async () => {
      await knopf(r, 'alter-nachholen-bestaetigen').props.onPress();
    });
    expect(mockSchreiben).toHaveBeenCalledWith('aequitas_alter_nachgeholt_v1', 'ja');
    expect(text(r)).toContain('identity.alterNachholenTitel');
    expect(text(r)).toContain('common.failedTryAgain');

    mockSchreiben.mockResolvedValueOnce(undefined);
    await act(async () => {
      await knopf(r, 'alter-nachholen-bestaetigen').props.onPress();
    });
    expect(mockSchreiben).toHaveBeenCalledTimes(2);
    expect(r.toJSON()).toBeNull();
  });

  it('ohne Haken speichert sie nichts', async () => {
    const r = await karte();
    await act(async () => {
      await knopf(r, 'alter-nachholen-bestaetigen').props.onPress();
    });
    expect(mockSchreiben).not.toHaveBeenCalled();
    expect(text(r)).toContain('identity.alterFehlt');
  });
});
