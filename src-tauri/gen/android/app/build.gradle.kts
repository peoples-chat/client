import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
}

// Builds without Firebase credentials stay possible. They have no push: see plugins/push/README.md.
if (file("google-services.json").exists()) {
    apply(plugin = "com.google.gms.google-services")
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

// A release build is signed with the upload key when the release workflow provides one (Google Play re-signs with the app
// key); without it the build stays unsigned, as local builds are.
val uploadKeystore = System.getenv("ANDROID_KEYSTORE_PATH")?.takeIf { it.isNotEmpty() && file(it).exists() }

// Without it the app builds, and every call fails: stop the build instead.
val webrtcJar = file("libs/libwebrtc.jar")
tasks.matching { it.name == "preBuild" }.configureEach {
    // A local value: the configuration cache cannot keep a reference to the script.
    val jar = webrtcJar
    doFirst {
        if (!jar.exists()) {
            throw GradleException(
                "${jar.path} is missing: run `node scripts/webrtc-engine.ts aarch64-linux-android` (docs/calls.md)",
            )
        }
    }
}

android {
    compileSdk = 37
    ndkVersion = "29.0.14206865"
    namespace = "dk.alexandra.peoples.chat"
    defaultConfig {
        applicationId = "dk.alexandra.peoples.chat"
        minSdk = 26
        targetSdk = 36
        versionCode = tauriProperties.getProperty("tauri.android.versionCode", "1").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "1.0")
    }
    signingConfigs {
        if (uploadKeystore != null) {
            create("upload") {
                storeFile = file(uploadKeystore)
                storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("ANDROID_KEY_ALIAS")
                keyPassword = System.getenv("ANDROID_KEY_PASSWORD")
            }
        }
    }
    buildTypes {
        getByName("debug") {
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            // Its libraries keep their symbols: see androidComponents below. A `packaging` block here would be the
            // android block's, for every build type, and kept them in the release too (#1098: 118 MB, not stripped).
        }
        getByName("release") {
            if (uploadKeystore != null) {
                signingConfig = signingConfigs.getByName("upload")
            }
            // The App Bundle carries the Rust library's symbol table (BUNDLE-METADATA), so that Google Play shows crashes
            // with function names; the library in the app is stripped, as every release library is (#1098).
            ndk {
                debugSymbolLevel = "SYMBOL_TABLE"
            }
            optimization {
               enable = true
            }
            proguardFiles(
                *fileTree(".") {
                  include("**/*.pro")
                  exclude("build/**")
                }.files.toTypedArray()
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
    buildFeatures {
        buildConfig = true
    }
}

// Only the debug build keeps its libraries' symbols, for the debugger; Gradle strips the release's (#1098).
androidComponents {
    onVariants(selector().withBuildType("debug")) { variant ->
        variant.packaging.jniLibs.keepDebugSymbols.addAll(
            listOf("*/arm64-v8a/*.so", "*/armeabi-v7a/*.so", "*/x86/*.so", "*/x86_64/*.so"),
        )
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

rust {
    rootDirRel = "../../../"
}

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    // The Java side of the call engine's audio device (Google's libwebrtc, LiveKit's build, Apache-2.0), from the engine
    // the build prepared: scripts/webrtc-engine.ts copies it here. Never committed. docs/calls.md, "Android".
    implementation(files(webrtcJar))
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = file("tauri.build.gradle.kts"))
