package com.ghosttekz.ocudraw.community

// A link from a drawing: which app it goes to, and what is refused
// (LinkTarget, DocumentPlugin.openLink).

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LinkTargetTest {
  @Test
  fun webMailAndPhoneAddressesGoToTheirApp() {
    assertEquals(LinkTarget(LinkKind.WEB, "https://example.com/a?b=c#d"), LinkTarget.of("https://example.com/a?b=c#d"))
    assertEquals(LinkTarget(LinkKind.WEB, "http://127.0.0.1:8080/"), LinkTarget.of("  http://127.0.0.1:8080/  "))
    assertEquals(LinkKind.MAIL, LinkTarget.of("mailto:estimator@example.com?subject=Bid%20set")?.kind)
    assertEquals(LinkKind.PHONE, LinkTarget.of("tel:+15551234567")?.kind)
  }

  @Test
  fun theSchemeIsInLowerCaseForTheIntentFilters() {
    assertEquals("https://EXAMPLE.COM/", LinkTarget.of("HTTPS://EXAMPLE.COM/")?.url)
    assertEquals("tel:+15551234567", LinkTarget.of("TEL:+15551234567")?.url)
  }

  @Test
  fun everythingElseIsRefused() {
    for (bad in listOf(
      null, "", "   ", "https://", "http:///path", "https:example.com", "tel:",
      "ftp://files.example.com/a.pdf", "file:///sdcard/Download/a.pdf",
      "content://com.android.providers.downloads.documents/document/1",
      "intent://scan/#Intent;scheme=zxing;package=com.example;end",
      "javascript:alert(1)", "market://details?id=com.example", "sms:+15551234567",
      "/sdcard/Download/a.pdf", "a.pdf", ":nothing",
      "https://example.com/\nsecond", "https://example.com/ a",
      "https://example.com/" + "x".repeat(9000),
    )) {
      assertNull(bad.toString(), LinkTarget.of(bad))
    }
  }
}
