plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
    // Consumes the profile the `:baselineprofile` module generates and packs
    // it into the APK's assets, where ProfileInstaller finds it.
    alias(libs.plugins.androidx.baselineprofile)
    // Room's annotation processor, and the plugin that exports its schema.
    alias(libs.plugins.ksp)
    alias(libs.plugins.androidx.room)
    // Screenshot tests: `recordRoborazzi<Brand>Debug` writes the PNGs.
    alias(libs.plugins.roborazzi)
}

/**
 * A release value, from a Gradle property or the environment.
 *
 * Property first so `-P<brand>.versionCode=42` beats a stale shell export,
 * which is the order somebody debugging a wrong version number expects.
 */
fun releaseString(property: String, variable: String): String? =
    (project.findProperty(property) as String?)?.takeIf { it.isNotBlank() }
        ?: System.getenv(variable)?.takeIf { it.isNotBlank() }

fun releaseInt(property: String, variable: String): Int? =
    releaseString(property, variable)?.toIntOrNull()

/** A Kotlin/Java string literal, for `buildConfigField`. */
fun literal(value: String): String =
    "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\""

/**
 * Firebase's client configuration — for push — from the build, never from a
 * committed google-services.json, under the brand's own names:
 * `-P<brand>.firebase.appId` or `<BRAND>_FIREBASE_APP_ID` (for RESPOK,
 * `-Prespok.firebase.appId` or `RESPOK_FIREBASE_APP_ID`), and so on.
 *
 * A build without these is a build without push of its own: the app then
 * takes the project Super Admin names, which is what every release, every
 * fork, every CI run and every debug build on a laptop wants. A value set
 * here wins over Super Admin's (`core/push/PushConfig.kt`), which is why each
 * brand reads only its own: the other brand's exported in a shell must never
 * send this brand's phones to that brand's Firebase project.
 */
fun com.android.build.api.dsl.VariantDimension.firebase(brand: String, env: String) {
    fun value(property: String, variable: String) =
        literal(releaseString("$brand.firebase.$property", "${env}_FIREBASE_$variable") ?: "")
    buildConfigField("String", "FIREBASE_APP_ID", value("appId", "APP_ID"))
    buildConfigField("String", "FIREBASE_API_KEY", value("apiKey", "API_KEY"))
    buildConfigField("String", "FIREBASE_PROJECT_ID", value("projectId", "PROJECT_ID"))
    buildConfigField("String", "FIREBASE_SENDER_ID", value("senderId", "SENDER_ID"))
}

/**
 * Whether this invocation is producing an App Bundle rather than APKs.
 *
 * Read from the tasks actually asked for, because the two cannot both be
 * configured: see the note in `splits`. Only the task's own name is matched,
 * so a path like `:app:bundleRespokRelease` counts and an unrelated `:app:assemble`
 * does not.
 */
val buildingAppBundle: Boolean = gradle.startParameter.taskNames.any {
    it.substringAfterLast(':').startsWith("bundle")
}

