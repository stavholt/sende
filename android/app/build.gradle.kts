import java.util.Properties

plugins {
    id("com.android.application")
}

/** Settings that stay on this computer and out of git. */
fun localProps(name: String) = Properties().apply {
    rootProject.file(name).takeIf { it.exists() }?.inputStream()?.use { load(it) }
}

val keys = localProps("keystore.properties")
// The server for "Over the internet" (see ../rooms). Without it that choice is hidden.
val rooms: String = localProps("rooms.properties").getProperty("url", "")

android {
    namespace = "com.stavholt.sende"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.stavholt.sende"
        minSdk = 29 // Android 10
        targetSdk = 36
        versionCode = 1
        versionName = "1.0.0"
    }

    signingConfigs {
        if (keys.isNotEmpty()) create("own") {
            storeFile = rootProject.file(keys.getProperty("storeFile"))
            storePassword = keys.getProperty("storePassword")
            keyAlias = keys.getProperty("keyAlias")
            keyPassword = keys.getProperty("keyPassword") ?: keys.getProperty("storePassword")
        }
    }

    buildTypes {
        getByName("debug") { buildConfigField("String", "ROOMS_URL", "\"$rooms\"") }
        getByName("release") {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            // Never a test server on this computer.
            buildConfigField("String", "ROOMS_URL", "\"${rooms.takeIf { it.startsWith("https://") } ?: ""}\"")
            // Without your own key the app still installs for testing, but nobody can update it with another build.
            signingConfig = signingConfigs.findByName("own") ?: signingConfigs.getByName("debug")
        }
    }

    buildFeatures { buildConfig = true }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("androidx.core:core:1.16.0")
    implementation("com.google.zxing:core:3.5.3")
    implementation("com.google.android.gms:play-services-mlkit-document-scanner:16.0.0-beta1")
    // Newer than the scanner asks for, and what it was tested with.
    implementation("com.google.android.gms:play-services-basement:18.9.0")
    implementation("com.google.android.gms:play-services-base:18.5.0")
    implementation("com.google.android.gms:play-services-tasks:18.4.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303") // Android has this built in; tests on the computer need it
}
