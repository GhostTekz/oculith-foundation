import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
}

// Distribution: "direct" (GitHub Releases, self-updating) or "play" (Play
// Store: Play policy forbids self-updates, so no updater module and no
// install permission). Build a Play APK with -Poculith.distribution=play and
// the Rust feature play-store.
val distribution = (findProperty("oculith.distribution") as String?) ?: "direct"

val releaseTest = System.getenv("OCULITH_RELEASETEST") == "1"
if (releaseTest && System.getenv("OCULITH_KEYSTORE") != null) {
    throw GradleException("OCULITH_RELEASETEST and OCULITH_KEYSTORE together: a release-test build is never signed with the release key")
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

android {
    compileSdk = 36
    namespace = "com.ghosttekz.ocudraw.community"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "com.ghosttekz.ocudraw.community"
        minSdk = 29
        targetSdk = 36
        // Explicit and only growing (scripts/android-version-code.mjs): Tauri's
        // code from the version collides once a CI run number passes 999.
        versionCode = System.getenv("OCULITH_VERSION_CODE")?.toIntOrNull()
            ?: tauriProperties.getProperty("tauri.android.versionCode", "1").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "1.0")
        buildConfigField("String", "DISTRIBUTION", "\"$distribution\"")
        // The release-test build (scripts/android-releasetest-apk.mjs): the
        // release build exactly (R8, release Rust), debug-signed, with the
        // WebView's debugging port so the acceptance suites can drive it.
        // Never together with the release key (checked below).
        buildConfigField("boolean", "WEBVIEW_DEBUG", if (releaseTest) "true" else "false")
    }
    // The release key (OCULITH_KEYSTORE, a PKCS12 file kept outside the
    // repository; its passwords from the environment). Without it a release
    // build stays unsigned. Every release must use the same key: Android only
    // installs an update signed like the installed app.
    val releaseKeystore = System.getenv("OCULITH_KEYSTORE")
    signingConfigs {
        if (releaseKeystore != null) {
            create("release") {
                storeFile = file(releaseKeystore)
                storeType = "pkcs12"
                storePassword = System.getenv("OCULITH_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("OCULITH_KEY_ALIAS") ?: "oculith-release"
                keyPassword = System.getenv("OCULITH_KEY_PASSWORD") ?: System.getenv("OCULITH_KEYSTORE_PASSWORD")
            }
        }
    }
    buildTypes {
        getByName("debug") {
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            packaging {                jniLibs.keepDebugSymbols.add("*/arm64-v8a/*.so")
                jniLibs.keepDebugSymbols.add("*/armeabi-v7a/*.so")
                jniLibs.keepDebugSymbols.add("*/x86/*.so")
                jniLibs.keepDebugSymbols.add("*/x86_64/*.so")
            }
        }
        getByName("release") {
            if (releaseKeystore != null) signingConfig = signingConfigs.getByName("release")
            else if (releaseTest) signingConfig = signingConfigs.getByName("debug")
            isMinifyEnabled = true
            proguardFiles(
                *fileTree(".") { include("**/*.pro") }
                    .plus(getDefaultProguardFile("proguard-android-optimize.txt"))
                    .toList().toTypedArray()
            )
        }
    }
    kotlinOptions {
        jvmTarget = "1.8"
    }
    buildFeatures {
        buildConfig = true
    }
}

rust {
    rootDirRel = "../../../"
}

dependencies {
    if (distribution != "play") implementation(project(":updater"))
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = "tauri.build.gradle.kts")