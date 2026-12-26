// Quantengeld Weg A im echten Geraet: was Bezahlen und Empfangen vom Knoten und
// von der Wallet brauchen (lib/quantenSZahlung.ts, lib/quantenSEmpfang.ts,
// lib/quantenSDeckung.ts).

import { getBalance, getWirtschaftKonto } from './api';
import { walletNurEntsperrt } from './quantenSAutomatik';
import { kontostandAus, type DeckungWege } from './quantenSDeckung';
import { validatorenLesen, type Umgebung } from './quantenSInhaberin';
import { validatorKennung } from './quantenSStelle';
import type { ZahlungWege } from './quantenSZahlung';
import { tresorAdresseGelesen } from './tresor';
import { entsperrterSchluessel } from './wallet';

export function deckungWege(): DeckungWege {
  return {
    guthaben: async (adresse) => {
      const { balance } = await getBalance(adresse);
      return typeof balance === 'number' && Number.isFinite(balance) ? balance : null;
    },
    tresor: tresorAdresseGelesen,
    konto: getWirtschaftKonto,
  };
}

/** Die Wallet fragt nie selbst nach Biometrie. Der Validator ist der des eigenen Knotens, nie einer aus einer Vorlage. */
export function zahlungWege(u: Umgebung): ZahlungWege {
  return {
    wallet: walletNurEntsperrt(entsperrterSchluessel),
    kontostand: kontostandAus(deckungWege()),
    istMensch: async (adresse) => (await getBalance(adresse)).is_human === true,
    validatoren: async () => validatorenLesen((await validatorKennung(u)).validator),
  };
}