android {
    // The code's package, the same for both brands and named after neither:
    // R, BuildConfig, the ProGuard keep rules, the Room schema folder and the
    // baseline profile all name classes by it, so it is in every APK. What a
    // phone knows an app by is the applicationId, which each brand sets below.
    namespace = "com.platform.app"
    compileSdk = 37

    defaultConfig {
        // Android 7.0. The market this ships to keeps devices far longer than
        // the Play Store's own charts suggest (ADR-003).
        minSdk = 24
        targetSdk = 37

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"

        ndk {
            // The four ABIs that exist.
            //
            // WebRTC and JNA between them ship native libraries for seven,
            // including mips, mips64 and armeabi — architectures Android
            // stopped supporting in 2019, 2019 and 2019 respectively. Nothing
            // this app will ever be installed on can run them, and they are
            // 51MB of a 74MB debug APK.
            //
            // x86 and x86_64 stay because they are what every emulator is,
            // and a developer build that cannot run on the machine it was
            // built on is a developer build nobody tests.
            abiFilters += listOf("armeabi-v7a", "arm64-v8a", "x86", "x86_64")
        }
    }

    /**
     * A brand's release key, from the environment: `<ENV>_KEYSTORE`,
     * `<ENV>_KEYSTORE_PASSWORD`, `<ENV>_KEY_ALIAS` and `<ENV>_KEY_PASSWORD`
     * (`RESPOK_KEYSTORE` and so on for RESPOK). Each flavor below asks for its
     * own, and only its own.
     *
     * No keystore, no password and no alias is committed. A release build
     * on a machine without them produces an unsigned APK, which is the
     * correct outcome: an unsigned artifact cannot be installed by
     * accident, whereas one signed with a key from the repository can be
     * installed by anybody who has ever cloned it.
     *
     * The Iranian edition's is the key every one of its releases so far was
     * signed with, and must stay so: a phone refuses an update signed by
     * another.
     */
    fun releaseKey(brand: String, env: String) =
        signingConfigs.create("${brand}Release") {
            val store = System.getenv("${env}_KEYSTORE")
            if (store != null && file(store).exists()) {
                storeFile = file(store)
                storePassword = System.getenv("${env}_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("${env}_KEY_ALIAS")
                keyPassword = System.getenv("${env}_KEY_PASSWORD")
            }
        }.takeIf { it.storeFile != null }

    /**
     * Two apps from one source, installable side by side: the Iranian edition
     * (the first block) and RESPOK (the International edition, respok.app).
     * The Windows app makes the same split with `Brand.cs`, the Mac app with
     * its `Respok` target; `core/AppBrand.kt` reads what is set here.
     *
     * Everything that differs is in these two blocks or in each flavor's own
     * source set (`src/<flavor>`: name, icons, launch colours, the copy that
     * names the product, manifest entries); `src/main` is shared and names
     * neither brand. Every task names its brand: `bundleRespokRelease`,
     * `testRespokDebugUnitTest`.
     *
     * RESPOK's APK must not contain the other brand's name in any form: not
     * in a class, a resource, a string or a file name.
     * `tools/check-brand-neutral.sh` checks the sources (everything outside
     * the first flavor block and its `src/` folders) and the built APK.
     *
     * The names an installed app keeps on the phone (`STORE_NAME`,
     * `KEY_ALIAS`, `CACHE_DATABASE`, `PUSH_PREFS`, `PROMO_PREFS`,
     * `CHANNEL_MESSAGES`, `CHANNEL_CALLS`, `CALL_ACTION_PREFIX`) are set per
     * flavor. The Iranian edition's are exactly the ones it has always
     * shipped: changing one signs every operator out, drops their cache or
     * leaves their notification settings on a channel nothing posts to.
     */
    flavorDimensions += "brand"
    productFlavors {
        create("webyar") {
            dimension = "brand"
            // The same identifier as the iOS app (`PRODUCT_BUNDLE_IDENTIFIER`
            // in ios/Webyar/project.yml): one name for the product on both
            // stores. Releases up to 1.0.1 are `com.webyar.operator`, which
            // Android treats as a different app: a phone with one installs
            // this beside it rather than over it, and the old one is removed
            // by hand.
            applicationId = "com.webyar.ai"
            // Play refuses an upload whose versionCode it has seen before, and
            // it never forgets one — so the number cannot live only in this
            // file, where two releases cut from the same commit would collide
            // and a hotfix would mean editing source to ship it.
            //
            // The default is what a developer building locally wants: a stable
            // number they never have to think about. A release pipeline passes
            // its own, and docs/ANDROID_RELEASE.md says which.
            versionCode = releaseInt("webyar.versionCode", "WEBYAR_VERSION_CODE") ?: 1
            versionName = releaseString("webyar.versionName", "WEBYAR_VERSION_NAME") ?: "0.1.0"
            signingConfig = releaseKey("webyar", "WEBYAR")

            buildConfigField("String", "BRAND_ID", literal("webyar"))
            buildConfigField("String", "BRAND_NAME", literal("Webyar"))
            // The first request of a fresh install; the platform moves it
            // later (/api/platform/origins, core/storage/Settings.kt).
            buildConfigField("String", "API_BASE_URL", literal("https://api.webyar.ai"))
            buildConfigField("String", "DEFAULT_LANGUAGE", literal("fa"))
            buildConfigField("boolean", "JALALI_DATES", "true")
            buildConfigField("String", "REALTIME_CLIENT_NAME", literal("webyar-android"))
            // The signature at the foot of the launch and sign-in screens.
            buildConfigField("String", "WORDMARK", literal("WEBYAR"))
            buildConfigField("String", "WORDMARK_SUFFIX", literal("AI"))
            // Its site keeps Persian at the root and every other language
            // under its code (/en, /tr, /ar): the sign-in screen's website
            // link follows the app's language (i18n/SiteLinks.kt).
            buildConfigField("boolean", "LOCALIZED_SITE_PATHS", "true")
            // Not on Google Play: the sign-in screen may link to the site and
            // the plan's lock card to the web panel's billing page
            // (docs/operations/MOBILE_APP_PLAN.md).
            buildConfigField("boolean", "LINKS_TO_WEBSITE", "true")
            firebase("webyar", "WEBYAR")

            // What every installed WebYar already has on the phone, exactly as
            // it shipped before the code's package was renamed. NEVER change
            // one: the DataStore and the Keystore alias hold the session (a
            // new name signs every operator out), the cache database and the
            // preferences files are read by name, the channels are what the
            // operator's notification settings are attached to (and what the
            // server names in every push), and an action is what a ringing
            // call's buttons send.
            buildConfigField("String", "STORE_NAME", literal("webyar"))
            buildConfigField("String", "KEY_ALIAS", literal("com.webyar.ai.session"))
            buildConfigField("String", "CACHE_DATABASE", literal("webyar-cache.db"))
            buildConfigField("String", "PUSH_PREFS", literal("webyar.firebase"))
            buildConfigField("String", "PROMO_PREFS", literal("webyar.promotions"))
            buildConfigField("String", "CHANNEL_MESSAGES", literal("webyar_messages"))
            buildConfigField("String", "CHANNEL_CALLS", literal("webyar_calls"))
            buildConfigField("String", "CALL_ACTION_PREFIX", literal("com.webyar.ai.call"))
            manifestPlaceholders["messagesChannel"] = "webyar_messages"
        }
        create("respok") {
            dimension = "brand"
            // RESPOK's own: mobile_app_settings.android_package_name in its
            // database, which Super Admin uses to pick this app's client out
            // of a google-services.json.
            applicationId = "com.respok.app"
            // RESPOK's own numbers (Super Admin's build command passes
            // -Prespok.versionCode and -Prespok.versionName).
            versionCode = releaseInt("respok.versionCode", "RESPOK_VERSION_CODE") ?: 1
            versionName = releaseString("respok.versionName", "RESPOK_VERSION_NAME") ?: "1.0.0"
            signingConfig = releaseKey("respok", "RESPOK")

            buildConfigField("String", "BRAND_ID", literal("respok"))
            buildConfigField("String", "BRAND_NAME", literal("RESPOK"))
            buildConfigField("String", "API_BASE_URL", literal("https://api.respok.app"))
            // The International edition: Persian is a language to pick, never
            // the default, and its dates stay Gregorian (in Persian digits).
            buildConfigField("String", "DEFAULT_LANGUAGE", literal("en"))
            buildConfigField("boolean", "JALALI_DATES", "false")
            buildConfigField("String", "REALTIME_CLIENT_NAME", literal("respok-android"))
            // Its name alone, with nothing after it.
            buildConfigField("String", "WORDMARK", literal("RESPOK"))
            buildConfigField("String", "WORDMARK_SUFFIX", literal(""))
            // Its site is laid out its own way: links open as configured.
            buildConfigField("boolean", "LOCALIZED_SITE_PATHS", "false")
            // For Google Play, whose Payments policy bars a link to any page
            // that leads on to another way to pay, the site's own included
            // (it has the prices): the app links to neither.
            buildConfigField("boolean", "LINKS_TO_WEBSITE", "false")
            firebase("respok", "RESPOK")

            // Brand-neutral names for what the app keeps on the phone. RESPOK
            // 1.0.1 (2026-10-10) used the other edition's names; a phone that
            // updates from it signs in once more and starts a fresh cache and
            // new notification channels. Reading the old names here would put
            // the other brand's name back into this APK, so they are not read.
            buildConfigField("String", "STORE_NAME", literal("settings"))
            buildConfigField("String", "KEY_ALIAS", literal("app.session"))
            buildConfigField("String", "CACHE_DATABASE", literal("cache.db"))
            buildConfigField("String", "PUSH_PREFS", literal("push.firebase"))
            buildConfigField("String", "PROMO_PREFS", literal("promotions"))
            buildConfigField("String", "CHANNEL_MESSAGES", literal("messages"))
            buildConfigField("String", "CHANNEL_CALLS", literal("calls"))
            buildConfigField("String", "CALL_ACTION_PREFIX", literal("app.call"))
            manifestPlaceholders["messagesChannel"] = "messages"
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            // The package carries no record of the repository it was built
            // from: no commit, no branch, no remote.
            vcsInfo.include = false
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")

            // NO signingConfig here, ever: each brand's flavor names its own
            // key. A build type's signingConfig wins over a flavor's, so one
            // set here would sign both apps with it — RESPOK with the other's key
            // or the other way round, which Play then binds to that app for
            // good. The check after this block refuses that build.
        }

        /**
         * A release build that can be installed and looked at.
         *
         * R8 is the difference between the app that is tested and the app
         * that ships: it renames, inlines and deletes, and a keep rule that
         * is missing shows up as an inbox of blank rows rather than a crash.
         * This build type is minified exactly like release and signed with
         * the debug key, so somebody can actually run the thing R8 produced.
         */
        create("minified") {
            initWith(getByName("release"))
            matchingFallbacks += listOf("release")
            signingConfig = signingConfigs.getByName("debug")
            applicationIdSuffix = ".minified"
            isDebuggable = false
        }
    }

    // See the note in `release`: a key there would sign both brands with it.
    check(buildTypes.getByName("release").signingConfig == null) {
        "buildTypes.release must not set a signingConfig: each brand's flavor names its own release key"
    }

    /**
     * The minified build is a RELEASE build, so it gets the release sources.
     *
     * Which matters for exactly one file: `Backend`. There are two of them,
     * one per source set, and the release one cannot name `SampleApi` because
     * `SampleApi` is not on its classpath — that is what makes the sample
     * backend impossible to reach in a shipped app rather than merely
     * switched off in one. A minified build with the debug `Backend` would be
     * testing the wrong app; a minified build with neither does not compile.
     */
    sourceSets.getByName("minified") {
        kotlin.srcDir("src/release/kotlin")
    }

    /**
     * One APK per architecture for anyone installing a file directly.
     *
     * The bundle Play serves already sends a phone only its own ABI, so this
     * is for the other route: a workspace that hands its operators an APK.
     * Without it that APK carries all four copies of WebRTC and is four times
     * the size it needs to be on any one phone.
     */
    splits {
        abi {
            // Off while building a bundle, and AGP is right to insist:
            // a bundle does its own ABI splitting, and better — Play
            // delivers one device exactly the native code it can run,
            // where these APKs make somebody choose. With both on, the
            // bundle task finds five shrunk-resource files where it
            // expects one and fails outright
            // (`buildReleasePreBundle`, issuetracker 402800800), so the
            // one artifact Play accepts could never be produced.
            //
            // They stay on for APK builds, which is what a sideload, the
            // minified build and CI all want.
            isEnable = !buildingAppBundle
            reset()
            include("armeabi-v7a", "arm64-v8a", "x86", "x86_64")
            isUniversalApk = true
        }
    }

    // AGP 9's built-in Kotlin takes its jvmTarget from here, so there is no
    // separate Kotlin block to keep in step with it.
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
        // `java.time` is API 26; minSdk here is 24. Desugaring is what lets
        // the model layer use Instant rather than passing timestamps around as
        // strings and re-parsing them at every call site — which is what iOS
        // gets for free from Foundation.
        isCoreLibraryDesugaringEnabled = true
    }

    androidResources {
        // Persian and Turkish are shipped, not merely tolerated: without this
        // the resource shrinker can drop the very translations the language
        // picker offers. (`resourceConfigurations` was the AGP 8 spelling.)
        localeFilters += setOf("en", "fa", "tr")
    }

    buildFeatures {
        compose = true
        // For the version string the About row shows. Opt-in since AGP 8.
        buildConfig = true
    }


    testOptions {
        unitTests {
            // Robolectric reads the merged manifest and resources; without
            // this every Compose test on the JVM fails looking for them.
            isIncludeAndroidResources = true
        }
    }
}

