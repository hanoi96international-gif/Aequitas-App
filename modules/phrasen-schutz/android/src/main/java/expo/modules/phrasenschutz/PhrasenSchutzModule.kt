package expo.modules.phrasenschutz

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.os.PersistableBundle
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// ClipDescription.EXTRA_IS_SENSITIVE gibt es erst ab API 33; der Name wirkt auch auf aelteren Tastaturen, die ihn kennen.
private const val VERTRAULICH = "android.content.extra.IS_SENSITIVE"

/**
 * Kopiert ein Geheimnis (die Phrase) und leert es wieder. expo-clipboard kann
 * eine Kopie nicht als vertraulich kennzeichnen, und mit ihm liegen Lesen und
 * Leeren als zwei Aufrufe auseinander.
 */
class PhrasenSchutzModule : Module() {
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
  }
}
