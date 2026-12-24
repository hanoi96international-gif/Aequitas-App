#!/usr/bin/env bash
# Prueft nach dem Bau (build-apk.yml), dass die App nur die Rechte verlangt, die
# hier mit ihrem Grund stehen. Jedes andere bricht den Bau ab, auch eines, das
# niemand vorhergesehen hat.
#
# Bibliotheken und die Expo-Vorlage tragen Rechte von selbst ins Manifest ein;
# app.json entfernt die unnoetigen (blockedPermissions). Bis 1.18.6 stand
# RECORD_AUDIO u. a. in jeder APK, ohne dass die App es brauchte -- Google fragt
# nach jedem sensiblen Recht, und ein unnoetiges ist ein Grund zur Ablehnung.
#
# Gelesen wird mit einem XML-Leser, nicht mit einem Muster: Reihenfolge der
# Attribute, Zeilenumbrueche, Anfuehrungszeichen und Zeichenverweise aendern
# nichts am Ergebnis.
#
# Fail-closed: Fehlt das Manifest, ist es nicht lesbar, gehoert es einer anderen
# App oder ist die Variante unbekannt, bricht es ab. Auch eine gemeinsame
# Nutzerkennung (sharedUserId) bricht ab: Die App teilte damit die Rechte jeder
# App mit derselben Signatur.
#
# Aufruf: berechtigungen_pruefen.sh MANIFEST VARIANTE
#   MANIFEST = zusammengefuehrtes AndroidManifest.xml der gebauten Variante
#   VARIANTE = release, bundle oder debug
set -euo pipefail
export LC_ALL=C.UTF-8

fehler() { echo "::error title=$1::$2"; exit 1; }

[ "$#" -eq 2 ] || fehler "Falscher Aufruf" "berechtigungen_pruefen.sh MANIFEST VARIANTE"
manifest="$1"; variante="$2"
case "$variante" in
  release|bundle|debug) ;;
  *) fehler "Unbekannte Variante" "'$variante', erwartet release, bundle oder debug" ;;
esac
[ -s "$manifest" ] || fehler "Manifest fehlt" "Kein zusammengefuehrtes Manifest der Variante $variante gefunden; die Pruefung der Berechtigungen kann nicht laufen."
echo "Manifest: $manifest"

python3 -I - "$manifest" "$variante" <<'PY' || exit 1
import sys
import xml.etree.ElementTree as ET

ERLAUBT = {
    "android.permission.INTERNET",               # Knoten, Dienste, WalletConnect
    "android.permission.ACCESS_NETWORK_STATE",   # netinfo: ob es Netz gibt
    "android.permission.ACCESS_WIFI_STATE",      # netinfo, ueber die Pakete von WalletConnect
    "android.permission.CAMERA",                 # Aufnahme, QR-Codes
    "android.permission.USE_BIOMETRIC",          # App-Sperre
    "android.permission.USE_FINGERPRINT",        # App-Sperre vor Android 9
    "android.permission.VIBRATE",                # expo-haptics
    "android.permission.MODIFY_AUDIO_SETTINGS",  # expo-audio: Toene der Aufnahme
    "android.permission.WAKE_LOCK",              # aus einer Android-Bibliothek (AAR, welche: siehe Log des Baus); haelt nur wach
}
# Die Expo-Vorlage traegt es nur im Debug-Bau ein, in einem eigenen Manifest mit
# Vorrang vor app.json (die Fehleranzeige von React Native).
NUR_DEBUG = {"android.permission.SYSTEM_ALERT_WINDOW"}
ANDROID = "{http://schemas.android.com/apk/res/android}"
APP = "digital.aequitas.app"


def fehler(titel, text):
    print(f"::error title={titel}::{text}")
    sys.exit(1)


pfad, variante = sys.argv[1:]
with open(pfad, "rb") as f:
    roh = f.read(4_000_001)
if len(roh) > 4_000_000:
    fehler("Manifest unlesbar", "zu gross")
# Nur UTF-8: Sonst saehe die Suche nach der Dokumentart in einer anderen
# Kodierung nichts, der XML-Leser aber schon. UTF-16 ohne Kennung am Anfang ist
# auch gueltiges UTF-8, aber voller Nullzeichen, die es in XML nicht gibt.
try:
    text = roh.decode("utf-8")
except UnicodeDecodeError:
    text = "\0"
if "\0" in text:
    fehler("Manifest unlesbar", "kein UTF-8")
if "<!DOCTYPE" in text or "<!ENTITY" in text:
    fehler("Manifest unlesbar", "mit eigener Dokumentart")
try:
    wurzel = ET.fromstring(text)
except ET.ParseError as e:
    fehler("Manifest unlesbar", str(e))
if wurzel.tag != "manifest" or wurzel.get("package") != APP:
    fehler("Falsches Manifest", "kein manifest von " + APP)
if any(a.rsplit("}", 1)[-1] == "sharedUserId" for a in wurzel.attrib):
    fehler("Gemeinsame Nutzerkennung", "sharedUserId steht im Manifest")

erlaubt = set(ERLAUBT)
# Eigenes Recht der App (androidx.core), fuer keine andere App erreichbar.
erlaubt.add(APP + ".DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION")
if variante == "debug":
    erlaubt |= NUR_DEBUG

verlangt = set()
for e in wurzel.iter():
    # uses-permission, uses-permission-sdk-23, uses-permission-sdk-m
    if not isinstance(e.tag, str) or not e.tag.rsplit("}", 1)[-1].startswith("uses-permission"):
        continue
    name = e.get(ANDROID + "name")
    if not name:
        fehler("Manifest unlesbar", "uses-permission ohne android:name")
    verlangt.add(name)
print("\n".join(ascii(n)[1:-1] for n in sorted(verlangt)))
zuviel = sorted(verlangt - erlaubt)
if zuviel:
    fehler(
        "Unnoetige Berechtigung",
        " ".join(ascii(n)[1:-1] for n in zuviel)
        + " -- in app.json unter android.blockedPermissions eintragen oder hier mit Grund erlauben.",
    )
PY
