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
# Fail-closed: Fehlt das Manifest, ist es nicht lesbar oder ist die Variante
# unbekannt, bricht es ab.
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
    "android.permission.ACCESS_WIFI_STATE",      # netinfo
    "android.permission.CAMERA",                 # Aufnahme, QR-Codes
    "android.permission.USE_BIOMETRIC",          # App-Sperre
    "android.permission.USE_FINGERPRINT",        # App-Sperre vor Android 9
    "android.permission.VIBRATE",                # expo-haptics
    "android.permission.MODIFY_AUDIO_SETTINGS",  # expo-audio: Toene der Aufnahme
    "android.permission.FOREGROUND_SERVICE",     # expo-audio
    "android.permission.WAKE_LOCK",              # aus einer Android-Bibliothek (AAR); haelt nur wach
}
# Die Expo-Vorlage traegt es nur im Debug-Bau ein, in einem eigenen Manifest mit
# Vorrang vor app.json (die Fehleranzeige von React Native).
NUR_DEBUG = {"android.permission.SYSTEM_ALERT_WINDOW"}
ANDROID = "{http://schemas.android.com/apk/res/android}"


def fehler(titel, text):
    print(f"::error title={titel}::{text}")
    sys.exit(1)


pfad, variante = sys.argv[1:]
with open(pfad, "rb") as f:
    roh = f.read(4_000_001)
if len(roh) > 4_000_000 or b"<!DOCTYPE" in roh or b"<!ENTITY" in roh:
    fehler("Manifest unlesbar", "zu gross oder mit eigener Dokumentart")
try:
    wurzel = ET.fromstring(roh)
except ET.ParseError as e:
    fehler("Manifest unlesbar", str(e))
if wurzel.tag != "manifest" or not wurzel.get("package"):
    fehler("Manifest unlesbar", "kein manifest mit package")

erlaubt = set(ERLAUBT)
# Eigenes Recht der App (androidx.core), fuer keine andere App erreichbar.
erlaubt.add(wurzel.get("package") + ".DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION")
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
