// Den Tresor einrichten, solange die App die Seed-Phrase ohnehin hat; sie
// speichert sie nicht. Zwei Stellen: nach dem Anlegen oder dem Import einer
// Wallet (contexts/WalletContext.tsx) und nach dem Wiederherstellen ihres
// Schluessels (app/schluessel-wiederherstellen.tsx). Eine Aenderung der
// Biometrie macht den Schluessel der Wallet und den Seed des Tresors zugleich
// ungueltig.
import { withTimeout } from './signer';
import { tresorAndererWallet, tresorEinrichten, tresorMarke } from './tresor';

/** So lange wartet die App auf den Tresor, die Abfrage der Biometrie eingeschlossen. */
export const TRESOR_FRIST_MS = 60_000;

/**
 * Richtet den Tresor der Wallet mit der Eingabe ein (tresorEinrichten). Der
 * Aufruf kommt erst, wenn die Wallet abgelegt ist: Steht schon eine andere
 * Wallet auf dem Geraet, wirft das Ablegen vorher, und deren Tresor bleibt.
 * Gibt true zurueck, wenn der Tresor steht. Ist die Eingabe ein privater
 * Schluessel, gibt es keinen Tresor (tresorEinrichten gibt null zurueck und
 * schreibt nichts).
 *
 * Der Seed des Tresors gilt fuer das ganze Geraet. Weiss das Geraet, dass eine
 * andere Wallet hier einen Tresor hat (etwa eine per WalletConnect verbundene)
 * oder haben kann (tresorAndererWallet, dort auch die Grenze), ersetzt die
 * Funktion ihn nicht, sondern laesst diese Wallet ohne Tresor.
 *
 * Wirft nie und wartet hoechstens TRESOR_FRIST_MS: Scheitert das Einrichten
 * (etwa, weil die Person die Biometrie abbricht) oder antwortet das Geraet
 * nicht, gibt sie false zurueck, und die Person kann den Tresor auf seiner
 * Seite mit der Phrase einrichten (app/tresor.tsx). Antwortet das Geraet nach
 * der Frist doch noch, richtet tresorEinrichten den Tresor fertig ein, ausser
 * die Wallet wurde seit marke (tresorMarke) entfernt.
 */
export async function tresorGleichEinrichten(eingabe: string, address: string, marke = tresorMarke()): Promise<boolean> {
  let vorbei = false;
  const einrichten = async () => {
    const anderer = await tresorAndererWallet(address);
    // Nach der Frist faengt es nicht mehr an.
    return !anderer && !vorbei && (await tresorEinrichten(eingabe, address, marke)) !== null;
  };
  try {
    return await withTimeout(einrichten(), TRESOR_FRIST_MS, 'tresor_frist');
  } catch {
    return false;
  } finally {
    vorbei = true;
  }
}
