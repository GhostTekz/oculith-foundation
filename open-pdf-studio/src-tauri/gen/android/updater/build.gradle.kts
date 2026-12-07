// The self-updater of the direct-distribution build (src-tauri/src/mobile_update.rs).
// Only the direct build depends on this module (app/build.gradle.kts,
// -Poculith.distribution=play leaves it out): a Play build has no install
// permission and no updater code.
plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.ghosttekz.ocudraw.community.update"
    compileSdk = 36
    defaultConfig {
        minSdk = 29
        consumerProguardFiles("proguard-rules.pro")
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
    kotlinOptions {
        jvmTarget = "1.8"
    }
}

dependencies {
    implementation(project(":tauri-android"))
    // InstallLedgerTest (plain JVM): ./gradlew :updater:testDebugUnitTest
    testImplementation("junit:junit:4.13.2")
}
