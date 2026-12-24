import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import java.util.Properties

plugins {
    alias(libs.plugins.kotlinMultiplatform)
    alias(libs.plugins.androidApplication)
    alias(libs.plugins.composeMultiplatform)
    alias(libs.plugins.composeCompiler)
}

// Release signing is loaded from environment variables or the git-ignored
// mobile/keystore.properties. When neither is present (fresh clone, other
// developer machines) configuration stays valid and only release signing is
// skipped — no keystore or secret ever belongs in git.
val keystoreProperties = Properties().apply {
    val propsFile = rootProject.file("keystore.properties")
    if (propsFile.isFile)
        propsFile.inputStream().use { load(it) }
}
fun signingSetting(propertyName: String, envName: String): String? =
    (System.getenv(envName) ?: keystoreProperties.getProperty(propertyName))?.trim()?.takeIf { it.isNotEmpty() }
fun resolveReleaseStore(raw: String?): File? {
    if (raw.isNullOrBlank())
        return null
    val direct = File(raw)
    val candidates = if (direct.isAbsolute) listOf(direct) else listOf(rootProject.file(raw), file(raw))
    return candidates.firstOrNull { it.isFile }
}
val releaseStoreFile = resolveReleaseStore(signingSetting("storeFile", "RAYOMAND_KEYSTORE_PATH"))
val releaseStorePassword = signingSetting("storePassword", "RAYOMAND_KEYSTORE_PASSWORD")
val releaseKeyAlias = signingSetting("keyAlias", "RAYOMAND_KEY_ALIAS")
val releaseKeyPassword = signingSetting("keyPassword", "RAYOMAND_KEY_PASSWORD")
val hasReleaseSigning = releaseStoreFile != null && releaseStorePassword != null && releaseKeyAlias != null && releaseKeyPassword != null

kotlin {
    androidTarget {
        compilerOptions { jvmTarget.set(JvmTarget.JVM_17) }
    }
    listOf(iosX64(), iosArm64(), iosSimulatorArm64()).forEach { target ->
        target.binaries.framework {
            baseName = "ComposeApp"
            isStatic = true
        }
    }

    sourceSets {
        val commonMain by getting {
            dependencies {
                implementation(project(":shared"))
                implementation(compose.runtime)
                implementation(compose.foundation)
                implementation(compose.material3)
                implementation(compose.materialIconsExtended)
                implementation(compose.ui)
                implementation(compose.components.resources)
            }
        }
        val androidMain by getting {
            dependencies {
                implementation(libs.androidx.activity.compose)
                implementation(libs.multiplatform.settings)
                implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
            }
        }
    }
}

android {
    namespace = "com.rayomand.mobile"
    compileSdk = libs.versions.androidCompileSdk.get().toInt()

    defaultConfig {
        applicationId = "com.rayomand.mobile"
        minSdk = libs.versions.androidMinSdk.get().toInt()
        targetSdk = libs.versions.androidTargetSdk.get().toInt()
        versionCode = 4
        versionName = "1.3.0"
    }
    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = requireNotNull(releaseStoreFile)
                storePassword = requireNotNull(releaseStorePassword)
                keyAlias = requireNotNull(releaseKeyAlias)
                keyPassword = requireNotNull(releaseKeyPassword)
            }
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            if (hasReleaseSigning)
                signingConfig = signingConfigs.getByName("release")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    packaging { resources.excludes += "/META-INF/{AL2.0,LGPL2.1}" }
}