/**
 * One profile in `src/main`, not a copy per variant.
 *
 * `mergeIntoMain` is a property of the CONSUMER — the module that ships the
 * profile — not of the module that generates it. Without it the plugin writes
 * the same 1.6MB of rules into `src/release/generated` and
 * `src/minified/generated`: two identical files, in a repository, that a
 * later run can update one of. `minified` exists so the R8'd build can be
 * installed and looked at; it has no business having its own idea of what to
 * compile ahead of time.
 */
baselineProfile {
    mergeIntoMain = true
}

/**
 * The cache's schema, one JSON file per version, committed.
 *
 * What a migration is written against — the schema that actually shipped,
 * rather than somebody's memory of it — and what the migration tests read.
 */
room {
    schemaDirectory("$projectDir/schemas")
}

dependencies {
    coreLibraryDesugaring(libs.desugar.jdk.libs)

    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.activity.compose)

    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.graphics)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.compose.material.icons.core)
    implementation(libs.androidx.compose.ui.tooling.preview)

    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.navigation3.runtime)
    implementation(libs.androidx.navigation3.ui)
    implementation(libs.androidx.lifecycle.viewmodel.navigation3)
    implementation(libs.androidx.compose.material3.adaptive)
    implementation(libs.androidx.compose.material3.adaptive.layout)
    implementation(libs.androidx.compose.material3.adaptive.navigation3)
    implementation(libs.androidx.compose.material3.adaptive.navigation.suite)
    implementation(libs.androidx.graphics.shapes)
    implementation(libs.androidx.datastore.preferences)
    implementation(libs.androidx.lifecycle.process)

    // The local cache: the inbox and transcripts on screen before any
    // request, and offline.
    implementation(libs.androidx.room.runtime)
    implementation(libs.androidx.room.ktx)
    ksp(libs.androidx.room.compiler)

    // Deferred work only: a push registration that needs a network, the
    // daily cache trim. Never polling.
    implementation(libs.androidx.work.runtime.ktx)

    // FCM, and nothing else of Firebase — no analytics, no crash reporting.
    implementation(platform(libs.firebase.bom))
    implementation(libs.firebase.messaging)

    implementation(libs.ktor.client.core)
    implementation(libs.ktor.client.okhttp)
    implementation(libs.ktor.client.content.negotiation)
    implementation(libs.ktor.serialization.kotlinx.json)
    // Network logging, installed only when BuildConfig.DEBUG is true. That is
    // a compile-time constant, so R8 removes the branch and the plugin with
    // it from the shipped app.
    implementation(libs.ktor.client.logging)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.kotlinx.coroutines.android)

    implementation(libs.coil.compose)
    implementation(libs.coil.network.okhttp)

    implementation(libs.livekit.android)
    implementation(libs.osmdroid.android)

    // Installs the generated profile at first run. Already on the classpath
    // transitively through Compose — named here because the app ships a
    // profile of its own and depends on it being installed.
    implementation(libs.androidx.profileinstaller)

    // The generator module. `baselineProfile` rather than a normal
    // dependency: it is a producer, and nothing from it reaches the APK.
    baselineProfile(project(":baselineprofile"))

    // @Preview renders through this; debug-only so it never ships.
    debugImplementation(libs.androidx.compose.ui.tooling)
    debugImplementation(libs.androidx.compose.ui.test.manifest)

    testImplementation(libs.junit)
    testImplementation(libs.robolectric)
    testImplementation(libs.androidx.test.ext.junit)
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation(libs.roborazzi)
    testImplementation(libs.roborazzi.compose)
    testImplementation(libs.androidx.room.testing)
    testImplementation(libs.androidx.work.testing)
    testImplementation(platform(libs.androidx.compose.bom))
    testImplementation(libs.androidx.compose.ui.test.junit4)

    androidTestImplementation(libs.androidx.test.ext.junit)
    androidTestImplementation(platform(libs.androidx.compose.bom))
    androidTestImplementation(libs.androidx.compose.ui.test.junit4)
}
