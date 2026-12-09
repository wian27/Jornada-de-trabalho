plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "br.com.wsdevtech.jornada"
    compileSdk = 36

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }

    defaultConfig {
        applicationId = "br.com.wsdevtech.jornada.teste.alertas"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1-test"
    }

    sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("generated/jornadaAssets"))
}

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
}

val packageWebApp by tasks.registering {
    val source = rootProject.projectDir.parentFile.resolve("dist/versao")
    val output = layout.buildDirectory.dir("generated/jornadaAssets/www")
    inputs.dir(source)
    outputs.dir(output)
    doLast {
        val target = output.get().asFile
        target.deleteRecursively()
        target.mkdirs()
        source.copyRecursively(target, overwrite = true)
        val device = target.resolve("web-device.js")
        var js = device.readText()
        js = js.replace(
            "function stop() {\n  if (watch !== null) navigator.geolocation.clearWatch(watch);\n  watch = null;\n  gap();\n}",
            "function stop() {\n  if (watch !== null && watch !== -1) navigator.geolocation.clearWatch(watch);\n  if (watch === -1) window.AndroidJornadaNative?.stopTracking();\n  watch = null;\n  gap();\n}\n\nfunction nativeSamples() {\n  if (!window.AndroidJornadaNative || watch !== -1) return;\n  try { for (const point of JSON.parse(window.AndroidJornadaNative.drainFixes() || '[]')) sample({timestamp: point.t, coords: {latitude: point.a, longitude: point.o, accuracy: point.c, speed: point.v}}); } catch {}\n}"
        )
        js = js.replace(
            "function start() {\n  if (!owner || !state.wanted || watch !== null || document.hidden) return;",
            "function start() {\n  if (!owner || !state.wanted || watch !== null) return;\n  if (window.AndroidJornadaNative) {\n    if (window.AndroidJornadaNative.startTracking()) { watch = -1; message = 'GPS ativo em segundo plano.'; nativeSamples(); }\n    else message = 'Permita localização e notificações para iniciar o GPS.';\n    return;\n  }\n  if (document.hidden) return;"
        )
        js = js.replace("now() - at > GPS_GAP", "now() - at > (window.AndroidJornadaNative ? 86400000 : GPS_GAP)")
        js = js.replace(
            "openAccountPage(url) { window.open(url, \"_blank\", \"noopener,noreferrer\"); }",
            "notificationSettings() { window.AndroidJornadaNative?.notificationSettings(); },\n  nativeAlert(text) { window.AndroidJornadaNative?.notifyAlert(text); },\n  openAccountPage(url) { window.open(url, \"_blank\", \"noopener,noreferrer\"); }"
        )
        js = js.replace(
            "setInterval(() => { if (previous && now() - previous > GPS_GAP) gap(); }, 2000);\ndocument.addEventListener(\"visibilitychange\", () => { if (document.hidden) gap(); else start(); });\nwindow.addEventListener(\"pagehide\", stop);",
            "setInterval(() => { nativeSamples(); if (previous && now() - previous > GPS_GAP && !(window.AndroidJornadaNative && document.hidden)) gap(); }, 2000);\ndocument.addEventListener(\"visibilitychange\", () => { if (window.AndroidJornadaNative) { if (!document.hidden) { nativeSamples(); start(); } } else if (document.hidden) gap(); else start(); });\nwindow.addEventListener(\"pagehide\", () => { if (!window.AndroidJornadaNative) stop(); });"
        )
        js += "\nwindow.__nativePermissionDenied = () => { watch = null; message = 'Permissão negada. Ative localização e notificações nas configurações do Android.'; };\n"
        device.writeText(js)

        val app = target.resolve("app.js")
        var appJs = app.readText()
        appJs = appJs.replace(
            "if (!isAndroid && alert && reachedWebAlert !== alert && latest.running) {\n    reachedWebAlert = alert;\n    if (typeof Notification !== \"undefined\" && Notification.permission === \"granted\") {\n      navigator.serviceWorker?.ready.then((worker) => worker.showNotification(\"Aviso de direção\", { body: alert })).catch(() => {});\n    }\n  }",
            "if (alert && reachedWebAlert !== alert && latest.running) {\n    reachedWebAlert = alert;\n    if (isAndroid) device.nativeAlert?.(alert);\n    else if (typeof Notification !== \"undefined\" && Notification.permission === \"granted\") {\n      navigator.serviceWorker?.ready.then((worker) => worker.showNotification(\"Aviso de direção\", { body: alert })).catch(() => {});\n    }\n  }"
        )
        check(appJs.contains("if (isAndroid) device.nativeAlert?.(alert)")) { "Falha ao ligar os avisos de direção às notificações nativas." }
        check(js.contains("nativeAlert(text) { window.AndroidJornadaNative?.notifyAlert(text); }")) { "Falha ao adicionar a ponte de avisos nativos." }
        app.writeText(appJs)
    }
}

tasks.named("preBuild").configure { dependsOn(packageWebApp) }
