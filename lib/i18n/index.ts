import type { Translations } from './types';
import type { Locale } from './languages';
import en from './locales/en';
import de from './locales/de';
import es from './locales/es';
import fr from './locales/fr';
import pt from './locales/pt';
import ru from './locales/ru';
import zh from './locales/zh';
import ar from './locales/ar';
import hi from './locales/hi';
import id from './locales/id';
import it from './locales/it';
import tr from './locales/tr';

export const RESOURCES: Record<Locale, Translations> = { en, de, es, fr, pt, ru, zh, ar, hi, id, it, tr };

// Die gewaehlte Sprache fuer Texte ausserhalb von React, etwa die Meldung
// eines Fehlers, den eine Seite unveraendert zeigt (SCHLUESSEL_WEG in
// lib/wallet.ts). LanguageProvider setzt sie bei jedem Wechsel; bis dahin
// gilt Deutsch, die Standardsprache der App.
let gewaehlteSprache: Locale = 'de';

/** Merkt sich die gewaehlte Sprache; ruft LanguageProvider bei jedem Wechsel auf. */
export function spracheMerken(sprache: Locale): void {
  gewaehlteSprache = sprache;
}

/** Die Texte der gewaehlten Sprache (spracheMerken), fuer Code ausserhalb von React. */
export function gewaehlteTexte(): Translations {
  return RESOURCES[gewaehlteSprache];
}

export type { Translations };
export * from './languages';
