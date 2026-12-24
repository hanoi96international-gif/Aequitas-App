package expo.modules.phrasenschutz

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.os.PersistableBundle
import android.view.WindowManager
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// ClipDescription.EXTRA_IS_SENSITIVE gibt es erst ab API 33; der Name wirkt auch auf aelteren Tastaturen, die ihn kennen.
private const val VERTRAULICH = "android.content.extra.IS_SENSITIVE"

/**
 * Kopiert ein Geheimnis (die Phrase) und leert es wieder. expo-clipboard kann
 * eine Kopie nicht als vertraulich kennzeichnen, und mit ihm liegen Lesen und
 * Leeren als zwei Aufrufe auseinander. Dazu haelt es den Bildschirm vertraulich,
 * solange eine Phrase zu sehen ist.
 */
class PhrasenSchutzModule : Module() {
  // Nur auf dem Hauptthread gelesen und geschrieben.
  private var verbirgt = false

  // FLAG_SECURE: kein Bildschirmfoto, keine Aufnahme, keine Vorschau in der App-Uebersicht.
  private fun anwenden() {
    val fenster = appContext.currentActivity?.window ?: return
    if (verbirgt) {
      fenster.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    } else {
      fenster.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }
  }

  private val zwischenablage: ClipboardManager
    get() {
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      return context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    }

  override fun definition() = ModuleDefinition {
    Name("PhrasenSchutz")

    // Android kennt keine Frist je Kopie; die setzt die App durch (leerenWennNoch).
    AsyncFunction("kopieren") { text: String, _: Double ->
      val kopie = ClipData.newPlainText(null, text)
      kopie.description.extras = PersistableBundle().apply { putBoolean(VERTRAULICH, true) }
      zwischenablage.setPrimaryClip(kopie)
    }

    AsyncFunction("leerenWennNoch") { text: String ->
      val ablage = zwischenablage
      val da = ablage.primaryClip
      if (da == null || da.itemCount == 0) {
        return@AsyncFunction "unlesbar"
      }
      if (da.getItemAt(0).text?.toString() != text) {
        return@AsyncFunction "fremd"
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        ablage.clearPrimaryClip()
      } else {
        ablage.setPrimaryClip(ClipData.newPlainText(null, ""))
      }
      return@AsyncFunction "geleert"
    }

    AsyncFunction("verbergen") { an: Boolean ->
      verbirgt = an
      anwenden()
    }.runOnQueue(Queues.MAIN)

    // Wird nur das JavaScript neu geladen, bleibt das Fenster und behielte das Kennzeichen.
    // Der Block auf dem Hauptthread laeuft spaeter; der appContext kann dann schon weg sein.
    OnDestroy {
      val activity = appContext.currentActivity
      activity?.runOnUiThread {
        activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
      }
    }

    // Eine neu angelegte Activity hat ein neues Fenster ohne das Kennzeichen.
    OnActivityEntersForeground {
      if (verbirgt) {
        anwenden()
      }
    }
  }
}
