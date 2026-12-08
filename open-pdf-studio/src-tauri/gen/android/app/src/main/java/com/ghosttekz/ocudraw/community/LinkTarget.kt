package com.ghosttekz.ocudraw.community

// Which app a link from a drawing goes to (DocumentPlugin.openLink): a web
// address to the browser (ACTION_VIEW, CATEGORY_BROWSABLE), mail to the mail
// app (ACTION_SENDTO), a phone number to the dialer with the number filled in
// (ACTION_DIAL: nothing is called, so no permission). Anything else is
// refused. No Android classes here, so the JVM tests read it.
// The native side checks the same list first (src-tauri/src/open_target.rs).

enum class LinkKind { WEB, MAIL, PHONE }

data class LinkTarget(val kind: LinkKind, val url: String) {
  companion object {
    private const val MAX_LENGTH = 8192

    /** The target for `raw`, with its scheme in lower case (intent filters match it so), or null. */
    fun of(raw: String?): LinkTarget? {
      val text = raw?.trim() ?: return null
      if (text.isEmpty() || text.length > MAX_LENGTH || text.any { it.isISOControl() || it == ' ' }) return null
      val colon = text.indexOf(':')
      if (colon <= 0) return null
      val scheme = text.substring(0, colon).lowercase()
      if (!scheme.all { it in 'a'..'z' || it in '0'..'9' || it == '+' || it == '-' || it == '.' }) return null
      val rest = text.substring(colon + 1)
      val kind = when (scheme) {
        "http", "https" -> if (hasHost(rest)) LinkKind.WEB else return null
        "mailto" -> LinkKind.MAIL
        "tel" -> if (rest.isNotEmpty()) LinkKind.PHONE else return null
        else -> return null
      }
      return LinkTarget(kind, scheme + ":" + rest)
    }

    // Whether "//[user@]host[:port]/…" names a host.
    private fun hasHost(rest: String): Boolean {
      if (!rest.startsWith("//")) return false
      val authority = rest.substring(2).takeWhile { it != '/' && it != '?' && it != '#' }.substringAfterLast('@')
      return if (authority.startsWith("[")) authority.length > 2 else authority.substringBefore(':').isNotEmpty()
    }
  }
}
