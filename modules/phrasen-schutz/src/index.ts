import { requireNativeModule } from 'expo-modules-core';

/**
 * Was beim Leeren geschah: `geleert`; `fremd`: Es stand etwas anderes da und
 * bleibt; `unlesbar`: Android gibt die Zwischenablage nur der App mit Fokus,
 * oder sie ist leer.
 */
export type Leerung = 'geleert' | 'fremd' | 'unlesbar';

interface Nativ {
  kopieren(text: string, ablaufMs: number): Promise<void>;
  leerenWennNoch(text: string): Promise<Leerung>;
  verbergen(an: boolean): Promise<void>;
}

// Erst beim ersten Aufruf: Im Browser gibt es das Modul nicht.
let modul: Nativ | undefined;
const nativ = () => (modul ??= requireNativeModule<Nativ>('PhrasenSchutz'));

/**
 * Kopiert ein Geheimnis. iOS gibt die Kopie nicht an andere Geraete weiter und
 * loescht sie nach ablaufMs selbst. Android zeigt sie nicht in Vorschauen (ab
 * Android 13; aeltere Tastaturen, wenn sie das Kennzeichen kennen); die Frist
 * setzt dort die App mit leerenWennNoch durch. Nimmt das System die Kopie
 * nicht an, meldet Android einen Fehler; iOS hat dafuer keine Rueckgabe.
 */
export const kopieren = async (text: string, ablaufMs: number): Promise<void> => nativ().kopieren(text, ablaufMs);

/**
 * Nur Android: Leert die Zwischenablage, wenn noch genau dieser Text darin
 * steht. Vergleichen und Leeren folgen im selben nativen Aufruf direkt
 * aufeinander; im System sind es zwei Schritte, was genau dazwischen kopiert
 * wird, ginge verloren.
 */
export const leerenWennNoch = async (text: string): Promise<Leerung> => nativ().leerenWennNoch(text);

/**
 * Solange an gilt: Android laesst keine Bildschirmfotos und keine Aufnahme zu und
 * zeigt die App in der App-Uebersicht leer. iOS deckt sie dort zu;
 * Bildschirmfotos, Aufnahme und Spiegelung verhindert das dort nicht.
 */
export const verbergen = async (an: boolean): Promise<void> => nativ().verbergen(an);
