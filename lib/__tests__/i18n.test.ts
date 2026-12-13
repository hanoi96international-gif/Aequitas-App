import { RESOURCES, LOCALES } from '../i18n';
import en from '../i18n/locales/en';

describe('translation resources', () => {
  // Ein in einer Sprache fehlender Schlüssel darf nicht als roher Pfad
  // ("bio.palmHint") auf dem Bildschirm landen: t() in LanguageContext gibt
  // für einen fehlenden Schlüssel den Pfad zurück, einen Rückfall auf
  // Englisch gibt es nicht (index.ts verschmilzt die Sprachen nicht). Darum
  // muss jeder englische Schlüssel in jeder Sprache stehen und Text haben.
  it('resolves every English key in every locale, with text', () => {
    for (const locale of LOCALES) {
      const table = RESOURCES[locale] as unknown as Record<string, Record<string, string>>;
      for (const [section, keys] of Object.entries(en as unknown as Record<string, Record<string, string>>)) {
        for (const key of Object.keys(keys)) {
          expect(typeof table[section]?.[key]).toBe('string');
          expect(table[section][key].length).toBeGreaterThan(0);
        }
      }
    }
  });

  /** Zeichenketten, die auf Deutsch bewusst englisch bleiben: eine Formel,
   *  ein Fachbegriff, die Marken-Zeile und der Name eines Dokuments, das
   *  selbst nur auf Englisch existiert. Sie zu übersetzen wäre nicht
   *  hilfreicher, sondern verwirrender. */
  const DELIBERATELY_ENGLISH = new Set([
    'onboarding.subtitle',
    'trade.ammTitle',
    'trade.ammFormula',
    'wallet.scanBtn',
    // Platzhalter fuer den Wiederherstellungscode: nur die Form, keine Sprache.
    'umzug.codeEingabe',
  ]);

  // Meldungen, die lib/ als Text eines Fehlers wirft (gewaehlteTexte), zeigen
  // manche Seiten gekuerzt, die kuerzesten auf 120 Zeichen (etwa
  // app/alter-buergen.tsx). Ein laengerer Text verloere dort sein Ende, und
  // das Ende sagt, was zu tun ist.
  it('wallet.schluesselWeg passt in jeder Sprache in 120 Zeichen', () => {
    const zuLang = LOCALES.filter((l) => RESOURCES[l].wallet.schluesselWeg.length > 120);
    expect(zuLang).toEqual([]);
  });

  // Die Meldung fuehrt zum Ausweg: Tab Wallet, Knopf "Schluessel
  // wiederherstellen". Beide muessen so heissen wie in der App.
  it('wallet.schluesselWeg nennt in jeder Sprache den Tab und den Knopf mit ihrem Namen', () => {
    const ohne = LOCALES.filter((l) => {
      const r = RESOURCES[l];
      return !r.wallet.schluesselWeg.includes(r.tabs.wallet) || !r.wallet.schluesselWeg.includes(r.wallet.schluesselTitel);
    });
    expect(ohne).toEqual([]);
  });

  // Deutsch ist die Standardsprache der App. Dort auf englischen Text
  // zurückzufallen wäre kein Randfall, sondern das, was die meisten Nutzer
  // zu sehen bekämen.
  it('has German text for every key, not English fallbacks', () => {
    const de = RESOURCES.de as unknown as Record<string, Record<string, string>>;
    const enTable = en as unknown as Record<string, Record<string, string>>;
    const identical: string[] = [];
    for (const [section, keys] of Object.entries(enTable)) {
      for (const [key, value] of Object.entries(keys)) {
        // Zeichenketten, die in beiden Sprachen gleich lauten dürfen (Namen,
        // Einheiten, Formeln), sind kurz; ein ganzer Satz nicht.
        const path = `${section}.${key}`;
        if (DELIBERATELY_ENGLISH.has(path)) continue;
        if (de[section]?.[key] === value && value.length > 24) {
          identical.push(path);
        }
      }
    }
    expect(identical).toEqual([]);
  });

  // Nr. 140: Gruende, aus denen der Zustand des Quanten-Tokens nicht zu lesen
  // ist (app/quanten-token.tsx, GRUND_TEXT). Jede Sprache hat eigenen Text,
  // keinen englischen und keinen leeren.
  const GRUENDE = ['qtGrundAnker', 'qtGrundChiffrat', 'qtGrundRest', 'qtGrundForm', 'qtGrundAblage', 'qtGrundSchluessel'] as const;
  it.each(LOCALES.filter((l) => l !== 'en'))('Nr. 140: %s hat eigenen Text für jeden Grund', (locale) => {
    const node = RESOURCES[locale].node as unknown as Record<string, string>;
    const enNode = en.node as unknown as Record<string, string>;
    for (const k of GRUENDE) {
      expect(node[k].trim().length).toBeGreaterThan(0);
      expect(node[k]).not.toBe(enNode[k]);
    }
  });
});

